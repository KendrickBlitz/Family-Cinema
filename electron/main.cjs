const { app, BrowserWindow, desktopCapturer, dialog, ipcMain, session, shell } = require('electron');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const fs = require('node:fs');
const { LocalServerManager } = require('./localServer.cjs');

// 高帧率 60fps 投屏防后台降频 + GPU 硬件 H.264 / H.265 (HEVC) / AV1 编解码加速开关
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
// On our Windows Chromium build this selects Desktop Duplication for monitor
// sources. Window-only sharing keeps its separate WGC capture path.
if (process.platform === 'win32') {
  const disabled = app.commandLine.getSwitchValue('disable-features').split(',').filter(Boolean);
  app.commandLine.appendSwitch('disable-features', [...new Set([...disabled, 'AllowWgcScreenCapturer'])].join(','));
}
app.commandLine.appendSwitch(
  'enable-features',
  [
    app.commandLine.getSwitchValue('enable-features'),
    'WebRtcAllowH265Send,WebRtcAllowH265Receive,PlatformHEVCDecoderSupport,PlatformHEVCEncoderSupport',
    process.platform === 'win32' ? 'MediaFoundationH264CbpEncoding' : '',
  ].filter(Boolean).join(',')
);

const execFileAsync = promisify(execFile);

const refererRulesByHost = new Map();
let pendingCaptureConfig = { sourceId: null, audioMode: 'system_no_self' };
let wasapiCaptureProc = null;
const localServer = new LocalServerManager();

