const { app, BrowserWindow, desktopCapturer, dialog, ipcMain, session, shell } = require('electron');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const fs = require('node:fs');
const { LocalServerManager } = require('./localServer.cjs');

const execFileAsync = promisify(execFile);

const refererRulesByHost = new Map();
let pendingCaptureConfig = { sourceId: null, audioMode: 'system' };
const localServer = new LocalServerManager();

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
    },
  });

  // 1. OBS 风格屏幕 / 窗口采集处理器：根据前端弹窗选定的 sourceId 与音频模式精准采集
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      if (sources.length === 0) {
        callback({});
        return;
      }
      const chosen =
        (pendingCaptureConfig.sourceId &&
          sources.find((s) => s.id === pendingCaptureConfig.sourceId)) ||
        sources[0];
      const audioMode = pendingCaptureConfig.audioMode || 'system';
      pendingCaptureConfig = { sourceId: null, audioMode: 'system' };

      if (audioMode === 'none') {
        callback({ video: chosen });
      } else {
        callback({ video: chosen, audio: 'loopback' });
      }
    } catch {
      callback({});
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

ipcMain.on('syncstage:set-referer', (_event, payload) => {
  try {
    const host = new URL(payload.url).hostname.toLowerCase();
    const ref = String(payload.referer || '').trim();
    if (!ref) {
      refererRulesByHost.delete(host);
      return;
    }
    refererRulesByHost.set(host, ref);
    if (refererRulesByHost.size > 16) {
      const oldest = refererRulesByHost.keys().next().value;
      if (oldest) refererRulesByHost.delete(oldest);
    }
  } catch {}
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
  pendingCaptureConfig = {
    sourceId: opts?.sourceId || null,
    audioMode: opts?.audioMode === 'none' ? 'none' : 'system',
  };
  return { ok: true };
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

app.on('before-quit', () => {
  localServer.stopSync();
});

app.on('window-all-closed', () => {
  localServer.stopSync();
  if (process.platform !== 'darwin') app.quit();
});
