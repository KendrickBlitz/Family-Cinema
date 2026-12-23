import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { isIP } from 'node:net';
import { Transform } from 'node:stream';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { NasWanProfile } from './types.js';

const execFileAsync = promisify(execFile);

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.webm', '.mov', '.avi', '.ts', '.m2ts', '.m4v']);
const SUB_EXTS = ['.srt', '.vtt', '.ass'];
const BROWSER_AUDIO_CODECS = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);

export interface NasEntryItem {
  name: string;
  relPath: string;
  isDir: boolean;
  sizeBytes: number;
  ext: string;
  hasExternalSub: boolean;
}

export interface ProbedMediaInfo {
  relPath: string;
  filename: string;
  sizeBytes: number;
  durationSec: number;
  videoCodec: string;
  audioTracks: Array<{ index: number; codec: string; language?: string; title?: string }>;
  embeddedSubCount: number;
  externalSubRelPath: string | null;
  needsAudioRemux: boolean;
}

interface TicketPayload {
  relPath: string;
  nonce: string;
  durationSec: number;
  needsAudioRemux: boolean;
  externalSubRelPath: string | null;
  embeddedSubCount: number;
  audioStreamOrdinal: number;
}

/**
 * 判断客户端 IP 是否属于家庭局域网 / 本机回环 (走内网交换机，不消耗家庭公网上行带宽)
 */
export function isLanAddress(rawIp?: string): boolean {
  if (!rawIp) return false;
  const first = rawIp.split(',')[0].trim().replace(/^::ffff:/, '');
  if (first === '127.0.0.1' || first === '::1' || first === 'localhost') return true;
  if (first.includes(':') && (first.startsWith('fe80:') || first.startsWith('fc') || first.startsWith('fd'))) return true;

  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(first);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return (
    a === 10 ||
    a === 127 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254)
  );
}

/**
 * Only trust the first X-Forwarded-For hop when the immediate TCP peer is a LAN/loopback proxy.
 */
export function resolveSocketIp(address: string | undefined, xffHeader: unknown): string {
  const peer = (address || '').trim();
  const xff = typeof xffHeader === 'string' ? xffHeader.split(',')[0]?.trim() : '';
  if (xff && isLanAddress(peer) && isIP(xff)) return xff;
  return peer;
}

/**
 * 实时统计家庭宽带对公网 (非局域网) 输出的 NAS 视频流速率 (Mbps)，辅助规避运营商 PCDN 误判
 */
export class WanEgressMeter {
  private buckets = new Map<number, number>(); // epochSecond -> bytes
  private activeWanStreams = 0;

  recordWanBytes(bytes: number) {
    const sec = Math.floor(Date.now() / 1000);
    this.buckets.set(sec, (this.buckets.get(sec) || 0) + bytes);
    if (this.buckets.size > 12) {
      for (const k of this.buckets.keys()) {
        if (k < sec - 6) this.buckets.delete(k);
      }
    }
  }

  incStream() {
    this.activeWanStreams++;
  }

  decStream() {
    this.activeWanStreams = Math.max(0, this.activeWanStreams - 1);
  }

  getStats(): { wanEgressMbps: number; activeWanStreams: number } {
    const nowSec = Math.floor(Date.now() / 1000);
    let sumBytes = 0;
    // 取最近完整 3 秒滑窗均值
    for (let s = nowSec - 3; s <= nowSec - 1; s++) {
      sumBytes += this.buckets.get(s) || 0;
    }
    const mbps = Number(((sumBytes * 8) / (3 * 1_000_000)).toFixed(2));
    return { wanEgressMbps: mbps, activeWanStreams: this.activeWanStreams };
  }
}

export class NasLibraryManager {
  private nasRoot: string;
  private secret: string;
  private activeNonce = crypto.randomBytes(8).toString('hex');
  private activeTickets = new Map<string, TicketPayload>();
  private hasVaapi = fs.existsSync('/dev/dri/renderD128');
  public meter = new WanEgressMeter();

  constructor(nasRoot: string, secret: string) {
    this.nasRoot = path.resolve(nasRoot);
    this.secret = secret;
  }

  async initFallbackSample(fallbackWritableDir: string) {
    try {
      await fsp.access(this.nasRoot);
    } catch {
      this.nasRoot = path.resolve(fallbackWritableDir);
      await fsp.mkdir(this.nasRoot, { recursive: true });
    }
  }