function resolveWasapiCapturePath() {
  if (process.platform !== 'win32') return '';
  const candidates = [
    path.join(process.resourcesPath || '', 'bin', 'wasapi-capture.exe'),
    path.join(__dirname, 'bin', 'wasapi-capture.exe'),
    path.join(__dirname, '..', 'electron', 'bin', 'wasapi-capture.exe'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return '';
}

function stopWasapiCapture() {
  if (wasapiCaptureProc) {
    const proc = wasapiCaptureProc;
    wasapiCaptureProc = null;
    try {
      proc.stdin?.end();
    } catch {}
    setTimeout(() => {
      try {
        proc.kill();
      } catch {}
    }, 150);
  }
}

function resolveYtDlpPath() {
  const exe = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const candidates = [
    path.join(process.resourcesPath || '', 'bin', exe),
    path.join(__dirname, 'bin', exe),
    path.join(__dirname, '..', 'bin', exe),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return exe;
}

function detectProto(url, ext) {
  const lower = (url || '').toLowerCase();
  if (lower.includes('.m3u8') || ext === 'm3u8') return 'hls';
  if (lower.includes('.flv') || ext === 'flv') return 'flv';
  if (lower.includes('.mp4') || ext === 'mp4') return 'mp4';
  return 'other';
}

async function resolveStreamLocally(rawUrl, cookie) {
  const url = String(rawUrl || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error('请输入有效的 http:// 或 https:// 链接');
  }

  const cleanNoQuery = url.split('?')[0].toLowerCase();
  if (/\.(m3u8|flv|ts|mp4|webm|mp3|aac)$/.test(cleanNoQuery)) {
    const proto = detectProto(url);
    return {
      platform: 'Direct Stream',
      title: decodeURIComponent(path.basename(cleanNoQuery) || '直链流'),
      isLive: proto === 'hls' || proto === 'flv',
      originalUrl: url,
      options: [{ id: 'direct_0', label: `直链原画 (${proto.toUpperCase()})`, url, protocol: proto }],
    };
  }

  // B 站直播本地直连解析（极速、零云端泄露）
  const biliMatch = /live\.bilibili\.com\/(?:h5\/|blanc\/)?(\d+)/i.exec(url);
  if (biliMatch) {
    try {
      const shortId = biliMatch[1];
      const headers = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Referer: `https://live.bilibili.com/${shortId}`,
      };
      if (cookie && cookie.trim()) headers['Cookie'] = cookie.trim();

      const initJson = await (
        await fetch(`https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${shortId}`, { headers })
      ).json();
      if (initJson.code === 0 && initJson.data && initJson.data.room_id) {
        const roomId = initJson.data.room_id;
        const title = initJson.data.title || `B站直播间 ${roomId}`;
        if (initJson.data.live_status !== 1) {
          return {
            platform: 'Bilibili Live',
            title,
            isLive: false,
            originalUrl: url,
            referer: `https://live.bilibili.com/${roomId}`,
            options: [],
            warning: '该 B 站直播间当前未开播',
          };
        }
        const playJson = await (
          await fetch(
            `https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id=${roomId}&protocol=0,1&format=0,1,2&codec=0,1&qn=10000&platform=web&ptype=8`,
            { headers }
          )
        ).json();
        const playurl = playJson?.data?.playurl_info?.playurl;
        if (playurl?.stream?.length) {
          const qnMap = new Map((playurl.g_qn_desc || []).map((d) => [d.qn, d.desc]));
          const options = [];
          const seen = new Set();
          for (const st of playurl.stream) {
            for (const fmt of st.format || []) {
              for (const cd of fmt.codec || []) {
                const qnLabel = qnMap.get(cd.current_qn || 0) || `QN ${cd.current_qn || ''}`;
                const fmtName = (fmt.format_name || st.protocol_name || 'stream').toUpperCase();
                const codecName = (cd.codec_name || 'avc').toUpperCase();
                (cd.url_info || []).forEach((uinfo, idx) => {
                  if (!uinfo.host || !cd.base_url) return;
                  const fullUrl = `${uinfo.host}${cd.base_url}${uinfo.extra || ''}`;
                  if (seen.has(fullUrl)) return;
                  seen.add(fullUrl);
                  options.push({
                    id: `bili_${fmtName}_${codecName}_${idx}`,
                    label: `${qnLabel} · ${fmtName}/${codecName} · 线路 ${idx + 1}`,
                    url: fullUrl,
                    protocol: detectProto(fullUrl, fmt.format_name),
                    referer: `https://live.bilibili.com/${roomId}`,
                    lineName: `线路 ${idx + 1}`,
                  });
                });
              }
            }
          }
          if (options.length > 0) {
            options.sort((a, b) => {
              const s = (x) =>
                (x.protocol === 'hls' ? 20 : x.protocol === 'flv' ? 10 : 0) +
                (x.label.includes('AVC') ? 5 : 0);
              return s(b) - s(a);
            });
            return {
              platform: 'Bilibili Live',
              title,
              isLive: true,
              originalUrl: url,
              referer: `https://live.bilibili.com/${roomId}`,
              options: options.slice(0, 12),
            };
          }
        }
      }
    } catch {}
  }

  // 1.5 B 站普通视频本地原生解析（优先官方 bilivideo.com 单文件音画合一 MP4，彻底解决 B 站视频无声）
  let vodUrl = url;
  if (/^https?:\/\/b23\.tv\//i.test(vodUrl)) {
    try {
      const redir = await fetch(vodUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
        redirect: 'follow',
      });
      if (redir.url) vodUrl = redir.url;
    } catch {}
  }
  const bvMatch = /bilibili\.com\/video\/(BV[0-9A-Za-z]+)/i.exec(vodUrl);
  const avMatch = !bvMatch ? /bilibili\.com\/video\/av(\d+)/i.exec(vodUrl) : null;
  if (bvMatch || avMatch) {
    try {
      const pickOfficial = (baseUrl, backups) => {
        const list = [...(Array.isArray(backups) ? backups : []), baseUrl || ''].filter(Boolean);
        const isPcdn = (u) => {
          try {
            const p = new URL(u);
            const h = p.hostname.toLowerCase();
            if (h.includes('mcdn.') || h.includes('mountaintoys.') || h.includes('szbdyd.')) return true;
            if (p.port && p.port !== '443' && p.port !== '80') return true;
            return false;
          } catch {
            return true;
          }
        };
        return list.find((u) => !isPcdn(u)) || list[0] || '';
      };
      const pageMatch = /[?&]p=(\d+)/i.exec(vodUrl);
      const pageNum = Math.max(1, Number(pageMatch?.[1] || 1));
      const idQuery = bvMatch ? `bvid=${bvMatch[1]}` : `aid=${avMatch[1]}`;
      const videoReferer = bvMatch
        ? `https://www.bilibili.com/video/${bvMatch[1]}`
        : `https://www.bilibili.com/video/av${avMatch[1]}`;
      const headers = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Referer: videoReferer,
      };
      if (cookie && cookie.trim()) headers['Cookie'] = cookie.trim();

      const viewJson = await (
        await fetch(`https://api.bilibili.com/x/web-interface/view?${idQuery}`, { headers })
      ).json();
      if (viewJson.code === 0 && viewJson.data) {
        const pageItem =
          (viewJson.data.pages || []).find((p) => p.page === pageNum) || viewJson.data.pages?.[0];
        const cid = pageItem?.cid || viewJson.data.cid;
        const bvid = viewJson.data.bvid || bvMatch?.[1] || '';
        if (cid) {
          const title =
            pageNum > 1 && pageItem?.part
              ? `${viewJson.data.title || 'B站视频'} - P${pageNum} ${pageItem.part}`
              : viewJson.data.title || `B站视频 ${bvid}`;
          const qnNames = { 120: '4K', 116: '1080p60', 112: '1080p+', 80: '1080p', 64: '720p', 32: '480p', 16: '360p' };
          const vodOptions = [];

          try {
            const durlJson = await (
              await fetch(
                `https://api.bilibili.com/x/player/playurl?${bvid ? `bvid=${bvid}` : idQuery}&cid=${cid}&fnval=1&qn=80&platform=html5&high_quality=1`,
                { headers }
              )
            ).json();
            const d0 = durlJson?.data?.durl?.[0];
            const muxedUrl = pickOfficial(d0?.url, d0?.backup_url);
            if (durlJson.code === 0 && muxedUrl) {
              const qn = durlJson.data?.quality || 64;
              vodOptions.push({
                id: `bili_muxed_${qn}`,
                label: `${qnNames[qn] || qn} · 音画合一直出 (MP4 · 推荐)`,
                url: muxedUrl,
                protocol: 'mp4',
                height: qn >= 80 ? 1080 : qn >= 64 ? 720 : 480,
                referer: videoReferer,
              });
            }
          } catch {}

          try {
            const dashJson = await (
              await fetch(
                `https://api.bilibili.com/x/player/playurl?${bvid ? `bvid=${bvid}` : idQuery}&cid=${cid}&fnval=16&qn=112`,
                { headers }
              )
            ).json();
            const dash = dashJson?.data?.dash;
            if (dash?.video?.length && dash?.audio?.length) {
              const sortedAudios = [...dash.audio].sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
              const bestAudioUrl = pickOfficial(sortedAudios[0].baseUrl, sortedAudios[0].backupUrl);
              const seenDash = new Set();
              const sortedVideos = [...dash.video].sort((a, b) => {
                const aH = (a.codecs || '').startsWith('avc') ? 1 : 0;
                const bH = (b.codecs || '').startsWith('avc') ? 1 : 0;
                return (b.height || 0) * 10 + bH * 500 - ((a.height || 0) * 10 + aH * 500);
              });
              for (const v of sortedVideos) {
                const vUrl = pickOfficial(v.baseUrl, v.backupUrl);
                if (!vUrl || !bestAudioUrl || seenDash.has(vUrl)) continue;
                seenDash.add(vUrl);
                const codec = (v.codecs || '').startsWith('avc')
                  ? 'H264'
                  : (v.codecs || '').startsWith('hev') || (v.codecs || '').startsWith('hvc')
                  ? 'HEVC'
                  : 'AV1';
                const qLabel = qnNames[v.id || 0] || `${v.height || 720}p`;
                const mbps = v.bandwidth ? ` · ${(v.bandwidth / 1_000_000).toFixed(1)}Mbps` : '';
                vodOptions.push({
                  id: `bili_dash_${v.id}_${codec}`,
                  label: `${qLabel} [官方双轨] (${codec})${mbps}`,
                  url: vUrl,
                  audioUrl: bestAudioUrl,
                  protocol: 'mp4',
                  width: v.width,
                  height: v.height,
                  referer: videoReferer,
                });
                if (vodOptions.length >= 8) break;
              }
            }
          } catch {}

          if (vodOptions.length > 0) {
            return {
              platform: 'Bilibili Video',
              title,
              author: viewJson.data.owner?.name,
              isLive: false,
              originalUrl: url,
              referer: videoReferer,
              options: vodOptions,
            };
          }
        }
      }
    } catch {}
  }

  // yt-dlp 本地多平台解析
  const ytdlp = resolveYtDlpPath();
  const args = ['--dump-single-json', '--no-playlist', '--no-warnings', '--skip-download'];
  if (cookie && cookie.trim()) {
    args.push('--add-header', `Cookie: ${cookie.trim()}`);
  }
  args.push(url);

  const { stdout } = await execFileAsync(ytdlp, args, {
    timeout: 22000,
    maxBuffer: 12 * 1024 * 1024,
    windowsHide: true,
  });
  const parsed = JSON.parse(stdout);
  const defaultReferer = parsed?.http_headers?.Referer || parsed?.http_headers?.referer || url;
  const fmts = Array.isArray(parsed.formats) ? parsed.formats : [];
  const audioOnlyCandidates = fmts
    .filter(
      (f) =>
        f.url &&
        /^https?:\/\//i.test(f.url) &&
        f.vcodec === 'none' &&
        Boolean(f.acodec && f.acodec !== 'none')
    )
    .sort((a, b) => {
      const aAac =
        (a.acodec || '').toLowerCase().includes('mp4a') || a.ext === 'm4a' ? 1000 : 0;
      const bAac =
        (b.acodec || '').toLowerCase().includes('mp4a') || b.ext === 'm4a' ? 1000 : 0;
      return bAac + (b.tbr || 0) - (aAac + (a.tbr || 0));
    });
  const bestAudioUrl = audioOnlyCandidates[0]?.url;

  const scored = [];
  const seen = new Set();

  for (const f of fmts) {
    if (!f.url || !/^https?:\/\//i.test(f.url)) continue;
    if (f.vcodec === 'none' && f.acodec === 'none') continue;
    if (seen.has(f.url)) continue;
    seen.add(f.url);
    const proto = detectProto(f.url, f.ext);
    const isAudioOnly = f.vcodec === 'none';
    const isVideoOnly = Boolean(f.vcodec && f.vcodec !== 'none' && f.acodec === 'none');
    const pairedAudioUrl = isVideoOnly && bestAudioUrl ? bestAudioUrl : undefined;
    const vcodecLower = (f.vcodec || '').toLowerCase();
    const isH264 = vcodecLower.startsWith('avc') || vcodecLower.includes('h264');
    const resPart = f.height
      ? `${f.height}p${f.fps && f.fps >= 50 ? Math.round(f.fps) : ''}`
      : f.format_note || f.format_id || '默认';
    const brPart = f.tbr ? ` · ${(f.tbr / 1000).toFixed(1)}Mbps` : '';
    const codecTag = isH264
      ? ' · H264'
      : vcodecLower.startsWith('hev') || vcodecLower.startsWith('hvc')
      ? ' · HEVC'
      : vcodecLower.startsWith('av01')
      ? ' · AV1'
      : '';
    const modeTag = isAudioOnly
      ? ' [仅音频]'
      : pairedAudioUrl
      ? ' [音画双轨]'
      : isVideoOnly
      ? ' [无声纯画面]'
      : '';

    const opt = {
      id: f.format_id || `fmt_${scored.length}`,
      label: `${resPart}${modeTag} (${(f.ext || proto).toUpperCase()}${codecTag})${brPart}`,
      url: f.url,
      audioUrl: pairedAudioUrl,
      protocol: proto,
      width: f.width,
      height: f.height,
      fps: f.fps,
      tbrKbps: f.tbr ? Math.round(f.tbr) : undefined,
      referer: f.http_headers?.Referer || f.http_headers?.referer || defaultReferer,
    };
    const hasSoundVideo = !isAudioOnly && (!isVideoOnly || Boolean(pairedAudioUrl));
    const score =
      (hasSoundVideo ? 20000 : isAudioOnly ? -10000 : -5000) +
      (!isAudioOnly && !isVideoOnly ? 500 : 0) +
      (isH264 ? 350 : 0) +
      (f.height || 0) * 10 +
      (f.tbr || 0) / 100;
    scored.push({ opt, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const options = scored.map((x) => x.opt);

  if (options.length === 0 && parsed.url) {
    options.push({
      id: 'best',
      label: '最佳可用画质',
      url: parsed.url,
      protocol: detectProto(parsed.url),
      referer: defaultReferer,
    });
  }

  return {
    platform: parsed.extractor_key || 'Web Stream',
    title: parsed.title || '在线直播/视频',
    author: parsed.uploader || parsed.channel,
    isLive: Boolean(parsed.is_live),
    originalUrl: url,
    referer: defaultReferer,
    options: options.slice(0, 15),
  };
}

// 仅对家庭局域网私有 IP 自动信任 Caddy tls internal 自签证书
function isPrivateLanHost(hostname) {
  if (!hostname) return false;
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local')) return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

app.on('certificate-error', (event, _webContents, url, _error, _certificate, callback) => {
  try {
    const u = new URL(url);
    if (isPrivateLanHost(u.hostname)) {
      event.preventDefault();
      callback(true);
      return;
    }
  } catch {}
  callback(false);
});

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#09090b',
    autoHideMenuBar: true,
    title: 'SyncStage 3D · 全栖私人放映厅与实时投屏系统',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  win.webContents.on('did-start-navigation', () => {
    stopWasapiCapture();
  });

  // 1. OBS 风格屏幕 / 窗口采集处理器：根据前端弹窗选定的 sourceId 与音频模式精准采集
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    const { sourceId, audioMode } = pendingCaptureConfig;
    pendingCaptureConfig = { sourceId: null, audioMode: 'system_no_self' };
    let grant = {};
    try {
      if (sourceId && /^(screen|window):/.test(sourceId)) {
        const types = [sourceId.startsWith('screen:') ? 'screen' : 'window'];
        const sources = await desktopCapturer.getSources({ types, thumbnailSize: { width: 0, height: 0 } });
        const video = sources.find((s) => s.id === sourceId);
        if (video) grant = audioMode === 'system' ? { video, audio: 'loopback' } : { video };
      }
    } catch (err) {
      console.warn('Capture source unavailable:', err.message);
    }
    // Electron 36 can throw on denial after consuming its one-shot callback.
    try { callback(grant); } catch (err) {
      if (grant.video) console.warn('Capture request failed:', err.message);
    }
  });

  // 2. 本地网卡层注入多域名自定义 Referer 与规范化 CORS 头（支持主副双源不同 CDN，且绝不覆盖带凭据的已有 CORS 头）
  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders };
    if (refererRulesByHost.size > 0) {
      try {
        const reqHost = new URL(details.url).hostname.toLowerCase();
        let matchedReferer = refererRulesByHost.get(reqHost);
        if (!matchedReferer) {
          for (const [ruleHost, ref] of refererRulesByHost.entries()) {
            if (reqHost.endsWith('.' + ruleHost)) {
              matchedReferer = ref;
              break;
            }
          }
        }
        if (matchedReferer) {
          headers['Referer'] = matchedReferer;
          headers['Origin'] = new URL(matchedReferer).origin;
        }
      } catch {}
    }
    callback({ requestHeaders: headers });
  });

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...details.responseHeaders };
    const hasCredentials = Object.entries(responseHeaders).some(
      ([k, v]) =>
        k.toLowerCase() === 'access-control-allow-credentials' &&
        Array.isArray(v) &&
        v.some((item) => String(item).toLowerCase() === 'true')
    );
    if (!hasCredentials) {
      // 外部媒体流（如 B 站/YouTube CDN）不带 credentials，可能回传特定 Origin 导致本地客户端 crossOrigin="anonymous" 拒播；
      // 先清除大小写变体再写单一 '*' 彻底规避重复头与跨域拦截
      for (const k of Object.keys(responseHeaders)) {
        if (k.toLowerCase() === 'access-control-allow-origin') {
          delete responseHeaders[k];
        }
      }
      responseHeaders['Access-Control-Allow-Origin'] = ['*'];
      responseHeaders['Access-Control-Allow-Headers'] = ['*'];
    }
    callback({ responseHeaders });
  });

  const resourceIndex = path.join(process.resourcesPath || '', 'web-dist', 'index.html');
  const bundledIndex = path.join(__dirname, 'web-dist', 'index.html');
  const siblingIndex = path.join(__dirname, '..', 'web', 'dist', 'index.html');
  if (fs.existsSync(resourceIndex)) {
    win.loadFile(resourceIndex);
  } else if (fs.existsSync(bundledIndex)) {
    win.loadFile(bundledIndex);
  } else if (fs.existsSync(siblingIndex)) {
    win.loadFile(siblingIndex);
  } else {
    win.loadURL('http://localhost:5173');
  }
}

