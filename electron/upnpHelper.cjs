const dgram = require('node:dgram');
const dns = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isValidPublicIpv4(ip) {
  const clean = String(ip || '').trim();
  const m = IPV4_RE.exec(clean);
  if (!m) return false;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (parts.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return false;
  if (a === 192 && b === 168) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return false;
  return true;
}

function isPrivateOrCgnatIpv4(ip) {
  const clean = String(ip || '').trim();
  const m = IPV4_RE.exec(clean);
  if (!m) return false;
  return !isValidPublicIpv4(clean);
}

function fetchText(url, timeoutMs = 3500) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https://') ? https : http;
    const req = mod.get(
      url,
      {
        timeout: timeoutMs,
        headers: { 'User-Agent': 'SyncStage3D/3.0' },
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 400) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        let body = '';
        res.on('data', (c) => {
          body += c.toString();
        });
        res.on('end', () => resolve(body.trim()));
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });
  });
}

async function detectPublicIp() {
  const endpoints = [
    'https://api.ipify.org',
    'https://ipv4.icanhazip.com',
    'https://ifconfig.me/ip',
    'http://members.3322.org/dyndns/getip',
  ];

  const tasks = endpoints.map(async (u) => {
    const raw = await fetchText(u, 3500);
    const ip = raw.split(/\s+/)[0].trim();
    if (!IPV4_RE.test(ip)) throw new Error('not ipv4');
    return ip;
  });

  try {
    return await Promise.any(tasks);
  } catch {
    return '';
  }
}

async function resolveHostToIpv4(hostOrIp) {
  const clean = String(hostOrIp || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '');
  if (!clean) return '';
  if (IPV4_RE.test(clean)) return clean;
  try {
    const res = await dns.lookup(clean, { family: 4 });
    return res?.address || '';
  } catch {
    return '';
  }
}