  getRootPath(): string {
    return this.nasRoot;
  }

  private resolveSafe(relPath = ''): string {
    const cleaned = relPath.replace(/^[/\\]+/, '');
    const full = path.resolve(this.nasRoot, cleaned);
    if (full !== this.nasRoot && !full.startsWith(this.nasRoot + path.sep)) {
      throw new Error('非法路径访问已拦截');
    }
    return full;
  }

  async browse(subpath = ''): Promise<{ currentPath: string; items: NasEntryItem[] }> {
    const targetDir = this.resolveSafe(subpath);
    const dirents = await fsp.readdir(targetDir, { withFileTypes: true });
    const allNames = new Set(dirents.map((d) => d.name));
    const items: NasEntryItem[] = [];

    for (const d of dirents) {
      if (d.name.startsWith('.')) continue;
      const full = path.join(targetDir, d.name);
      const rel = path.relative(this.nasRoot, full).split(path.sep).join('/');

      if (d.isDirectory()) {
        items.push({
          name: d.name,
          relPath: rel,
          isDir: true,
          sizeBytes: 0,
          ext: '',
          hasExternalSub: false,
        });
      } else if (d.isFile()) {
        const ext = path.extname(d.name).toLowerCase();
        if (!VIDEO_EXTS.has(ext)) continue;
        const st = await fsp.stat(full).catch(() => null);
        const stem = d.name.slice(0, d.name.length - ext.length);
        const hasExternalSub = SUB_EXTS.some((se) => allNames.has(stem + se));
        items.push({
          name: d.name,
          relPath: rel,
          isDir: false,
          sizeBytes: st?.size || 0,
          ext,
          hasExternalSub,
        });
      }
    }

    items.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });

    const cleanCurrent = path.relative(this.nasRoot, targetDir).split(path.sep).join('/');
    return { currentPath: cleanCurrent === '.' ? '' : cleanCurrent, items };
  }

  async probeMedia(relPath: string): Promise<ProbedMediaInfo> {
    const full = this.resolveSafe(relPath);
    const st = await fsp.stat(full);
    if (!st.isFile()) throw new Error('目标不是有效的媒体文件');

    const ext = path.extname(full).toLowerCase();
    const stem = full.slice(0, full.length - ext.length);
    let externalSubRelPath: string | null = null;
    for (const se of SUB_EXTS) {
      if (fs.existsSync(stem + se)) {
        externalSubRelPath = path.relative(this.nasRoot, stem + se).split(path.sep).join('/');
        break;
      }
    }

    let durationSec = 0;
    let videoCodec = 'h264';
    const audioTracks: ProbedMediaInfo['audioTracks'] = [];
    let embeddedSubCount = 0;

    try {
      const { stdout } = await execFileAsync('ffprobe', [
        '-v', 'quiet',
        '-print_format', 'json',
        '-show_format',
        '-show_streams',
        full,
      ]);
      const parsed = JSON.parse(stdout);
      durationSec = Number(parsed?.format?.duration || 0);
      let audioOrd = 0;
      for (const s of parsed?.streams || []) {
        if (s.codec_type === 'video' && videoCodec === 'h264') {
          videoCodec = (s.codec_name || 'h264').toLowerCase();
        } else if (s.codec_type === 'audio') {
          audioTracks.push({
            index: audioOrd++,
            codec: (s.codec_name || 'unknown').toLowerCase(),
            language: s.tags?.language,
            title: s.tags?.title,
          });
        } else if (s.codec_type === 'subtitle') {
          embeddedSubCount++;
        }
      }
    } catch {
      // 无 ffprobe 时按扩展名回退判断
    }

    const firstAudio = audioTracks[0]?.codec || 'aac';
    const needsAudioRemux =
      ext !== '.mp4' && ext !== '.webm' ? true : !BROWSER_AUDIO_CODECS.has(firstAudio);

    return {
      relPath,
      filename: path.basename(full),
      sizeBytes: st.size,
      durationSec,
      videoCodec,
      audioTracks,
      embeddedSubCount,
      externalSubRelPath,
      needsAudioRemux,
    };
  }

  /**
   * 签发单场次专属 NAS 放映票据（切片后旧票据立即作废，防止越权遍历下载 NAS 私有文件）
   */
  issueActiveMovieTicket(info: ProbedMediaInfo, audioStreamOrdinal = 0): string {
    this.activeNonce = crypto.randomBytes(8).toString('hex');
    this.activeTickets.clear();

    const raw = `${info.relPath}|${this.activeNonce}|${audioStreamOrdinal}`;
    const sig = crypto.createHmac('sha256', this.secret).update(raw).digest('hex').slice(0, 24);
    const ticket = `nas_${sig}`;
    this.activeTickets.set(ticket, {
      relPath: info.relPath,
      nonce: this.activeNonce,
      durationSec: info.durationSec,
      needsAudioRemux: info.needsAudioRemux,
      externalSubRelPath: info.externalSubRelPath,
      embeddedSubCount: info.embeddedSubCount,
      audioStreamOrdinal,
    });
    return ticket;
  }

  getTicket(ticket: string): TicketPayload | null {
    return this.activeTickets.get(ticket) || null;
  }

  /**
   * 输出 NAS 视频流：
   * - 局域网客户端 (isLan = true) 永远享受千兆内网无损原画（MP4 走 206 Range 零拷贝，MKV/DTS 走 -c:v copy 仅转 AAC 音轨）；
   * - 公网客户端 (isLan = false) 按房主设定的 wanProfile 智能限流并计入家宽上行仪表盘，严防吃满家宽触发 PCDN。
   */
  async streamMovie(params: {
    req: FastifyRequest;
    reply: FastifyReply;
    ticket: string;
    wanProfile: NasWanProfile;
    startSec: number;
    isLanClient: boolean;
  }) {
    const meta = this.getTicket(params.ticket);
    if (!meta) {
      return params.reply.code(404).send({ error: 'NAS 放映票据已过期或不存在' });
    }
    const fullPath = this.resolveSafe(meta.relPath);
    const stat = await fsp.stat(fullPath);

    // 判断是否可以走零 CPU 开销的原盘 HTTP 206 Range 直出（选非默认音轨时必须走 FFmpeg 映射）
    const canDirectRange =
      !meta.needsAudioRemux &&
      meta.audioStreamOrdinal === 0 &&
      params.startSec <= 0.5 &&
      (params.isLanClient || params.wanProfile === 'original');

    if (canDirectRange) {
      const range = params.req.headers.range;
      const total = stat.size;
      if (total <= 0) {
        if (range) {
          params.reply.header('Content-Range', 'bytes */0');
          return params.reply.code(416).send();
        }
        params.reply.code(200);
        params.reply.header('Accept-Ranges', 'bytes');
        params.reply.header('Content-Length', 0);
        params.reply.header('Access-Control-Allow-Origin', '*');
        params.reply.type(fullPath.endsWith('.webm') ? 'video/webm' : 'video/mp4');
        return params.reply.send();
      }
      let start = 0;
      let end = total - 1;

      if (range) {
        const m = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
        if (!m || (!m[1] && !m[2])) {
          params.reply.header('Content-Range', `bytes */${total}`);
          return params.reply.code(416).send();
        }
        if (!m[1]) {
          const suffix = parseInt(m[2], 10);
          if (!Number.isFinite(suffix) || suffix <= 0) {
            params.reply.header('Content-Range', `bytes */${total}`);
            return params.reply.code(416).send();
          }
          start = Math.max(0, total - suffix);
          end = total - 1;
        } else {
          start = parseInt(m[1], 10);
          end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
        }
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || start > end) {
          params.reply.header('Content-Range', `bytes */${total}`);
          return params.reply.code(416).send();
        }
        params.reply.code(206);
        params.reply.header('Content-Range', `bytes ${start}-${end}/${total}`);
      } else {
        params.reply.code(200);
      }

      params.reply.header('Accept-Ranges', 'bytes');
      params.reply.header('Content-Length', end - start + 1);
      params.reply.header('Access-Control-Allow-Origin', '*');
      params.reply.type(fullPath.endsWith('.webm') ? 'video/webm' : 'video/mp4');

      const fileStream = fs.createReadStream(fullPath, { start, end });
      if (!params.isLanClient) {
        this.meter.incStream();
        const meterRef = this.meter;
        const tap = new Transform({
          transform(chunk, _enc, cb) {
            meterRef.recordWanBytes(chunk.length);
            cb(null, chunk);
          },
        });
        fileStream.on('close', () => meterRef.decStream());
        return params.reply.send(fileStream.pipe(tap));
      }
      return params.reply.send(fileStream);
    }

    // 走 FFmpeg 实时流式输出（无损 Remux 解决 MKV/DTS 无声，或外网省流限码率防撑爆家宽上行）
    const args: string[] = ['-loglevel', 'error'];
    if (params.startSec > 0.5) {
      args.push('-ss', params.startSec.toFixed(2));
    }

    const needTranscodeVideo = !params.isLanClient && params.wanProfile !== 'original';
    const bitrateMap: Record<Exclude<NasWanProfile, 'original'>, { br: string; buf: string; h: number }> = {
      wan_8m: { br: '8000k', buf: '14000k', h: 1080 },
      wan_4m: { br: '4000k', buf: '7500k', h: 1080 },
      wan_2m: { br: '2400k', buf: '4800k', h: 720 },
    };

    if (needTranscodeVideo && this.hasVaapi) {
      args.push('-hwaccel', 'vaapi', '-hwaccel_device', '/dev/dri/renderD128', '-hwaccel_output_format', 'vaapi');
    }

    args.push('-i', fullPath);
    args.push('-map', '0:v:0', '-map', `0:a:${meta.audioStreamOrdinal}?`);

    if (!needTranscodeVideo) {
      // 局域网客户端或原画档：视频轨 100% 零重编码直接复制 (-c:v copy)
      args.push('-c:v', 'copy');
    } else {
      const cfg = bitrateMap[params.wanProfile as Exclude<NasWanProfile, 'original'>] || bitrateMap.wan_4m;
      if (this.hasVaapi) {
        args.push(
          '-vf', `scale_vaapi=w=-2:h='min(${cfg.h},ih)'`,
          '-c:v', 'h264_vaapi',
          '-b:v', cfg.br,
          '-maxrate', cfg.br,
          '-bufsize', cfg.buf
        );
      } else {
        args.push(
          '-vf', `scale=-2:'min(${cfg.h},ih)'`,
          '-c:v', 'libx264',
          '-preset', 'superfast',
          '-tune', 'zerolatency',
          '-pix_fmt', 'yuv420p',
          '-maxrate', cfg.br,
          '-bufsize', cfg.buf
        );
      }
    }

    args.push(
      '-c:a', 'aac',
      '-ac', '2',
      '-b:a', '192k',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      '-f', 'mp4',
      'pipe:1'
    );

    const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'ignore'] });
    params.req.raw.on('close', () => {
      if (!ff.killed) ff.kill('SIGTERM');
    });

    params.reply.header('Access-Control-Allow-Origin', '*');
    params.reply.type('video/mp4');

    if (!params.isLanClient) {
      this.meter.incStream();
      const meterRef = this.meter;
      ff.on('close', () => meterRef.decStream());
      const tap = new Transform({
        transform(chunk, _enc, cb) {
          meterRef.recordWanBytes(chunk.length);
          cb(null, chunk);
        },
      });
      return params.reply.send(ff.stdout.pipe(tap));
    }

    return params.reply.send(ff.stdout);
  }

  /**
   * 实时将外挂 .srt/.ass 或 .mkv 内封字幕转换为浏览器原生 WebVTT 字幕轨
   */
  async streamSubtitle(req: FastifyRequest, reply: FastifyReply, ticket: string) {
    const meta = this.getTicket(ticket);
    if (!meta) return reply.code(404).send('Not found');

    reply.header('Access-Control-Allow-Origin', '*');
    reply.type('text/vtt; charset=utf-8');

    let inputPath: string | null = null;
    if (meta.externalSubRelPath) {
      inputPath = this.resolveSafe(meta.externalSubRelPath);
      if (inputPath.toLowerCase().endsWith('.vtt')) {
        return reply.send(fs.createReadStream(inputPath));
      }
    } else if (meta.embeddedSubCount > 0) {
      inputPath = this.resolveSafe(meta.relPath);
    }

    if (!inputPath) {
      return reply.send('WEBVTT\n\n');
    }

    const ff = spawn('ffmpeg', ['-loglevel', 'error', '-i', inputPath, '-map', '0:s:0', '-f', 'webvtt', 'pipe:1'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const onClose = () => {
      if (!ff.killed) ff.kill('SIGKILL');
    };
    req.raw.on('close', onClose);
    ff.on('exit', () => req.raw.off('close', onClose));
    return reply.send(ff.stdout);
  }
}