ipcMain.on('syncstage:set-referer', (event, payload) => {
  try {
    const host = new URL(payload.url).hostname.toLowerCase();
    const ref = String(payload.referer || '').trim();
    if (!ref) {
      refererRulesByHost.delete(host);
    } else {
      refererRulesByHost.set(host, ref);
      if (refererRulesByHost.size > 16) {
        const oldest = refererRulesByHost.keys().next().value;
        if (oldest) refererRulesByHost.delete(oldest);
      }
    }
  } catch {}
  event.returnValue = true;
});

ipcMain.handle('syncstage:list-capture-sources', async () => {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 320, height: 180 },
    fetchWindowIcons: true,
  });
  return sources
    .filter((s) => s.name && s.name.trim().length > 0)
    .map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.id.startsWith('screen:') ? 'screen' : 'window',
      displayId: s.display_id || '',
      thumbnailDataUrl: s.thumbnail.toDataURL(),
      appIconDataUrl: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : '',
    }))
    .sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'screen' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
});

ipcMain.handle('syncstage:prepare-capture', async (_event, opts) => {
  const mode = opts?.audioMode;
  pendingCaptureConfig = {
    sourceId: opts?.sourceId || null,
    audioMode:
      mode === 'none' || mode === 'window' || mode === 'system_no_self' || mode === 'system'
        ? mode
        : 'system',
  };
  return { ok: true, wasapiAvailable: Boolean(resolveWasapiCapturePath()) };
});

