import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';

const execFileAsync = promisify(execFile);

export interface ResolvedStreamOption {
  id: string;
  label: string;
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
  const lower = (url || '').toLowerCase();
  if (lower.includes('.m3u8') || ext === 'm3u8') return 'hls';
  if (lower.includes('.flv') || ext === 'flv') return 'flv';
  if (lower.includes('.mp4') || ext === 'mp4') return 'mp4';
  return 'other';
}

function isDirectMediaUrl(url: string): boolean {
  const clean = url.split('?')[0].toLowerCase();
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
    title,
    isLive: true,
    originalUrl: inputUrl,
    referer: `https://live.bilibili.com/${roomId}`,
    options: options.slice(0, 12),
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
      title: decodeURIComponent(path.basename(url.split('?')[0]) || '直链视频流'),
      isLive: proto === 'hls' || proto === 'flv',
      originalUrl: url,
      options: [
        {
          id: 'direct_0',
          label: `直链原画 (${proto.toUpperCase()})`,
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
      url: parsed.url,
      protocol: detectProtocol(parsed.url),
      referer: defaultReferer,
      userAgent: parsed.http_headers?.['User-Agent'],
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