function discoverIgdLocation(timeoutMs = 2200) {
  return new Promise((resolve) => {
    const targets = [
      'urn:schemas-upnp-org:service:WANIPConnection:1',
      'urn:schemas-upnp-org:service:WANIPConnection:2',
      'urn:schemas-upnp-org:service:WANPPPConnection:1',
      'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
    ];
    let settled = false;
    const sock = dgram.createSocket('udp4');
    const finish = (loc) => {
      if (settled) return;
      settled = true;
      try {
        sock.close();
      } catch {}
      resolve(loc);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    sock.on('error', () => {
      clearTimeout(timer);
      finish(null);
    });
    sock.on('message', (msg) => {
      const text = msg.toString('utf8');
      const m = /^LOCATION:\s*(.+)$/im.exec(text);
      if (m && m[1]) {
        clearTimeout(timer);
        finish(m[1].trim());
      }
    });

    sock.bind(0, () => {
      for (const st of targets) {
        const packet = Buffer.from(
          [
            'M-SEARCH * HTTP/1.1',
            'HOST: 239.255.255.250:1900',
            'MAN: "ssdp:discover"',
            'MX: 2',
            `ST: ${st}`,
            '',
            '',
          ].join('\r\n')
        );
        sock.send(packet, 0, packet.length, 1900, '239.255.255.250', () => {});
      }
    });
  });
}

function parseControlUrlFromDescription(xml, baseUrl) {
  const serviceBlocks = xml.match(/<service>[\s\S]*?<\/service>/gi) || [];
  for (const block of serviceBlocks) {
    const typeMatch = /<serviceType>\s*([^<]+)\s*<\/serviceType>/i.exec(block);
    const ctrlMatch = /<controlURL>\s*([^<]+)\s*<\/controlURL>/i.exec(block);
    if (!typeMatch || !ctrlMatch) continue;
    const serviceType = typeMatch[1].trim();
    if (
      serviceType.includes('WANIPConnection') ||
      serviceType.includes('WANPPPConnection')
    ) {
      const controlUrl = new URL(ctrlMatch[1].trim(), baseUrl).toString();
      return { serviceType, controlUrl };
    }
  }
  return null;
}

function sendSoapRequest(controlUrl, serviceType, action, bodyXml, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const envelope =
      `<?xml version="1.0"?>` +
      `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">` +
      `<s:Body><u:${action} xmlns:u="${serviceType}">${bodyXml}</u:${action}></s:Body>` +
      `</s:Envelope>`;
    const parsed = new URL(controlUrl);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: parsed.pathname + parsed.search,
        method: 'POST',
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'text/xml; charset="utf-8"',
          'Content-Length': Buffer.byteLength(envelope),
          SOAPACTION: `"${serviceType}#${action}"`,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => {
          data += c.toString();
        });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve(data);
          } else {
            reject(new Error(`UPnP ${action} HTTP ${res.statusCode}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`UPnP ${action} timeout`));
    });
    req.write(envelope);
    req.end();
  });
}

async function findIgdControl() {
  const location = await discoverIgdLocation(2200);
  if (!location) return null;
  try {
    const xml = await fetchText(location, 2500);
    return parseControlUrlFromDescription(xml, location);
  } catch {
    return null;
  }
}

async function mapHomePortsViaUpnp(lanIp, portEntries, detectedPublicIp) {
  const report = {
    supported: false,
    routerWanIp: '',
    isCgnatSuspected: false,
    mappedPorts: [],
    failedPorts: [],
    note: '',
  };

  const igd = await findIgdControl();
  if (!igd) {
    report.failedPorts = portEntries.map((p) => `${p.protocol} ${p.port}`);
    report.note = '未发现支持 UPnP 的路由器（可能路由器未开启 UPnP 或处于多层光猫路由下），请在路由器手动添加以下端口转发';
    return report;
  }

  report.supported = true;

  try {
    const extXml = await sendSoapRequest(igd.controlUrl, igd.serviceType, 'GetExternalIPAddress', '');
    const m = /<NewExternalIPAddress>\s*([^<]+)\s*<\/NewExternalIPAddress>/i.exec(extXml);
    if (m && m[1]) {
      report.routerWanIp = m[1].trim();
      if (
        isPrivateOrCgnatIpv4(report.routerWanIp) ||
        (detectedPublicIp && report.routerWanIp !== detectedPublicIp)
      ) {
        report.isCgnatSuspected = true;
      }
    }
  } catch {}

  for (const item of portEntries) {
    const label = `${item.protocol} ${item.port}`;
    try {
      const body =
        `<NewRemoteHost></NewRemoteHost>` +
        `<NewExternalPort>${item.port}</NewExternalPort>` +
        `<NewProtocol>${item.protocol}</NewProtocol>` +
        `<NewInternalPort>${item.port}</NewInternalPort>` +
        `<NewInternalClient>${lanIp}</NewInternalClient>` +
        `<NewEnabled>1</NewEnabled>` +
        `<NewPortMappingDescription>SyncStage3D-${item.desc}</NewPortMappingDescription>` +
        `<NewLeaseDuration>0</NewLeaseDuration>`;
      await sendSoapRequest(igd.controlUrl, igd.serviceType, 'AddPortMapping', body, 2200);
      report.mappedPorts.push(label);
    } catch {
      report.failedPorts.push(label);
    }
  }

  if (report.isCgnatSuspected) {
    report.note = `检测到路由器 WAN 口 IP (${report.routerWanIp}) 与公网 IP (${detectedPublicIp || '未知'}) 不一致，可能是光猫未改桥接或运营商 CGNAT 大内网；若外网连不上请改光猫桥接或联系宽带客服申请公网 IP`;
  } else if (report.failedPorts.length === 0) {
    report.note = `已通过路由器 UPnP 自动打通全部 ${report.mappedPorts.length} 个公网端口！`;
  } else if (report.mappedPorts.length > 0) {
    report.note = `UPnP 已映射 ${report.mappedPorts.join(', ')}；以下端口需在路由器手动放行：${report.failedPorts.join(', ')}`;
  } else {
    report.note = '路由器拒绝了 UPnP 映射，请在路由器后台手动配置以下端口转发';
  }

  return report;
}

async function unmapHomePortsViaUpnp(portEntries) {
  const igd = await findIgdControl();
  if (!igd) return;
  for (const item of portEntries) {
    try {
      const body =
        `<NewRemoteHost></NewRemoteHost>` +
        `<NewExternalPort>${item.port}</NewExternalPort>` +
        `<NewProtocol>${item.protocol}</NewProtocol>`;
      await sendSoapRequest(igd.controlUrl, igd.serviceType, 'DeletePortMapping', body, 1500);
    } catch {}
  }
}

module.exports = {
  detectPublicIp,
  resolveHostToIpv4,
  isValidPublicIpv4,
  mapHomePortsViaUpnp,
  unmapHomePortsViaUpnp,
};
