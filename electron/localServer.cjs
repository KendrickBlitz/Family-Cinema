const { app, utilityProcess } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {
  detectPublicIp,
  resolveHostToIpv4,
  isValidPublicIpv4,
  mapHomePortsViaUpnp,
  unmapHomePortsViaUpnp,
} = require('./upnpHelper.cjs');

function detectLanIps() {
  const nets = os.networkInterfaces();
  const preferred = [];
  const secondary = [];

  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    const lowerName = name.toLowerCase();
    const isVirtual =
      lowerName.includes('vethernet') ||
      lowerName.includes('wsl') ||
      lowerName.includes('docker') ||
      lowerName.includes('vmware') ||
      lowerName.includes('virtualbox') ||
      lowerName.includes('clash') ||
      lowerName.includes('mihomo') ||
      lowerName.includes('sing-box') ||
      lowerName.includes('tun') ||
      lowerName.includes('tap') ||
      lowerName.includes('tailscale') ||
      lowerName.includes('zerotier');

    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      const ip = addr.address;
      if (ip.startsWith('127.') || ip.startsWith('169.254.') || ip.startsWith('198.18.')) continue;
      if (ip.startsWith('192.168.') && !isVirtual) {
        preferred.unshift(ip);
      } else if ((ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) && !isVirtual) {
        preferred.push(ip);
      } else {
        secondary.push(ip);
      }
    }
  }

  const combined = Array.from(new Set([...preferred, ...secondary]));
  return combined.length > 0 ? combined : ['127.0.0.1'];
}