ipcMain.handle('syncstage:start-wasapi-capture', async (event, opts) => {
  stopWasapiCapture();
  const binPath = resolveWasapiCapturePath();
  if (!binPath) {
    return { ok: false, error: '未检测到 wasapi-capture.exe，无法采集隔离音轨' };
  }

  const mode = opts?.mode === 'window' ? 'include' : 'exclude';
  const args = ['--mode', mode];

  if (mode === 'include') {
    const srcId = String(opts?.sourceId || '');
    const m = /^window:(\d+):/i.exec(srcId);
    if (!m) {
      return { ok: false, error: '所选采集源不是应用窗口，无法按窗口独占采音' };
    }
    if (BrowserWindow.getAllWindows().some(win => win.getMediaSourceId() === srcId)) {
      return { ok: false, error: '所选窗口属于放映厅，请选择游戏窗口或使用「剔除本软件」采音。' };
    }
    args.push('--hwnd', m[1]);
  } else {
    args.push('--pid', String(process.pid));
  }

  return await new Promise((resolve) => {
    let settled = false;
    let stderrBuf = '';
    const proc = spawn(binPath, args, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    wasapiCaptureProc = proc;

    const finish = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const readyTimer = setTimeout(() => {
      if (!settled) {
        stopWasapiCapture();
        finish({ ok: false, error: `WASAPI 采音初始化超时 (${stderrBuf.trim() || 'timeout'})` });
      }
    }, 2500);

    // 聚合成 20ms (960 帧 × 2 声道 × 4 字节 = 7680 字节) 规整包发给渲染进程 AudioWorklet
    const CHUNK_BYTES = 7680;
    let carry = Buffer.alloc(0);

    proc.stdout.on('data', (data) => {
      if (wasapiCaptureProc !== proc) return;
      const merged = carry.length > 0 ? Buffer.concat([carry, data]) : data;
      let offset = 0;
      while (offset + CHUNK_BYTES <= merged.length) {
        const slice = Buffer.from(merged.subarray(offset, offset + CHUNK_BYTES));
        if (!event.sender.isDestroyed()) {
          event.sender.send('syncstage:wasapi-pcm', slice);
        }
        offset += CHUNK_BYTES;
      }
      carry = offset < merged.length ? Buffer.from(merged.subarray(offset)) : Buffer.alloc(0);
    });

    proc.stderr.on('data', (d) => {
      stderrBuf += d.toString();
      if (!settled && stderrBuf.includes('READY:')) {
        clearTimeout(readyTimer);
        finish({ ok: true, mode });
      }
    });

    proc.on('error', (err) => {
      clearTimeout(readyTimer);
      if (wasapiCaptureProc === proc) wasapiCaptureProc = null;
      finish({ ok: false, error: err.message });
    });

    proc.on('exit', (code) => {
      clearTimeout(readyTimer);
      if (wasapiCaptureProc === proc) wasapiCaptureProc = null;
      if (!settled) {
        finish({ ok: false, error: `WASAPI 采音退出 (code=${code}): ${stderrBuf.trim()}` });
      }
    });
  });
});

ipcMain.handle('syncstage:stop-wasapi-capture', async () => {
  stopWasapiCapture();
  return { ok: true };
});

ipcMain.handle('syncstage:detect-public-ip', async () => {
  const ip = await localServer.detectPublicIpNow();
  return { ip };
});

ipcMain.handle('syncstage:open-firewall-ports', async () => {
  if (process.platform !== 'win32') {
    return { ok: false, error: '仅 Windows 需要防火墙放行助手' };
  }
  const cfg = localServer.ensureConfig();
  const webPort = Number(cfg.port) || 3001;
  const cmds = [
    `netsh advfirewall firewall delete rule name="SyncStage3D-TCP" >nul 2>&1`,
    `netsh advfirewall firewall delete rule name="SyncStage3D-UDP" >nul 2>&1`,
    `netsh advfirewall firewall add rule name="SyncStage3D-TCP" dir=in action=allow protocol=TCP localport=${webPort},7880,7881`,
    `netsh advfirewall firewall add rule name="SyncStage3D-UDP" dir=in action=allow protocol=UDP localport=7882,3478`,
  ];
  const rulesCommand = cmds.slice(0, 3).join(' & ') + ' && ' + cmds[3];

  try {
    await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `$p = Start-Process cmd.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '/c ${rulesCommand.replace(/'/g, "''")}'; exit $p.ExitCode`,
      ],
      { timeout: 30000, windowsHide: true }
    );
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '用户取消了防火墙管理员授权或执行失败',
    };
  }
});

