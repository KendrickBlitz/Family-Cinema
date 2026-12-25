import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';

const execFileAsync = promisify(execFile);

export interface ResolvedStreamOption {
  id: string;
  label: string;
  qualityLabel?: string;
  url: string;
  audioUrl?: string;
  protocol: 'hls' | 'flv' | 'mp4' | 'other';
  width?: number;
  height?: number;
  fps?: number;
  tbrKbps?: number;
  referer?: string;
  userAgent?: string;
  lineName?: string;
}

export interface ResolvedStreamResult {
  platform: string;
  platformKey?: string;
  roomId?: string | null;
  title: string;
  author?: string;
  isLive: boolean;
  originalUrl: string;
  referer?: string;
  options: ResolvedStreamOption[];
  warning?: string;
}

function findYtDlpBinary(): string {
  const exe = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const candidates = [
    process.env.YTDLP_PATH || '',
    path.resolve(process.cwd(), 'bin', exe),
    path.resolve(process.cwd(), '..', 'bin', exe),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return exe;
}

function detectProtocol(url: string, ext?: string): ResolvedStreamOption['protocol'] {
  let pathname = '';
  try {
    pathname = new URL(url).pathname.toLowerCase();
  } catch {
    pathname = (url || '').split(/[?#]/)[0].toLowerCase();
  }
  const cleanExt = (ext || '').toLowerCase();
  if (pathname.endsWith('.m3u8') || cleanExt === 'm3u8') return 'hls';
  if (pathname.endsWith('.flv') || cleanExt === 'flv') return 'flv';
  if (pathname.endsWith('.mp4') || cleanExt === 'mp4') return 'mp4';
  return 'other';
}

function detectPlatformMeta(rawUrl: string): { platformKey: string; roomId: string | null } {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const parts = u.pathname.split('/').filter(Boolean);
    const seg = parts[0] === 'topic' ? (u.searchParams.get('rid')?.trim() || parts.at(-1) || null) : (parts[0] || null);
    if (host === 'live.bilibili.com' || host === 'www.bilibili.com' || host === 'bilibili.com' || host === 'm.bilibili.com' || host === 'b23.tv') {
      return { platformKey: 'bilibili', roomId: host === 'live.bilibili.com' ? seg : null };
    }
    if (host === 'www.huya.com' || host === 'huya.com' || host === 'm.huya.com') {
      return { platformKey: 'huya', roomId: seg };
    }
    if (host === 'www.douyu.com' || host === 'douyu.com' || host === 'm.douyu.com') {
      return { platformKey: 'douyu', roomId: seg };
    }
    if (host === 'live.douyin.com' || host === 'www.douyin.com' || host === 'douyin.com') {
      return { platformKey: 'douyin', roomId: seg };
    }
    if (host === 'www.twitch.tv' || host === 'twitch.tv' || host === 'm.twitch.tv') {
      return { platformKey: 'twitch', roomId: seg };
    }
    if (host === 'www.youtube.com' || host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtu.be') {
      const vid = host === 'youtu.be' ? seg : (u.pathname === '/watch' ? u.searchParams.get('v') : seg);
      return { platformKey: 'youtube', roomId: vid };
    }
  } catch {}
  return { platformKey: 'direct', roomId: null };
}

function isDirectMediaUrl(url: string): boolean {
  const clean = url.split(/[?#]/, 1)[0].toLowerCase();
  return (
    clean.endsWith('.m3u8') ||
    clean.endsWith('.flv') ||
    clean.endsWith('.ts') ||
    clean.endsWith('.mp4') ||
    clean.endsWith('.webm') ||
    clean.endsWith('.mp3') ||
    clean.endsWith('.aac')
  );
}

/**
 * B 站直播快速原生解析（无需依赖外部进程即可返回全档位画质 + 多条 CDN 线路）
 */
async function tryResolveBilibiliLive(
  inputUrl: string,
  cookie?: string
): Promise<ResolvedStreamResult | null> {
  const m = /live\.bilibili\.com\/(?:h5\/|blanc\/)?(\d+)/i.exec(inputUrl);
  if (!m) return null;
  const shortId = m[1];
  const headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Referer: `https://live.bilibili.com/${shortId}`,
  };
  if (cookie?.trim()) headers['Cookie'] = cookie.trim();

  const initResp = await fetch(
    `https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${shortId}`,
    { headers }
  );
  const initJson = (await initResp.json()) as {
    code?: number;
    data?: { room_id?: number; title?: string; live_status?: number; uid?: number };
  };
  if (initJson.code !== 0 || !initJson.data?.room_id) return null;

  const roomId = initJson.data.room_id;
  const title = initJson.data.title || `B站直播间 ${roomId}`;
  const isLive = initJson.data.live_status === 1;
  if (!isLive) {
    return {
      platform: 'Bilibili Live',
      platformKey: 'bilibili',
      roomId: String(roomId),
      title,
      isLive: false,
      originalUrl: inputUrl,
      referer: `https://live.bilibili.com/${roomId}`,
      options: [],
      warning: '该 B 站直播间当前未开播',
    };
  }

  const playResp = await fetch(
    `https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id=${roomId}&protocol=0,1&format=0,1,2&codec=0,1&qn=10000&platform=web&ptype=8`,
    { headers }
  );
  const playJson = (await playResp.json()) as {
    code?: number;
    data?: {
      playurl_info?: {
        playurl?: {
          g_qn_desc?: Array<{ qn: number; desc: string }>;
          stream?: Array<{
            protocol_name?: string;
            format?: Array<{
              format_name?: string;
              codec?: Array<{
                codec_name?: string;
                current_qn?: number;
                accept_qn?: number[];
                base_url?: string;
                url_info?: Array<{ host?: string; extra?: string }>;
              }>;
            }>;
          }>;
        };
      };
    };
  };

  const playurl = playJson.data?.playurl_info?.playurl;
  if (!playurl?.stream?.length) return null;

  const qnMap = new Map<number, string>();
  for (const d of playurl.g_qn_desc || []) {
    qnMap.set(d.qn, d.desc);
  }

  const options: ResolvedStreamOption[] = [];
  const seen = new Set<string>();

  for (const st of playurl.stream) {
    for (const fmt of st.format || []) {
      for (const cd of fmt.codec || []) {
        const qnLabel = qnMap.get(cd.current_qn || 0) || `QN ${cd.current_qn || ''}`;
        const fmtName = (fmt.format_name || st.protocol_name || 'stream').toUpperCase();
        const codecName = (cd.codec_name || 'avc').toUpperCase();
        const infos = cd.url_info || [];
        infos.forEach((uinfo, idx) => {
          if (!uinfo.host || !cd.base_url) return;
          const fullUrl = `${uinfo.host}${cd.base_url}${uinfo.extra || ''}`;
          if (seen.has(fullUrl)) return;
          seen.add(fullUrl);
          options.push({
            id: `bili_${fmtName}_${codecName}_${idx}`,
            label: `${qnLabel} · ${fmtName}/${codecName} · 线路 ${idx + 1}`,
            qualityLabel: qnLabel,
            url: fullUrl,
            protocol: detectProtocol(fullUrl, fmt.format_name),
            referer: `https://live.bilibili.com/${roomId}`,
            userAgent: headers['User-Agent'],
            lineName: `线路 ${idx + 1}`,
          });
        });
      }
    }
  }

  // 优先排序：HLS/fMP4(AVC) 在前，FLV 次之，方便浏览器直接稳定播放
  options.sort((a, b) => {
    const score = (x: ResolvedStreamOption) =>
      (x.protocol === 'hls' ? 20 : x.protocol === 'flv' ? 10 : 0) +
      (x.label.includes('AVC') ? 5 : 0);
    return score(b) - score(a);
  });

  return {
    platform: 'Bilibili Live',
    platformKey: 'bilibili',
    roomId: String(roomId),
    title,
    isLive: true,
    originalUrl: inputUrl,
    referer: `https://live.bilibili.com/${roomId}`,
    options: options.slice(0, 12),
  };
}

/**
 * 过滤 B 站 PCDN/MCDN 异常节点（如 mountaintoys.cn:8082、mcdn.bilivideo.cn:8082），优先官方 443 端口 bilivideo.com 节点
 */
function pickOfficialBiliCdnUrl(baseUrl?: string, backupUrls?: string[]): string {
  const candidates = [...(Array.isArray(backupUrls) ? backupUrls : []), baseUrl || ''].filter(Boolean);
  const isPcdn = (u: string) => {
    try {
      const parsed = new URL(u);
      const h = parsed.hostname.toLowerCase();
      if (h.includes('mcdn.') || h.includes('mountaintoys.') || h.includes('szbdyd.')) return true;
      if (parsed.port && parsed.port !== '443' && parsed.port !== '80') return true;
      return false;
    } catch {
      return true;
    }
  };
  const official = candidates.find((u) => !isPcdn(u));
  return official || candidates[0] || '';
}

/**
 * B 站普通视频（BV / av / b23.tv）快速原生解析：
 * 首选官方 bilivideo.com 节点的单文件音画合一 MP4（fnval=1&platform=html5，100% 带声且无 PCDN 断连），
 * 同时提供去 PCDN 后的官方 CDN 高清双轨选项。
 */
async function tryResolveBilibiliVod(
  inputUrl: string,
  cookie?: string
): Promise<ResolvedStreamResult | null> {
  let effectiveUrl = inputUrl;
  const headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Referer: 'https://www.bilibili.com/',
  };
  if (cookie?.trim()) headers['Cookie'] = cookie.trim();

  if (/^https?:\/\/b23\.tv\//i.test(effectiveUrl)) {
    try {
      const redir = await fetch(effectiveUrl, { headers, redirect: 'follow' });
      if (redir.url) effectiveUrl = redir.url;
    } catch {}
  }

  const bvMatch = /bilibili\.com\/video\/(BV[0-9A-Za-z]+)/i.exec(effectiveUrl);
  const avMatch = !bvMatch ? /bilibili\.com\/video\/av(\d+)/i.exec(effectiveUrl) : null;
  if (!bvMatch && !avMatch) return null;

  const pageMatch = /[?&]p=(\d+)/i.exec(effectiveUrl);
  const pageNum = Math.max(1, Number(pageMatch?.[1] || 1));
  const idQuery = bvMatch ? `bvid=${bvMatch[1]}` : `aid=${avMatch![1]}`;
  const videoReferer = bvMatch
    ? `https://www.bilibili.com/video/${bvMatch[1]}`
    : `https://www.bilibili.com/video/av${avMatch![1]}`;
  headers.Referer = videoReferer;

  const viewResp = await fetch(`https://api.bilibili.com/x/web-interface/view?${idQuery}`, { headers });
  const viewJson = (await viewResp.json()) as {
    code?: number;
    data?: {
      bvid?: string;
      title?: string;
      cid?: number;
      owner?: { name?: string };
      pages?: Array<{ page?: number; cid?: number; part?: string }>;
    };
  };
  if (viewJson.code !== 0 || !viewJson.data) return null;

  const pageItem = viewJson.data.pages?.find((p) => p.page === pageNum) || viewJson.data.pages?.[0];
  const cid = pageItem?.cid || viewJson.data.cid;
  const bvid = viewJson.data.bvid || bvMatch?.[1] || '';
  if (!cid) return null;

  const title =
    pageNum > 1 && pageItem?.part
      ? `${viewJson.data.title || 'B站视频'} - P${pageNum} ${pageItem.part}`
      : viewJson.data.title || `B站视频 ${bvid}`;
  const author = viewJson.data.owner?.name;

  const options: ResolvedStreamOption[] = [];
  const qnNames: Record<number, string> = {
    120: '4K',
    116: '1080p60',
    112: '1080p+',
    80: '1080p',
    64: '720p',
    32: '480p',
    16: '360p',
  };

  // 1) 首选：单文件音画合一官方 MP4（platform=html5&high_quality=1&fnval=1），100% 有声且自带 CORS *
  try {
    const durlResp = await fetch(
      `https://api.bilibili.com/x/player/playurl?${bvid ? `bvid=${bvid}` : idQuery}&cid=${cid}&fnval=1&qn=80&platform=html5&high_quality=1`,
      { headers }
    );
    const durlJson = (await durlResp.json()) as {
      code?: number;
      data?: {
        quality?: number;
        durl?: Array<{ url?: string; backup_url?: string[]; size?: number }>;
      };
    };
    const d0 = durlJson.data?.durl?.[0];
    const muxedUrl = pickOfficialBiliCdnUrl(d0?.url, d0?.backup_url);
    if (durlJson.code === 0 && muxedUrl) {
      const qn = durlJson.data?.quality || 64;
      options.push({
        id: `bili_muxed_${qn}`,
        label: `${qnNames[qn] || `${qn}`} · 音画合一直出 (MP4 · 推荐)`,
        qualityLabel: qnNames[qn] || `${qn}`,
        url: muxedUrl,
        protocol: 'mp4',
        height: qn >= 80 ? 1080 : qn >= 64 ? 720 : 480,
        referer: videoReferer,
        userAgent: headers['User-Agent'],
      });
    }
  } catch {}

  // 2) 备选：官方 CDN 去 PCDN 的 DASH 音画双轨（带 Cookie 时可解锁 1080p/4K）
  try {
    const dashResp = await fetch(
      `https://api.bilibili.com/x/player/playurl?${bvid ? `bvid=${bvid}` : idQuery}&cid=${cid}&fnval=16&qn=112`,
      { headers }
    );
    const dashJson = (await dashResp.json()) as {
      code?: number;
      data?: {
        dash?: {
          video?: Array<{
            id?: number;
            baseUrl?: string;
            backupUrl?: string[];
            codecs?: string;
            width?: number;
            height?: number;
            bandwidth?: number;
            frameRate?: string;
          }>;
          audio?: Array<{
            id?: number;
            baseUrl?: string;
            backupUrl?: string[];
            bandwidth?: number;
          }>;
        };
      };
    };
    const dash = dashJson.data?.dash;
    if (dash?.video?.length && dash?.audio?.length) {
      const sortedAudios = [...dash.audio].sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
      const bestAudioUrl = pickOfficialBiliCdnUrl(sortedAudios[0].baseUrl, sortedAudios[0].backupUrl);
      const seenDash = new Set<string>();
      const sortedVideos = [...dash.video].sort((a, b) => {
        const aH264 = (a.codecs || '').startsWith('avc') ? 1 : 0;
        const bH264 = (b.codecs || '').startsWith('avc') ? 1 : 0;
        return (b.height || 0) * 10 + bH264 * 500 - ((a.height || 0) * 10 + aH264 * 500);
      });
      for (const v of sortedVideos) {
        const vUrl = pickOfficialBiliCdnUrl(v.baseUrl, v.backupUrl);
        if (!vUrl || !bestAudioUrl || seenDash.has(vUrl)) continue;
        seenDash.add(vUrl);
        const codec = (v.codecs || '').startsWith('avc')
          ? 'H264'
          : (v.codecs || '').startsWith('hev') || (v.codecs || '').startsWith('hvc')
          ? 'HEVC'
          : 'AV1';
        const qLabel = qnNames[v.id || 0] || `${v.height || 720}p`;
        const mbps = v.bandwidth ? ` · ${(v.bandwidth / 1_000_000).toFixed(1)}Mbps` : '';
        options.push({
          id: `bili_dash_${v.id}_${codec}`,
          label: `${qLabel} [官方双轨] (${codec})${mbps}`,
          qualityLabel: qLabel,
          url: vUrl,
          audioUrl: bestAudioUrl,
          protocol: 'mp4',
          width: v.width,
          height: v.height,
          referer: videoReferer,
          userAgent: headers['User-Agent'],
        });
        if (options.length >= 8) break;
      }
    }
  } catch {}

  if (options.length === 0) return null;
  return {
    platform: 'Bilibili Video',
    platformKey: 'bilibili',
    roomId: null,
    title,
    author,
    isLive: false,
    originalUrl: inputUrl,
    referer: videoReferer,
    options,
  };
}

/**
 * 通用多平台直播/点播解析（支持斗鱼、虎牙、抖音、Twitch、YouTube、B站、Kick 等 yt-dlp 全生态站点 + 直链探测）
 */
export async function resolveStreamUrl(
  rawUrl: string,
  cookie?: string
): Promise<ResolvedStreamResult> {
  const url = (rawUrl || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error('请输入有效的 http:// 或 https:// 直播间或直链地址');
  }

  // 1. 直接媒体流 URL
  if (isDirectMediaUrl(url)) {
    const proto = detectProtocol(url);
    return {
      platform: 'Direct Stream',
      platformKey: 'direct',
      roomId: null,
      title: decodeURIComponent(path.basename(url.split('?')[0]) || '直链视频流'),
      isLive: proto === 'hls' || proto === 'flv',
      originalUrl: url,
      options: [
        {
          id: 'direct_0',
          label: `直链原画 (${proto.toUpperCase()})`,
          qualityLabel: 'Source',
          url,
          protocol: proto,
        },
      ],
    };
  }

  // 2. B 站直播快速原生解析
  try {
    const bili = await tryResolveBilibiliLive(url, cookie);
    if (bili && (bili.options.length > 0 || !bili.isLive)) {
      return bili;
    }
  } catch {
    // 回退 yt-dlp
  }

  // 2.5 B 站普通视频快速原生解析（优先官方单文件音画合一 MP4，彻底规避 PCDN 断连与无声）
  try {
    const biliVod = await tryResolveBilibiliVod(url, cookie);
    if (biliVod && biliVod.options.length > 0) {
      return biliVod;
    }
  } catch {
    // 回退 yt-dlp
  }

  // 3. yt-dlp 通用多平台解析
  const ytdlp = findYtDlpBinary();
  const args = [
    '--dump-single-json',
    '--no-playlist',
    '--no-warnings',
    '--skip-download',
  ];
  if (cookie?.trim()) {
    args.push('--add-header', `Cookie: ${cookie.trim()}`);
  }
  args.push(url);

  let stdout = '';
  try {
    const res = await execFileAsync(ytdlp, args, {
      timeout: 22000,
      maxBuffer: 12 * 1024 * 1024,
      windowsHide: true,
    });
    stdout = res.stdout;
  } catch (err) {
    const msg =
      err && typeof err === 'object' && 'stderr' in err && typeof err.stderr === 'string'
        ? err.stderr.trim().split('\n').slice(-2).join(' ')
        : err instanceof Error
        ? err.message
        : String(err);
    throw new Error(`解析该链接失败（请确认主播已开播或该平台需要填写 Cookie）：${msg.slice(0, 180)}`);
  }

  const parsed = JSON.parse(stdout) as {
    title?: string;
    uploader?: string;
    channel?: string;
    extractor_key?: string;
    is_live?: boolean;
    url?: string;
    http_headers?: Record<string, string>;
    formats?: Array<{
      format_id?: string;
      format_note?: string;
      ext?: string;
      url?: string;
      width?: number;
      height?: number;
      fps?: number;
      tbr?: number;
      vcodec?: string;
      acodec?: string;
      protocol?: string;
      http_headers?: Record<string, string>;
    }>;
  };

  const defaultReferer = parsed.http_headers?.Referer || parsed.http_headers?.referer || url;
  const fmts = Array.isArray(parsed.formats) ? parsed.formats : [];

  // 识别 DASH 音画分离点播流（如 B 站 / YouTube 1080p+）的最高音质独立音轨，供前端双轨同步播放彻底解决视频无声问题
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

  const scoredOptions: Array<{ opt: ResolvedStreamOption; score: number }> = [];
  const seenUrls = new Set<string>();

  for (const f of fmts) {
    if (!f.url || !/^https?:\/\//i.test(f.url)) continue;
    if (f.vcodec === 'none' && f.acodec === 'none') continue;
    if (seenUrls.has(f.url)) continue;
    seenUrls.add(f.url);

    const proto = detectProtocol(f.url, f.ext);
    const isAudioOnly = f.vcodec === 'none';
    const isVideoOnly = Boolean(f.vcodec && f.vcodec !== 'none' && f.acodec === 'none');
    const pairedAudioUrl = isVideoOnly && bestAudioUrl ? bestAudioUrl : undefined;
    const vcodecLower = (f.vcodec || '').toLowerCase();
    const isH264 = vcodecLower.startsWith('avc') || vcodecLower.includes('h264');

    const resPart = f.height
      ? `${f.height}p${f.fps && f.fps >= 50 ? Math.round(f.fps) : ''}`
      : f.format_note || f.format_id || '默认';
    const brPart = f.tbr ? ` · ${(f.tbr / 1000).toFixed(1)}Mbps` : '';
    const codecTag = isH264 ? ' · H264' : vcodecLower.startsWith('hev') || vcodecLower.startsWith('hvc') ? ' · HEVC' : vcodecLower.startsWith('av01') ? ' · AV1' : '';
    const modeTag = isAudioOnly
      ? ' [仅音频]'
      : pairedAudioUrl
      ? ' [音画双轨]'
      : isVideoOnly
      ? ' [无声纯画面]'
      : '';

    const opt: ResolvedStreamOption = {
      id: f.format_id || `fmt_${scoredOptions.length}`,
      label: `${resPart}${modeTag} (${(f.ext || proto).toUpperCase()}${codecTag})${brPart}`,
      qualityLabel: resPart,
      url: f.url,
      audioUrl: pairedAudioUrl,
      protocol: proto,
      width: f.width,
      height: f.height,
      fps: f.fps,
      tbrKbps: f.tbr ? Math.round(f.tbr) : undefined,
      referer: f.http_headers?.Referer || f.http_headers?.referer || defaultReferer,
      userAgent: f.http_headers?.['User-Agent'] || parsed.http_headers?.['User-Agent'],
    };

    const hasSoundVideo = !isAudioOnly && (!isVideoOnly || Boolean(pairedAudioUrl));
    const score =
      (hasSoundVideo ? 20000 : isAudioOnly ? -10000 : -5000) +
      (!isAudioOnly && !isVideoOnly ? 500 : 0) +
      (isH264 ? 350 : 0) +
      (f.height || 0) * 10 +
      (f.tbr || 0) / 100;

    scoredOptions.push({ opt, score });
  }

  scoredOptions.sort((a, b) => b.score - a.score);
  const options: ResolvedStreamOption[] = scoredOptions.map((x) => x.opt);

  if (options.length === 0 && parsed.url) {
    options.push({
      id: 'best',
      label: '最佳可用画质',
      qualityLabel: 'Source',
      url: parsed.url,
      protocol: detectProtocol(parsed.url),
      referer: defaultReferer,
      userAgent: parsed.http_headers?.['User-Agent'],
    });
  }

  const meta = detectPlatformMeta(url);
  return {
    platform: parsed.extractor_key || 'Web Stream',
    platformKey: meta.platformKey,
    roomId: meta.roomId,
    title: parsed.title || '在线直播/视频',
    author: parsed.uploader || parsed.channel,
    isLive: Boolean(parsed.is_live),
    originalUrl: url,
    referer: defaultReferer,
    options: options.slice(0, 15),
  };
}