function probeHealth(port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/health', timeout: timeoutMs },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          try {
            const data = JSON.parse(body);
            resolve(data?.status === 'ok' && data?.service === 'SyncStage-3D' ? data : null);
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

function probePortOpen(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

class LocalServerManager {
  constructor() {
    this.serverProc = null;
    this.livekitProc = null;
    this.activeLivekitModeKey = '';
    this.starting = false;
    this.external = false;
    this.livekitRunning = false;
    this.livekitNote = '';
    this.lastError = '';
    this.recentLogs = [];
    this.config = null;
    this.detectedPublicIp = '';
    this.upnpReport = null;
    this.mappedPortEntries = [];
  }

  getUserDataDir() {
    return app.getPath('userData');
  }

  getConfigPath() {
    return path.join(this.getUserDataDir(), 'local-server-config.json');
  }

  resolveResourcePath(...segments) {
    const candidates = [
      path.join(process.resourcesPath || '', ...segments),
      path.join(__dirname, ...segments),
      path.join(__dirname, '..', ...segments),
    ];
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return '';
  }

  getServerBundlePath() {
    return (
      this.resolveResourcePath('server-bundle', 'index.cjs') ||
      this.resolveResourcePath('server', 'dist', 'index.js')
    );
  }

  getWebDistDir() {
    return (
      this.resolveResourcePath('web-dist') ||
      this.resolveResourcePath('web', 'dist')
    );
  }

  getLivekitBinaryPath() {
    const exeName = process.platform === 'win32' ? 'livekit-server.exe' : 'livekit-server';
    return this.resolveResourcePath('bin', exeName);
  }

  ensureConfig() {
    if (this.config) return this.config;

    const dataDir = path.join(this.getUserDataDir(), 'server-data');
    const defaultMoviesDir = path.join(dataDir, 'nas_movies');
    fs.mkdirSync(path.join(dataDir, 'sounds'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'clips'), { recursive: true });
    fs.mkdirSync(defaultMoviesDir, { recursive: true });

    const cfgPath = this.getConfigPath();
    let loaded = {};
    if (fs.existsSync(cfgPath)) {
      try {
        loaded = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      } catch {
        loaded = {};
      }
    }

    const cfg = {
      port: Number(loaded.port) || 3001,
      hostPassword: loaded.hostPassword || `host_${crypto.randomBytes(4).toString('hex')}`,
      jwtSecret: loaded.jwtSecret || crypto.randomBytes(24).toString('hex'),
      livekitApiKey: loaded.livekitApiKey || `API${crypto.randomBytes(8).toString('hex')}`,
      livekitApiSecret: loaded.livekitApiSecret || crypto.randomBytes(24).toString('hex'),
      moviesDir:
        loaded.moviesDir && fs.existsSync(loaded.moviesDir) ? loaded.moviesDir : defaultMoviesDir,
      deployMode: loaded.deployMode || 'home_hybrid',
      publicMode: Boolean(loaded.publicMode),
      customPublicHost: typeof loaded.customPublicHost === 'string' ? loaded.customPublicHost : '',
      dataDir,
    };

    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf-8');
    this.config = cfg;
    return cfg;
  }

  saveConfigPatch(patch) {
    const cfg = { ...this.ensureConfig(), ...patch };
    fs.writeFileSync(this.getConfigPath(), JSON.stringify(cfg, null, 2), 'utf-8');
    this.config = cfg;
    return cfg;
  }

  appendLog(line) {
    const text = String(line || '').trim();
    if (!text) return;
    this.recentLogs.push(text);
    if (this.recentLogs.length > 40) {
      this.recentLogs.shift();
    }
  }

  async getStatus() {
    const cfg = this.ensureConfig();
    const lanIps = detectLanIps();
    const primaryLanIp = lanIps[0] || '127.0.0.1';
    const livekitBin = this.getLivekitBinaryPath();

    let running = Boolean(this.serverProc);
    let external = this.external;

    if (!running) {
      const extHealth = await probeHealth(cfg.port, 900);
      if (extHealth) {
        running = true;
        external = true;
      } else {
        external = false;
      }
    }

    const lkOpen = this.livekitProc ? true : await probePortOpen(7880, 500);
    this.livekitRunning = lkOpen;

    const effectiveHost = (cfg.customPublicHost || '').trim() || this.detectedPublicIp || '';
    const cleanHost = effectiveHost.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
    const publicUrl = cleanHost ? `http://${cleanHost}:${cfg.port}` : '';

    return {
      running,
      starting: this.starting,
      external,
      port: cfg.port,
      localUrl: `http://127.0.0.1:${cfg.port}`,
      lanUrl: `http://${primaryLanIp}:${cfg.port}`,
      lanIp: primaryLanIp,
      lanIps,
      publicMode: !external && Boolean(cfg.publicMode),
      publicIp: this.detectedPublicIp,
      customPublicHost: cfg.customPublicHost || '',
      publicUrl: !external && cfg.publicMode ? publicUrl : '',
      upnpReport: this.upnpReport,
      hostPassword: cfg.hostPassword,
      moviesDir: cfg.moviesDir,
      deployMode: cfg.deployMode,
      serverBundleAvailable: Boolean(this.getServerBundlePath()),
      livekitAvailable: Boolean(livekitBin),
      livekitRunning: lkOpen,
      livekitNote: this.livekitNote,
      lastError: this.lastError,
      recentLogs: this.recentLogs.slice(-10),
    };
  }

  async startLivekit(cfg, publicNodeIp) {
    const lkBin = this.getLivekitBinaryPath();
    if (!lkBin) {
      this.livekitRunning = false;
      this.livekitNote = '未内置 livekit-server.exe（影厅同步、本地影库、弹幕均正常；语音/投屏需 LiveKit）';
      return;
    }

    const desiredModeKey = cfg.publicMode && publicNodeIp ? `public:${publicNodeIp}` : 'lan';

    // 切换局域网 / 公网模式或公网 IP 变化时，自动重启 LiveKit 使 node_ip 生效
    if (this.livekitProc && this.activeLivekitModeKey !== desiredModeKey) {
      try {
        this.livekitProc.kill('SIGKILL');
      } catch {
        try {
          this.livekitProc.kill();
        } catch {}
      }
      this.livekitProc = null;
      this.livekitRunning = false;
      await new Promise((r) => setTimeout(r, 350));
    }

    if (this.livekitProc || (await probePortOpen(7880, 500))) {
      this.livekitRunning = true;
      this.livekitNote =
        cfg.publicMode && publicNodeIp
          ? `LiveKit 公网双向投屏引擎运行中 (公网节点 ${publicNodeIp})`
          : 'LiveKit 语音与 1080p60 投屏引擎运行中';
      return;
    }

    const yamlPath = path.join(this.getUserDataDir(), 'livekit-local.yaml');
    const isPub = Boolean(cfg.publicMode && publicNodeIp);
    const turnDomain =
      (cfg.customPublicHost || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '') ||
      publicNodeIp;

    const yamlLines = [
      'port: 7880',
      'bind_addresses:',
      '  - ""',
      'rtc:',
      '  udp_port: 7882',
      '  tcp_port: 7881',
      ...(isPub ? [`  node_ip: "${publicNodeIp}"`] : []),
      '  use_external_ip: false',
      '  enable_loopback_candidate: true',
      '  congestion_control:',
      '    enabled: true',
      ...(isPub
        ? [
            'turn:',
            '  enabled: true',
            `  domain: "${turnDomain}"`,
            '  udp_port: 3478',
          ]
        : []),
      'keys:',
      `  ${cfg.livekitApiKey}: "${cfg.livekitApiSecret}"`,
      'room:',
      '  auto_create: true',
      '  empty_timeout: 600',
      '  max_participants: 35',
      'logging:',
      '  level: warn',
      '  json: false',
      '',
    ];
    fs.writeFileSync(yamlPath, yamlLines.join('\n'), 'utf-8');

    try {
      const child = spawn(lkBin, ['--config', yamlPath], {
        cwd: path.dirname(lkBin),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.livekitProc = child;
      this.activeLivekitModeKey = desiredModeKey;

      child.stdout?.on('data', (d) => this.appendLog(`[livekit] ${d.toString()}`));
      child.stderr?.on('data', (d) => this.appendLog(`[livekit] ${d.toString()}`));
      child.on('exit', (code) => {
        if (this.livekitProc === child) {
          this.livekitProc = null;
          this.livekitRunning = false;
          this.activeLivekitModeKey = '';
          if (code && code !== 0) {
            this.livekitNote = `LiveKit 引擎已退出 (code=${code})`;
          }
        }
      });

      for (let i = 0; i < 15; i++) {
        if (await probePortOpen(7880, 350)) {
          this.livekitRunning = true;
          this.livekitNote = isPub
            ? `LiveKit 公网双向投屏引擎运行中 (公网节点 ${publicNodeIp})`
            : 'LiveKit 语音与 1080p60 投屏引擎运行中';
          return;
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      this.livekitNote = 'LiveKit 正在后台初始化';
    } catch (err) {
      this.livekitRunning = false;
      this.livekitNote = `LiveKit 启动失败: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  async detectPublicIpNow() {
    const ip = await detectPublicIp();
    if (ip) this.detectedPublicIp = ip;
    return this.detectedPublicIp;
  }

  async start(opts = {}) {
    if (this.starting) {
      return this.getStatus();
    }

    const patch = {};
    if (opts.port && Number(opts.port) > 0) patch.port = Number(opts.port);
    if (typeof opts.hostPassword === 'string' && opts.hostPassword.trim()) {
      patch.hostPassword = opts.hostPassword.trim();
    }
    if (typeof opts.moviesDir === 'string' && fs.existsSync(opts.moviesDir)) {
      patch.moviesDir = opts.moviesDir;
    }
    if (typeof opts.deployMode === 'string' && opts.deployMode) {
      patch.deployMode = opts.deployMode;
    }
    if (typeof opts.publicMode === 'boolean') {
      patch.publicMode = opts.publicMode;
    }
    if (typeof opts.customPublicHost === 'string') {
      patch.customPublicHost = opts.customPublicHost.trim();
    }

    const prevCfg = this.ensureConfig();
    const modeChanged =
      (typeof patch.publicMode === 'boolean' && patch.publicMode !== prevCfg.publicMode) ||
      (typeof patch.customPublicHost === 'string' && patch.customPublicHost !== prevCfg.customPublicHost);

    const cfg = Object.keys(patch).length > 0 ? this.saveConfigPatch(patch) : prevCfg;

    if (modeChanged || (patch.port && patch.port !== prevCfg.port)) await this.clearPortMappings();

    if (this.serverProc) {
      if (Object.keys(patch).length > 0 || modeChanged) {
        try {
          this.serverProc.kill();
        } catch {}
        this.serverProc = null;
        await new Promise((r) => setTimeout(r, 250));
      } else {
        return this.getStatus();
      }
    }

    // Check if an external SyncStage server is already running on this port
    const existing = await probeHealth(cfg.port, 1000);
    if (existing) {
      this.external = true;
      this.lastError = '';
      return this.getStatus();
    }

    const bundlePath = this.getServerBundlePath();
    if (!bundlePath) {
      this.lastError = '未找到内置服务端引擎 (server-bundle/index.cjs)';
      return this.getStatus();
    }

    this.starting = true;
    this.lastError = '';
    this.external = false;

    try {
      let publicNodeIp = '';
      if (cfg.publicMode) {
        const detected = await detectPublicIp();
        if (detected) this.detectedPublicIp = detected;
        const resolvedCustom = cfg.customPublicHost
          ? await resolveHostToIpv4(cfg.customPublicHost)
          : '';
        publicNodeIp = isValidPublicIpv4(resolvedCustom)
          ? resolvedCustom
          : isValidPublicIpv4(this.detectedPublicIp)
          ? this.detectedPublicIp
          : resolvedCustom || this.detectedPublicIp;

        const lanIp = detectLanIps()[0] || '127.0.0.1';
        const portEntries = [
          { port: cfg.port, protocol: 'TCP', desc: 'Web' },
          { port: 7880, protocol: 'TCP', desc: 'LK-WS' },
          { port: 7881, protocol: 'TCP', desc: 'LK-TCP' },
          { port: 7882, protocol: 'UDP', desc: 'LK-UDP' },
          { port: 3478, protocol: 'UDP', desc: 'TURN' },
        ];
        this.mappedLanIp = lanIp;
        this.upnpReport = await mapHomePortsViaUpnp(lanIp, portEntries);
        // The gateway knows its WAN address even when IP lookup services use a proxy.
        if (isValidPublicIpv4(this.upnpReport.routerWanIp)) {
          this.detectedPublicIp = this.upnpReport.routerWanIp;
          if (!cfg.customPublicHost) publicNodeIp = this.detectedPublicIp;
        }
        this.mappedPortEntries = portEntries.filter(p => this.upnpReport.mappedPorts.includes(`${p.protocol} ${p.port}`));
      } else {
        this.upnpReport = null;
      }

      await this.startLivekit(cfg, publicNodeIp);

      const webDistDir = this.getWebDistDir();
      const ytdlpBin = this.resolveResourcePath(
        'bin',
        process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'
      );
      const builtinSoundsDir = this.resolveResourcePath('assets', 'builtin-sounds');
      const childEnv = {
        ...process.env,
        PORT: String(cfg.port),
        DEPLOY_MODE: cfg.deployMode,
        CLOUD_FORCE_E2EE: cfg.deployMode === 'cloud' ? 'true' : 'false',
        HOST_PASSWORD: cfg.hostPassword,
        JWT_SECRET: cfg.jwtSecret,
        LIVEKIT_API_KEY: cfg.livekitApiKey,
        LIVEKIT_API_SECRET: cfg.livekitApiSecret,
        LIVEKIT_INTERNAL_HOST: 'http://127.0.0.1:7880',
        DATA_DIR: cfg.dataDir,
        NAS_CONTAINER_DIR: cfg.moviesDir,
        STATIC_WEB_DIR: webDistDir,
        YTDLP_PATH: ytdlpBin,
        BUILTIN_SOUNDS_DIR: builtinSoundsDir,
        HOME_UPLOAD_LIMIT_MBPS: '30',
        RECONNECT_GRACE_SEC: '60',
      };

      const child = utilityProcess.fork(bundlePath, [], {
        env: childEnv,
        stdio: 'pipe',
        serviceName: 'SyncStageLocalServer',
      });
      this.serverProc = child;

      child.stdout?.on('data', (d) => this.appendLog(d.toString()));
      child.stderr?.on('data', (d) => this.appendLog(d.toString()));
      child.on('exit', (code) => {
        if (this.serverProc === child) {
          this.serverProc = null;
          if (code && code !== 0) {
            this.lastError = `本地服务异常退出 (code=${code})`;
          }
        }
      });

      let healthy = false;
      for (let i = 0; i < 40; i++) {
        if (!this.serverProc) break;
        const health = await probeHealth(cfg.port, 400);
        if (health) {
          healthy = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }

      if (!healthy) {
        this.lastError =
          this.lastError ||
          `本地服务启动超时，请检查端口 ${cfg.port} 是否被占用`;
        await this.stop();
      }
    } catch (err) {
      this.lastError = `启动失败: ${err instanceof Error ? err.message : String(err)}`;
      await this.stop();
    } finally {
      this.starting = false;
    }

    return this.getStatus();
  }

  stopSync() {
    if (this.serverProc) {
      try {
        this.serverProc.kill();
      } catch {}
      this.serverProc = null;
    }
    if (this.livekitProc) {
      try {
        this.livekitProc.kill('SIGKILL');
      } catch {
        try {
          this.livekitProc.kill();
        } catch {}
      }
      this.livekitProc = null;
    }
    this.livekitRunning = false;
    this.activeLivekitModeKey = '';
    this.external = false;
  }

  async clearPortMappings() {
    if (this.mappedPortEntries.length > 0) {
      const toClear = [...this.mappedPortEntries];
      this.mappedPortEntries = [];
      await unmapHomePortsViaUpnp(toClear, this.mappedLanIp).catch(() => {});
    }
  }

  async stop() {
    this.stopSync();
    await this.clearPortMappings();
    this.upnpReport = null;
    await new Promise((r) => setTimeout(r, 250));
    return this.getStatus();
  }
}

module.exports = { LocalServerManager };