ipcMain.handle('syncstage:resolve-stream-local', async (_event, payload) => {
  return await resolveStreamLocally(payload?.url || '', payload?.cookie || '');
});

ipcMain.handle('syncstage:local-server-status', async () => {
  return await localServer.getStatus();
});

ipcMain.handle('syncstage:local-server-start', async (_event, opts) => {
  return await localServer.start(opts || {});
});

ipcMain.handle('syncstage:local-server-stop', async () => {
  return await localServer.stop();
});

ipcMain.handle('syncstage:pick-movies-folder', async () => {
  const res = await dialog.showOpenDialog({
    title: '选择本机电影/视频库目录',
    properties: ['openDirectory'],
  });
  if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
    return { canceled: true, status: await localServer.getStatus() };
  }
  const chosen = res.filePaths[0];
  localServer.saveConfigPatch({ moviesDir: chosen });
  const prevStatus = await localServer.getStatus();
  let nextStatus = prevStatus;
  if (prevStatus.running && !prevStatus.external) {
    nextStatus = await localServer.start({ moviesDir: chosen });
  }
  return { canceled: false, moviesDir: chosen, status: nextStatus };
});

ipcMain.handle('syncstage:open-external', async (_event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    await shell.openExternal(url);
  }
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

let pendingPortCleanup = null;
app.on('before-quit', (event) => {
  stopWasapiCapture();
  localServer.stopSync();
  if (pendingPortCleanup || localServer.mappedPortEntries.length) {
    event.preventDefault();
    if (!pendingPortCleanup) {
      pendingPortCleanup = localServer.clearPortMappings().finally(() => {
        pendingPortCleanup = null;
        app.quit();
      });
    }
  }
});

app.on('window-all-closed', () => {
  stopWasapiCapture();
  localServer.stopSync();
  if (process.platform !== 'darwin') app.quit();
});
