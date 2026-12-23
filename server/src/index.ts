import {minimumClient,requireClient,supportsClient,upgradeReply} from './clientVersion.js';
import Fastify, { type FastifyRequest, type FastifyReply } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { Server as SocketIOServer } from 'socket.io';
import jwt from 'jsonwebtoken';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import { isIP } from 'node:net';
import { TheaterRoomStore } from './roomStore.js';
import {
  createLivekitParticipantToken,
  kickFromLivekitRoom,
  updateLivekitScreenSharePermission,
} from './livekit.js';
import { SoundboardStore } from './soundboard.js';
import { NasLibraryManager, isLanAddress, resolveSocketIp } from './nasLibrary.js';
import { resolveStreamUrl } from './streamResolver.js';
import type {
  ApprovedSession,
  FanAvatar,
  FanAvatarPatch,
  NasWanProfile,
  RoomStateSnapshot,
  ScreenTransformConfig,
  SecondaryAudioStream,
  SoundCategory,
  StreamMode,
  TheaterReactionType,
} from './types.js';

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT || 3001);
const DEPLOY_MODE = process.env.DEPLOY_MODE || 'home_hybrid';
const PUBLIC_MODE = process.env.PUBLIC_MODE === 'true';
const CLOUD_FORCE_E2EE =
  process.env.CLOUD_FORCE_E2EE && process.env.CLOUD_FORCE_E2EE.trim() !== ''
    ? process.env.CLOUD_FORCE_E2EE.trim() === 'true'
    : DEPLOY_MODE === 'cloud';
const HOME_UPLOAD_LIMIT_MBPS = Number(process.env.HOME_UPLOAD_LIMIT_MBPS || 30);
const HOST_PASSWORD = process.env.HOST_PASSWORD || 'change_this_host_secret_2026';
const RECONNECT_GRACE_SEC = Number(process.env.RECONNECT_GRACE_SEC || 60);
const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret_change_me';
const LIVEKIT_PUBLIC_WS_URL = process.env.LIVEKIT_PUBLIC_WS_URL || '';
const DATA_DIR = process.env.DATA_DIR || path.resolve('./data');
const NAS_CONTAINER_DIR = process.env.NAS_CONTAINER_DIR || path.join(DATA_DIR, 'nas_movies');
const STATIC_WEB_DIR = process.env.STATIC_WEB_DIR || '';
const MAX_SOUND_SIZE_MB = Number(process.env.MAX_SOUND_SIZE_MB || 15);
const SOUND_COOLDOWN_MS = Number(process.env.SOUND_COOLDOWN_MS || 3000);

interface TokenClaims {
  sessionId: string;
  userId: string;
  role: 'host' | 'viewer';
}

function maskIp(ip: string): string {
  if (!ip) return 'unknown';
  const clean = ip.split(',')[0].trim().replace(/^::ffff:/, '');
  const parts = clean.split('.');
  if (parts.length === 4) return `${parts[0]}.${parts[1]}.*.*`;
  return clean.slice(0, 10) + '***';
}

function normalizeIpv4Mapped(host: string): string {
  const dotted = /^(?:::|(?:0{1,4}:){5})ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(host);
  if (dotted) return dotted[1];
  const hex = /^(?:::|(?:0{1,4}:){5})ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return host;
}

function isBlockedProxyHost(hostname: string, port: string, allowPrivate: boolean): boolean {
  const rawHost = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
  if (!rawHost) return true;
  const host = normalizeIpv4Mapped(rawHost);

  const ipVer = isIP(host);
  if (ipVer === 4) {
    const parts = host.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    // Link-local / cloud metadata is always blocked, even for LAN callers.
    if (a === 169 && b === 254) return true;
    const isPrivateV4 =
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168);
    if (isPrivateV4 && port === '7880') return true;
    if (!allowPrivate && isPrivateV4) return true;
    return false;
  }

  if (ipVer === 6) {
    // IPv6 link-local (fe80::/10) is always blocked, even for LAN callers.
    if (/^fe[89ab][0-9a-f]?:/.test(host)) return true;
    const isLoopbackOrPrivateV6 =
      host === '::' ||
      host === '::1' ||
      host === '0:0:0:0:0:0:0:0' ||
      host === '0:0:0:0:0:0:0:1' ||
      /^f[cd][0-9a-f]{0,2}:/.test(host);
    if (isLoopbackOrPrivateV6 && port === '7880') return true;
    if (!allowPrivate && isLoopbackOrPrivateV6) return true;
    return false;
  }

  if (host === 'localhost' || host.endsWith('.localhost')) {
    if (port === '7880') return true;
    if (!allowPrivate) return true;
  }
  return false;
}

function validateProxyUrl(raw: string, allowPrivate: boolean): URL {
  const parsed = new URL(raw);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅允许代理 HTTP(S) 地址');
  }
  if (parsed.username || parsed.password) {
    throw new Error('禁止代理含凭据的 URL');
  }
  if (parsed.pathname.startsWith('/api/stream/proxy')) {
    throw new Error('禁止代理递归地址');
  }
  if (isBlockedProxyHost(parsed.hostname, parsed.port, allowPrivate)) {
    throw new Error('禁止代理内网或元数据地址');
  }
  return parsed;
}

function inferLivekitWsUrl(
  reqHostHeader?: string,
  reqOriginHeader?: string,
  forwardedProto?: string
): string {
  const isHttpsProxy =
    forwardedProto === 'https' ||
    (Boolean(reqOriginHeader?.startsWith('https:')) &&
      !reqHostHeader?.endsWith(`:${PORT}`) &&
      !reqHostHeader?.endsWith(':3001') &&
      !reqHostHeader?.endsWith(':5173'));

  const basis = reqHostHeader
    ? `${isHttpsProxy ? 'https://' : 'http://'}${reqHostHeader}`
    : reqOriginHeader;

  if (!basis) {
    return LIVEKIT_PUBLIC_WS_URL || 'ws://localhost:7880';
  }
  try {
    const u = new URL(basis.startsWith('http') ? basis : `http://${basis}`);
    if (
      !isHttpsProxy ||
      u.port === String(PORT) ||
      u.port === '3001' ||
      u.port === '5173'
    ) {
      return `ws://${u.hostname}:7880`;
    }
    return `wss://${u.host}/livekit`;
  } catch {
    return LIVEKIT_PUBLIC_WS_URL || 'ws://localhost:7880';
  }
}

async function main() {
  // 云服务器零知识隐私增强：生产云模式下可关闭详细 URL 请求日志，避免落盘访问轨迹
  const app = Fastify({
    logger: DEPLOY_MODE !== 'cloud',
    trustProxy: (address: string) => isLanAddress(address),
  });
  const roomStore = new TheaterRoomStore({
    reconnectGraceSec: RECONNECT_GRACE_SEC,
    deployMode: DEPLOY_MODE,
    publicMode: PUBLIC_MODE,
    e2eeRequired: CLOUD_FORCE_E2EE,
    homeUploadLimitMbps: HOME_UPLOAD_LIMIT_MBPS,
  });
  const soundStore = new SoundboardStore(DATA_DIR);
  const nasManager = new NasLibraryManager(NAS_CONTAINER_DIR, JWT_SECRET);

  const fallbackNasDir = path.join(DATA_DIR, 'nas_movies');
  await fsp.mkdir(fallbackNasDir, { recursive: true });
  await nasManager.initFallbackSample(fallbackNasDir);
  await soundStore.init();

  if (DEPLOY_MODE !== 'cloud') {
    try {
      const rootBrowse = await nasManager.browse('');
      if (rootBrowse.items.length === 0) {
        const sampleFile = path.join(fallbackNasDir, 'sample_nas_demo.mp4');
        if (nasManager.getRootPath() === path.resolve(fallbackNasDir) && !fs.existsSync(sampleFile)) {
          await execFileAsync('ffmpeg', [
            '-y', '-loglevel', 'error',
            '-f', 'lavfi', '-i', 'testsrc=duration=6:size=1280x720:rate=30',
            '-f', 'lavfi', '-i', 'sine=frequency=523.25:duration=6',
            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
            sampleFile,
          ]);
        }
      }
    } catch {}
  }

  await app.register(cors, {
    origin: true,
    credentials: true,
    exposedHeaders: ['Content-Length', 'Content-Range', 'Accept-Ranges'],
  });
  await app.register(multipart, {
    limits: { files: 1, fileSize: MAX_SOUND_SIZE_MB * 1024 * 1024 },
  });
  await app.register(fastifyStatic, {
    root: path.join(DATA_DIR, 'sounds'),
    prefix: '/uploads/sounds/',
    decorateReply: false,
  });

  if (STATIC_WEB_DIR && fs.existsSync(STATIC_WEB_DIR)) {
    await app.register(fastifyStatic, {
      root: STATIC_WEB_DIR,
      prefix: '/',
      decorateReply: false,
    });
  }

  const snapshotNow = () => roomStore.getSnapshot(nasManager.meter.getStats());

  function extractTokenFromReq(req: FastifyRequest): string {
    const authHeader = req.headers.authorization || '';
    if (authHeader) return authHeader.replace(/^Bearer\s+/i, '');
    const q = req.query as Record<string, string | undefined>;
    return q?.token || '';
  }

  function verifyRequestSession(req: FastifyRequest, reply: FastifyReply): ApprovedSession | null {
    const token = extractTokenFromReq(req);
    if (!token) {
      reply.code(401).send({ error: '需要房主审批入场后方可访问' });
      return null;
    }
    try {
      const claims = jwt.verify(token, JWT_SECRET) as TokenClaims;
      const session = roomStore.validateSession(claims.sessionId);
      if (!session) {
        reply.code(401).send({ error: '入场许可已失效，请重新敲门申请入场' });
        return null;
      }
      return session;
    } catch {
      reply.code(401).send({ error: '无效的认证凭证' });
      return null;
    }
  }

  app.get('/api/health', async (req) => ({
    status: 'ok',
    service: 'SyncStage-3D',
    version: minimumClient,
    minSupportedVersion: minimumClient,
    deployMode: DEPLOY_MODE,
    e2eeRequired: CLOUD_FORCE_E2EE,
    clientIsLan: isLanAddress(req.ip),
    approvalRequired: true,
    hostOnline: roomStore.hasOnlineHost(),
    time: Date.now(),
  }));

  app.post<{
    Body: { nickname?: string; hostPassword?: string; avatar?: Partial<FanAvatar> };
  }>('/api/auth/host', async (req, reply) => {
    if(!supportsClient(req.headers['x-syncstage-version']))return reply.code(426).send(upgradeReply);
    const nickname = (req.body?.nickname || '').trim().slice(0, 24);
    const pwd = req.body?.hostPassword || '';
    if (!nickname) return reply.code(400).send({ error: '请输入房主昵称' });
    if (pwd !== HOST_PASSWORD) {
      return reply.code(401).send({ error: '房主管理口令错误' });
    }

    const clientLan = isLanAddress(req.ip);
    const session = roomStore.createApprovedSession({
      nickname,
      role: 'host',
      canScreenShare: true,
      isLan: clientLan,
      avatar: req.body?.avatar,
    });

    const token = jwt.sign(
      { sessionId: session.sessionId, userId: session.userId, role: session.role } satisfies TokenClaims,
      JWT_SECRET,
      { expiresIn: '12h' }
    );
    const livekitToken = await createLivekitParticipantToken({
      identity: session.userId,
      name: session.nickname,
      canScreenShare: true,
    });

    return {
      token,
      user: {
        userId: session.userId,
        nickname: session.nickname,
        role: session.role,
        canScreenShare: session.canScreenShare,
        isLan: session.isLan,
        avatar: session.avatar,
      },
      livekitUrl: inferLivekitWsUrl(
        req.headers.host,
        req.headers.origin,
        req.headers['x-forwarded-proto'] as string | undefined
      ),
      livekitToken,
    };
  });

  // ==================== 家庭 Linux NAS 媒体库接口 ====================
  app.get<{ Querystring: { subpath?: string } }>('/api/nas/browse', async (req, reply) => {
    const session = verifyRequestSession(req, reply);
    if (!session) return;
    if (session.role !== 'host') {
      return reply.code(403).send({ error: '仅房主可浏览 NAS 媒体目录' });
    }
    try {
      return await nasManager.browse(req.query.subpath || '');
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : '读取目录失败' });
    }
  });

  app.get<{ Querystring: { relPath?: string } }>('/api/nas/probe', async (req, reply) => {
    const session = verifyRequestSession(req, reply);
    if (!session) return;
    if (session.role !== 'host') {
      return reply.code(403).send({ error: '仅房主可探测 NAS 影片' });
    }
    try {
      return await nasManager.probeMedia(req.query.relPath || '');
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : '探测媒体失败' });
    }
  });

  app.post<{
    Body: { relPath?: string; wanProfile?: NasWanProfile; audioTrackIndex?: number };
  }>('/api/nas/select', async (req, reply) => {
    const session = verifyRequestSession(req, reply);
    if (!session) return;
    if (session.role !== 'host') {
      return reply.code(403).send({ error: '仅房主可切换放映影片' });
    }
    try {
      const info = await nasManager.probeMedia(req.body?.relPath || '');
      const audioIdx = Number(req.body?.audioTrackIndex || 0);
      const wanProfile: NasWanProfile = req.body?.wanProfile || 'wan_4m';
      const ticket = nasManager.issueActiveMovieTicket(info, audioIdx);

      roomStore.setNasMovie({
        ticket,
        filename: info.filename,
        durationSec: info.durationSec,
        wanProfile,
        needsRemux: info.needsAudioRemux,
        hasSubtitle: Boolean(info.externalSubRelPath || info.embeddedSubCount > 0),
        audioTrackIndex: audioIdx,
      });

      const snap = snapshotNow();
      io.emit('room:state', snap);
      return { ok: true, movie: snap.nasMovie };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : '选片失败' });
    }
  });

  app.get<{
    Params: { ticket: string };
    Querystring: { token?: string; start?: string };
  }>('/api/nas/stream/:ticket', async (req, reply) => {
    const session = verifyRequestSession(req, reply);
    if (!session) return;

    const snap = snapshotNow();
    const wanProfile: NasWanProfile = snap.nasMovie?.wanProfile || 'wan_4m';
    const startSec = Math.max(0, Number(req.query.start || 0));
    const clientLan = isLanAddress(req.ip);

    return await nasManager.streamMovie({
      req,
      reply,
      ticket: req.params.ticket,
      wanProfile,
      startSec,
      isLanClient: clientLan,
    });
  });

  app.get<{
    Params: { ticket: string };
    Querystring: { token?: string };
  }>('/api/nas/subtitle/:ticket', async (req, reply) => {
    const session = verifyRequestSession(req, reply);
    if (!session) return;
    return await nasManager.streamSubtitle(req, reply, req.params.ticket);
  });

  // ==================== Fy1Sync 风格多平台直播/点播选流解析与本地防盗链代理 ====================
  app.post<{
    Body: { url?: string; cookie?: string };
  }>('/api/stream/resolve', async (req, reply) => {
    const session = verifyRequestSession(req, reply);
    if (!session) return;
    if (session.role !== 'host') {
      return reply.code(403).send({ error: '仅房主可解析外部直播间/点播源' });
    }
    if (CLOUD_FORCE_E2EE) {
      return reply
        .code(400)
        .send({ error: '云服务器零知识模式下禁止向云端提交明文直播间地址，请使用桌面端本地解析' });
    }
    try {
      const result = await resolveStreamUrl(req.body?.url || '', req.body?.cookie);
      return result;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : '解析流地址失败' });
    }
  });

  app.get<{
    Querystring: { url?: string; referer?: string; token?: string };
  }>('/api/stream/proxy', async (req, reply) => {
    const session = verifyRequestSession(req, reply);
    if (!session) return;
    if (CLOUD_FORCE_E2EE) {
      return reply.code(403).send({ error: '云服务器零知识模式下已禁用服务端流代理' });
    }

    const targetUrl = (req.query.url || '').trim();
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      return reply.code(400).send({ error: '缺少有效代理目标地址' });
    }
    const allowPrivate = isLanAddress(req.ip);
    let currentUrl: URL;
    try {
      currentUrl = validateProxyUrl(targetUrl, allowPrivate);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : '无效的代理目标 URL' });
    }

    const referer = (req.query.referer || '').trim();
    const token = extractTokenFromReq(req);
    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    };
    if (referer) {
      headers['Referer'] = referer;
      try {
        headers['Origin'] = new URL(referer).origin;
      } catch {}
    }
    if (req.headers.range) {
      headers['Range'] = String(req.headers.range);
    }

    const abortController = new AbortController();
    const connectTimer = setTimeout(() => abortController.abort(), 15_000);
    let streamReadable: import('node:stream').Readable | null = null;
    const onClientClose = () => {
      if (!reply.raw.writableEnded) {
        abortController.abort();
        streamReadable?.destroy();
      }
    };
    req.raw.on('close', onClientClose);

    try {
      let upstream: Response | null = null;
      for (let hops = 0; hops <= 10; hops++) {
        const res = await fetch(currentUrl.toString(), {
          headers,
          redirect: 'manual',
          signal: abortController.signal,
        });
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get('location');
          if (!location) {
            upstream = res;
            break;
          }
          res.body?.cancel().catch(() => {});
          if (hops === 10) {
            clearTimeout(connectTimer);
            req.raw.off('close', onClientClose);
            return reply.code(502).send({ error: '上游重定向次数过多' });
          }
          try {
            currentUrl = validateProxyUrl(new URL(location, currentUrl).toString(), allowPrivate);
          } catch (err) {
            clearTimeout(connectTimer);
            req.raw.off('close', onClientClose);
            return reply.code(400).send({ error: err instanceof Error ? err.message : '重定向目标受限' });
          }
          continue;
        }
        upstream = res;
        break;
      }
      clearTimeout(connectTimer);
      if (!upstream) {
        req.raw.off('close', onClientClose);
        return reply.code(502).send({ error: '上游重定向次数过多' });
      }
      const finalUrl = currentUrl.toString();
      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      const isM3u8 =
        currentUrl.pathname.toLowerCase().endsWith('.m3u8') ||
        contentType.toLowerCase().includes('mpegurl');

      reply.header('Access-Control-Allow-Origin', '*');
      reply.header('Cache-Control', 'no-cache');

      if (isM3u8 && upstream.ok) {
        const clHeader = Number(upstream.headers.get('content-length') || 0);
        if (clHeader > 4 * 1024 * 1024) {
          upstream.body?.cancel().catch(() => {});
          req.raw.off('close', onClientClose);
          return reply.code(502).send({ error: '播放列表体积超出 4MB 上限' });
        }
        const reader = upstream.body?.getReader();
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        if (reader) {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              totalBytes += value.byteLength;
              if (totalBytes > 4 * 1024 * 1024) {
                reader.cancel().catch(() => {});
                req.raw.off('close', onClientClose);
                return reply.code(502).send({ error: '播放列表体积超出 4MB 上限' });
              }
              chunks.push(value);
            }
          }
        }
        const text = Buffer.concat(chunks).toString('utf8');
        const base = finalUrl;
        const makeProxyUrl = (rel: string) => {
          const abs = new URL(rel, base).toString();
          const qs = new URLSearchParams({ url: abs, token });
          if (referer) qs.set('referer', referer);
          return `/api/stream/proxy?${qs.toString()}`;
        };
        const rewritten = text
          .split(/\r?\n/)
          .map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return line;
            if (trimmed.startsWith('#')) {
              return line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${makeProxyUrl(uri)}"`);
            }
            return makeProxyUrl(trimmed);
          })
          .join('\n');
        req.raw.off('close', onClientClose);
        reply.type('application/vnd.apple.mpegurl; charset=utf-8');
        return reply.send(rewritten);
      }

      reply.code(upstream.status);
      reply.type(contentType);
      const cl = upstream.headers.get('content-length');
      const cr = upstream.headers.get('content-range');
      if (cl) reply.header('Content-Length', cl);
      if (cr) reply.header('Content-Range', cr);

      if (!upstream.body) {
        req.raw.off('close', onClientClose);
        return reply.send();
      }
      const { Readable } = await import('node:stream');
      streamReadable = Readable.fromWeb(upstream.body as never);
      streamReadable.on('error', () => {
        abortController.abort();
      });
      return reply.send(streamReadable);
    } catch (err) {
      clearTimeout(connectTimer);
      req.raw.off('close', onClientClose);
      if (abortController.signal.aborted || reply.raw.writableEnded) {
        return;
      }
      return reply.code(502).send({ error: err instanceof Error ? err.message : '上游流代理失败' });
    }
  });

  // ==================== 幽默道具音效接口（支持 E2EE .enc 云盘零明文上传） ====================
  app.get('/api/sounds', async (req, reply) => {
    const session = verifyRequestSession(req, reply);
    if (!session) return;
    return { sounds: await soundStore.list() };
  });

  app.post('/api/sounds/upload', async (req, reply) => {
    const session = verifyRequestSession(req, reply);
    if (!session) return;

    const allowedCategories: SoundCategory[] = ['meme', 'cheer', 'boo', 'custom', 'bgm'];
    const fields: Record<string, string> = {};
    let fileBuf: Buffer | null = null;
    let originalFilename = 'audio';
    try {
      for await (const part of req.parts({
        limits: { files: 1, fileSize: MAX_SOUND_SIZE_MB * 1024 * 1024 },
      })) {
        if (part.type === 'file') {
          originalFilename = part.filename || 'audio';
          fileBuf = await part.toBuffer();
        } else {
          fields[part.fieldname] = String(part.value ?? '');
        }
      }
    } catch {
      return reply.code(400).send({ error: '音频表单解析失败或超出大小限制' });
    }

    if (!fileBuf) return reply.code(400).send({ error: '未检测到音频文件' });

    const rawCategory = (fields.category || 'custom').trim();
    if (!allowedCategories.includes(rawCategory as SoundCategory)) {
      return reply.code(400).send({ error: '无效的音频分类' });
    }
    const category = rawCategory as SoundCategory;

    const isEncrypted = fields.encrypted === 'true';

    if (CLOUD_FORCE_E2EE && !isEncrypted) {
      return reply
        .code(400)
        .send({ error: '云服务器零知识模式已开启，禁止上传未在客户端端到端加密的明文音频' });
    }

    const tmpPath = path.join(DATA_DIR, `tmp_${crypto.randomBytes(6).toString('hex')}`);
    await fsp.writeFile(tmpPath, fileBuf);

    const name = fields.name || originalFilename.replace(/\.[^.]+$/, '');
    const emoji = fields.emoji || '🔊';

    try {
      const item = await soundStore.addUploadedAudio({
        tempFilePath: tmpPath,
        name,
        category,
        emoji,
        uploadedBy: session.nickname,
        uploadedByUserId: session.userId,
        encrypted: isEncrypted,
        encryptedMeta: fields.encryptedMeta || '',
        mimeType: fields.mimeType || 'audio/webm',
      });
      io.emit('sound:catalog_updated', { sounds: await soundStore.list() });
      return { sound: item };
    } catch (err) {
      await fsp.unlink(tmpPath).catch(() => {});
      return reply.code(500).send({ error: '音频存储或转码失败' });
    }
  });

  app.delete<{ Params: { id: string } }>('/api/sounds/:id', async (req, reply) => {
    const session = verifyRequestSession(req, reply);
    if (!session) return;
    const target = await soundStore.getById(req.params.id);
    if (!target) {
      return reply.code(404).send({ error: '未找到该自定义音频' });
    }
    if (target.builtin) {
      return reply.code(400).send({ error: '内置默认音效不可删除' });
    }
    const isUploader = Boolean(
      target.uploadedByUserId && target.uploadedByUserId === session.userId
    );
    if (session.role !== 'host' && !isUploader) {
      return reply.code(403).send({ error: '仅房主或上传者本人可删除该自定义音频' });
    }
    const ok = await soundStore.remove(target.id);
    if (!ok) {
      return reply.code(404).send({ error: '删除音频失败或已被移除' });
    }
    if (snapshotNow().bgmTrack?.soundId === target.id) {
      roomStore.setBgm(null);
      io.emit('room:state', snapshotNow());
    }
    io.emit('sound:catalog_updated', { sounds: await soundStore.list() });
    return { ok: true, deletedId: target.id };
  });

  // ==================== Socket.IO 双命名空间 + 零知识盲转发 ====================
  const io = new SocketIOServer(app.server, {
    cors: { origin: '*' },
    maxHttpBufferSize: 512 * 1024, // 支持纯内存转发 5 秒 E2EE 加密语音气泡（零磁盘落盘）
  });

  setInterval(() => {
    if (io.sockets.sockets.size === 0) return;
    const stats = nasManager.meter.getStats();
    io.emit('network:egress_stats', {
      wanEgressMbps: stats.wanEgressMbps,
      activeWanStreams: stats.activeWanStreams,
      homeUploadLimitMbps: HOME_UPLOAD_LIMIT_MBPS,
    });
    if (roomStore.consumeDriftDirty()) {
      io.emit('room:members', snapshotNow().members);
    }
  }, 3000);

  const lobbyNs = io.of('/lobby');
  lobbyNs.use(requireClient);
  io.use(requireClient);

  function broadcastKnockListToHosts() {
    const list = roomStore.listKnocks();
    for (const [, sock] of io.sockets.sockets) {
      const s = sock.data.session as ApprovedSession | undefined;
      if (s?.role === 'host') {
        sock.emit('host:knock_list', { knocks: list });
      }
    }
  }

  lobbyNs.on('connection', (lobbySocket) => {
    lobbySocket.emit('lobby:status', {
      hostOnline: roomStore.hasOnlineHost(),
    });

    lobbySocket.on(
      'lobby:knock',
      (payload: { nickname?: string; note?: string; avatar?: Partial<FanAvatar> }) => {
        const nickname = (payload?.nickname || '').trim().slice(0, 24);
        if (!nickname) {
          lobbySocket.emit('lobby:error', { message: '请输入昵称后再敲门' });
          return;
        }
        const rawIp = resolveSocketIp(
          lobbySocket.handshake.address,
          lobbySocket.handshake.headers['x-forwarded-for']
        );
        const item = roomStore.enqueueKnock({
          lobbySocketId: lobbySocket.id,
          nickname,
          note: (payload?.note || '').trim().slice(0, 60),
          avatar: payload?.avatar,
          ipMasked: maskIp(rawIp),
          isLan: isLanAddress(rawIp),
        });
        lobbySocket.emit('lobby:waiting', {
          knockId: item.knockId,
          hostOnline: roomStore.hasOnlineHost(),
        });
        broadcastKnockListToHosts();
      }
    );

    lobbySocket.on('disconnect', () => {
      if (roomStore.removeKnockBySocket(lobbySocket.id)) {
        broadcastKnockListToHosts();
      }
    });
  });

  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('UNAUTHORIZED_NO_TOKEN'));
    try {
      const claims = jwt.verify(token, JWT_SECRET) as TokenClaims;
      const session = roomStore.validateSession(claims.sessionId);
      if (!session) {
        return next(new Error('SESSION_EXPIRED_REKNOCK_REQUIRED'));
      }
      socket.data.session = session;
      next();
    } catch {
      next(new Error('INVALID_TOKEN'));
    }
  });

  let hostTimeout: ReturnType<typeof setTimeout> | undefined;
  function finishIfUnhosted() {
    const ended = roomStore.finishIfUnhosted();
    if (!ended) return;
    const notice = {reason:'房主已结束放映'};
    for (const knock of ended.knocks) {
      lobbyNs.sockets.get(knock.lobbySocketId)?.emit('lobby:rejected', notice);
    }
    for (const session of ended.sessions) {
      const guest = session.activeSocketId && io.sockets.sockets.get(session.activeSocketId);
      if (guest) {
        guest.emit('room:closed', notice);
        guest.disconnect(true);
      }
      void kickFromLivekitRoom(session.userId).catch(() => {});
    }
  }

  const lastSoundAt = new Map<string, number>();
  const lastReactAt = new Map<string, number>();
  const lastSyncAllAt = new Map<string, number>();

  io.on('connection', (socket) => {
    const session = socket.data.session as ApprovedSession;
    const clientLan = isLanAddress(
      resolveSocketIp(socket.handshake.address, socket.handshake.headers['x-forwarded-for'])
    );
    roomStore.bindSocket(session.sessionId, socket.id, clientLan);

    socket.emit('room:state', snapshotNow());
    io.emit('room:members', snapshotNow().members);

    if (session.role === 'host') {
      socket.emit('host:knock_list', { knocks: roomStore.listKnocks() });
      clearTimeout(hostTimeout);
      lobbyNs.emit('lobby:status', { hostOnline: true });
    }

    socket.on(
      'host:decide_knock',
      async (payload: { knockId: string; approved: boolean; canScreenShare?: boolean }) => {
        if (session.role !== 'host') return;
        const knock = roomStore.popKnock(payload?.knockId);
        broadcastKnockListToHosts();
        if (!knock) return;

        const guestLobbySock = lobbyNs.sockets.get(knock.lobbySocketId);
        if (!guestLobbySock) return;

        if (!payload.approved) {
          guestLobbySock.emit('lobby:rejected', {
            reason: '房主未批准本次入场申请',
          });
          return;
        }

        const guestSession = roomStore.createApprovedSession({
          nickname: knock.nickname,
          role: 'viewer',
          canScreenShare: Boolean(payload.canScreenShare),
          isLan: knock.isLan,
          avatar: knock.avatar,
        });

        const roomToken = jwt.sign(
          {
            sessionId: guestSession.sessionId,
            userId: guestSession.userId,
            role: guestSession.role,
          } satisfies TokenClaims,
          JWT_SECRET,
          { expiresIn: '6h' }
        );

        const hostHdr = guestLobbySock.handshake.headers.host as string | undefined;
        const originHdr = guestLobbySock.handshake.headers.origin as string | undefined;
        let livekitToken: string;
        try {
          livekitToken = await createLivekitParticipantToken({
            identity: guestSession.userId,
            name: guestSession.nickname,
            canScreenShare: guestSession.canScreenShare,
          });
        } catch {
          roomStore.revokeSession(guestSession.sessionId);
          guestLobbySock.emit('lobby:error', { message: '媒体授权失败，请重试' });
          return;
        }

        if (!roomStore.validateSession(guestSession.sessionId)) {
          guestLobbySock.emit('lobby:rejected', {reason:'房主已结束放映'});
          return;
        }
        guestLobbySock.emit('lobby:approved', {
          token: roomToken,
          user: {
            userId: guestSession.userId,
            nickname: guestSession.nickname,
            role: guestSession.role,
            canScreenShare: guestSession.canScreenShare,
            isLan: guestSession.isLan,
            avatar: guestSession.avatar,
          },
          livekitUrl: inferLivekitWsUrl(
            hostHdr,
            originHdr,
            guestLobbySock.handshake.headers['x-forwarded-proto'] as string | undefined
          ),
          livekitToken,
        });
      }
    );

    socket.on(
      'host:set_screenshare_perm',
      async (payload: { userId: string; canScreenShare: boolean }) => {
        if (session.role !== 'host') return;
        const target = roomStore.setMemberScreenSharePerm(
          payload?.userId,
          Boolean(payload?.canScreenShare)
        );
        if (!target) return;
        await updateLivekitScreenSharePermission(target.userId, target.canScreenShare);

        if (target.activeSocketId) {
          const targetSock = io.sockets.sockets.get(target.activeSocketId);
          if (targetSock) {
            const refreshedLkToken = await createLivekitParticipantToken({
              identity: target.userId,
              name: target.nickname,
              canScreenShare: target.canScreenShare,
            });
            targetSock.emit('auth:livekit_token_refreshed', {
              canScreenShare: target.canScreenShare,
              livekitToken: refreshedLkToken,
            });
          }
        }
        io.emit('room:state', snapshotNow());
      }
    );

    socket.on('host:kick_member', async (payload: { userId: string }) => {
      if (session.role !== 'host' || payload?.userId === session.userId) return;
      const kicked = roomStore.revokeSessionByUserId(payload?.userId);
      if (!kicked) return;
      await kickFromLivekitRoom(kicked.userId);
      if (kicked.activeSocketId) {
        const targetSock = io.sockets.sockets.get(kicked.activeSocketId);
        targetSock?.emit('room:kicked', { reason: '你已被房主移出放映厅' });
        targetSock?.disconnect(true);
      }
      io.emit('room:state', snapshotNow());
    });

    socket.on('room:leave_explicit', () => {
      if (roomStore.validateSession(session.sessionId)?.activeSocketId !== socket.id) return;
      roomStore.revokeSession(session.sessionId);
      if (session.role === 'host') finishIfUnhosted();
      socket.disconnect(true);
      io.emit('room:state', snapshotNow());
    });

    socket.on('sync:ping', (payload: { clientTime: number }) => {
      socket.emit('sync:pong', {
        clientTime: payload?.clientTime ?? Date.now(),
        serverTime: Date.now(),
      });
    });

    socket.on('player:report', (payload: { driftMs: number }) => {
      roomStore.reportDrift(session.userId, Number(payload?.driftMs || 0));
    });

    // 房主选流：若开启 E2EE，payload 仅含 encryptedMediaEnvelope，服务端完全看不到流 URL 与节目名
    socket.on(
      'room:set_stream',
      (payload: {
        streamUrl?: string;
        primaryAudioUrl?: string;
        streamTitle?: string;
        mode: StreamMode;
        referer?: string;
        targetLiveLatencySec?: number;
        encryptedMediaEnvelope?: string | null;
        identities?: RoomStateSnapshot['identities'];
      }) => {
        if (session.role !== 'host') return;
        if (CLOUD_FORCE_E2EE && !payload?.encryptedMediaEnvelope) {
          return; // 云端强制 E2EE 时拒绝明文流地址
        }
        roomStore.setDirectStream(payload);
        io.emit('room:state', snapshotNow());
      }
    );

    socket.on('nas:set_wan_profile', (payload: { wanProfile: NasWanProfile }) => {
      if (session.role !== 'host') return;
      roomStore.setNasWanProfile(payload?.wanProfile || 'wan_4m');
      io.emit('room:state', snapshotNow());
    });

    socket.on('room:set_secondary_stream', (payload: SecondaryAudioStream | null) => {
      if (session.role !== 'host') return;
      if (CLOUD_FORCE_E2EE && payload) return;
      roomStore.setSecondaryStream(payload);
      io.emit('room:state', snapshotNow());
    });

    socket.on('sync:set_secondary_offset', (payload: { offsetSec: number }) => {
      if (session.role !== 'host') return;
      roomStore.adjustSecondaryOffset(Number(payload?.offsetSec || 0));
      io.emit('room:state', snapshotNow());
    });

    socket.on(
      'player:control',
      (payload: {
        isPlaying?: boolean;
        mediaTime?: number;
        playbackRate?: number;
        targetLiveLatencySec?: number;
        curtainOpen?: boolean;
      }) => {
        if (session.role !== 'host') return;
        roomStore.applyPlaybackControl(payload);
        io.emit('room:state', snapshotNow());
      }
    );

    // 全员刷新同步至最新直播实时画面（退出所有人的本地回播状态并跳至直播最新前沿）
    socket.on('player:sync_all_live', () => {
      const snap = snapshotNow();
      if (snap.sourceMode === 'webrtc_screenshare') return;
      if (snap.sourceMode === 'direct_stream' && !snap.streamUrl && !snap.encryptedMediaEnvelope) return;
      const now = Date.now();
      const prev = lastSyncAllAt.get(session.userId) || 0;
      if (session.role !== 'host' && now - prev < 3000) return;
      lastSyncAllAt.set(session.userId, now);
      io.emit('player:force_live_edge', {
        triggeredBy: session.nickname,
        role: session.role,
        serverTime: now,
      });
    });

    socket.on('screenshare:announce', (payload: { active: boolean }) => {
      if (!session.canScreenShare && session.role !== 'host') return;
      roomStore.setScreenShareState({
        active: Boolean(payload?.active),
        sharerIdentity: session.userId,
        sharerName: session.nickname,
      });
      io.emit('room:state', snapshotNow());
    });

    socket.on('room:set_screen_transform', (payload: Partial<ScreenTransformConfig>) => {
      const snap = snapshotNow();
      const canEdit =
        session.role === 'host' || snap.screenSharerIdentity === session.userId;
      if (!canEdit || !payload) return;
      roomStore.setScreenTransform(payload);
      io.emit('room:state', snapshotNow());
    });

    socket.on('theater:pick_seat', (payload: { seatId: number }) => {
      if (roomStore.pickSeat(session.userId, Number(payload?.seatId))) {
        io.emit('room:members', snapshotNow().members);
      }
    });

    socket.on('theater:update_avatar', (patch: FanAvatarPatch) => {
      if (roomStore.updateAvatar(session.userId, patch)) {
        io.emit('room:members', snapshotNow().members);
      }
    });

    socket.on('theater:look', (payload: { yaw: number; pitch: number }) => {
      if (session.activeSocketId !== socket.id) return;
      const look = roomStore.updateLook(session.userId, payload?.yaw, payload?.pitch);
      if (look) socket.broadcast.emit('theater:look', { userId: session.userId, ...look });
    });

    socket.on('theater:react', (payload: { type: TheaterReactionType }) => {
      const allowed: TheaterReactionType[] = [
        'cheer',
        'oooh',
        'clap',
        'nooo',
        'fireworks',
        'throw_tomato',
        'throw_egg',
        'throw_rose',
        'throw_popcorn',
        'throw_slipper',
        'throw_confetti',
        'throw_house',
      ];
      if (!allowed.includes(payload?.type)) return;
      const snap = snapshotNow();
      if (snap.propsMuted && session.role !== 'host') return;
      const now = Date.now();
      const isThrow = payload.type.startsWith('throw_');
      const cooldown = session.role === 'host' ? 250 : isThrow ? 550 : 850;
      const prev = lastReactAt.get(session.userId) || 0;
      if (now - prev < cooldown) return;
      lastReactAt.set(session.userId, now);
      const member = snap.members.find((m) => m.userId === session.userId);
      io.emit('theater:reaction', {
        id: crypto.randomBytes(4).toString('hex'),
        userId: user.userIdFrom(session),
        nickname: session.nickname,
        seatId: member?.seatId ?? null,
        type: payload.type,
        timestamp: now,
      });
    });

    // 聊天与弹幕：支持 encryptedChatEnvelope 端到端加密盲转发，服务端内存零聊天明文
    socket.on(
      'chat:send',
      (payload: {
        text?: string;
        danmaku?: boolean;
        color?: string;
        encryptedChatEnvelope?: string;
      }) => {
        if (CLOUD_FORCE_E2EE && !payload?.encryptedChatEnvelope) return;
        const hasCipher = Boolean(payload?.encryptedChatEnvelope);
        const plainText = hasCipher ? '' : (payload?.text || '').trim().slice(0, 220);
        if (!hasCipher && !plainText) return;

        io.emit('chat:message', {
          id: crypto.randomBytes(6).toString('hex'),
          userId: session.userId,
          nickname: session.nickname,
          role: session.role,
          text: plainText,
          encryptedChatEnvelope: payload?.encryptedChatEnvelope || undefined,
          danmaku: payload?.danmaku !== false,
          color: hasCipher ? '#ffffff' : payload?.color || '#ffffff',
          timestamp: Date.now(),
        });
      }
    );

    // 5 秒即录即播座位语音气泡：纯内存端到端密文直转（0 磁盘落盘，阅后即焚）
    socket.on(
      'theater:voice_clip_relay',
      (payload: { encryptedAudioB64?: string; plainAudioB64?: string; mimeType?: string }) => {
        const enc = typeof payload?.encryptedAudioB64 === 'string' ? payload.encryptedAudioB64 : '';
        const plain = typeof payload?.plainAudioB64 === 'string' ? payload.plainAudioB64 : '';
        if (CLOUD_FORCE_E2EE && !enc) return;
        if ((!enc && !plain) || enc.length > 380_000 || plain.length > 380_000) return;

        const snap = snapshotNow();
        const member = snap.members.find((m) => m.userId === session.userId);
        io.emit('theater:voice_clip', {
          id: `clip_${crypto.randomBytes(5).toString('hex')}`,
          userId: session.userId,
          nickname: session.nickname,
          badgeText: member?.avatar.badgeText || session.nickname,
          seatId: member?.seatId ?? null,
          encryptedAudioB64: enc || undefined,
          plainAudioB64: CLOUD_FORCE_E2EE ? undefined : (plain || undefined),
          mimeType: payload?.mimeType || 'audio/webm',
          timestamp: Date.now(),
        });
      }
    );

    socket.on('sound:trigger', async (payload: { soundId: string }) => {
      const snap = snapshotNow();
      if (snap.propsMuted && session.role !== 'host') return;

      const now = Date.now();
      const prev = lastSoundAt.get(session.userId) || 0;
      if (session.role !== 'host' && now - prev < SOUND_COOLDOWN_MS) return;
      lastSoundAt.set(session.userId, now);

      const sounds = await soundStore.list();
      const target = sounds.find((s) => s.id === payload?.soundId);
      if (!target) return;

      const member = snap.members.find((m) => m.userId === session.userId);
      io.emit('sound:play', {
        soundId: target.id,
        name: target.name,
        url: target.url,
        emoji: target.emoji,
        encrypted: Boolean(target.encrypted),
        encryptedMeta: target.encryptedMeta,
        mimeType: target.mimeType,
        triggeredBy: session.nickname,
        seatId: member?.seatId ?? null,
        serverStartTime: Date.now() + 180,
      });
    });

    socket.on('bgm:set', async (payload: { soundId: string | null; isPlaying?: boolean }) => {
      if (session.role !== 'host') return;
      if (!payload?.soundId) {
        roomStore.setBgm(null);
        io.emit('room:state', snapshotNow());
        return;
      }
      const sounds = await soundStore.list();
      const target = sounds.find((s) => s.id === payload.soundId);
      if (!target) return;
      roomStore.setBgm({
        soundId: target.id,
        name: target.name,
        url: target.url,
        encrypted: Boolean(target.encrypted),
        encryptedMeta: target.encryptedMeta,
        mimeType: target.mimeType,
        isPlaying: payload.isPlaying !== false,
        startedAt: Date.now(),
      });
      io.emit('room:state', snapshotNow());
    });

    socket.on('theater:set_lights', (payload: { on: boolean }) => {
      if (session.activeSocketId === socket.id && typeof payload?.on === 'boolean' && roomStore.setHouseLights(payload.on)) {
        io.emit('room:state', snapshotNow());
      }
    });

    socket.on('room:mute_props', (payload: { muted: boolean }) => {
      if (session.role !== 'host') return;
      roomStore.setPropsMuted(Boolean(payload?.muted));
      io.emit('room:state', snapshotNow());
    });

    socket.on('disconnect', () => {
      const hostLost = session.role === 'host' &&
        roomStore.validateSession(session.sessionId)?.activeSocketId === socket.id;
      roomStore.unbindSocket(session.sessionId, socket.id);
      if (hostLost && !roomStore.hasOnlineHost()) {
        clearTimeout(hostTimeout);
        hostTimeout = setTimeout(finishIfUnhosted, RECONNECT_GRACE_SEC * 1000);
        hostTimeout.unref();
      }
      io.emit('room:state', snapshotNow());
      lobbyNs.emit('lobby:status', { hostOnline: roomStore.hasOnlineHost() });
    });
  });

  const user = {
    userIdFrom: (s: ApprovedSession) => s.userId,
  };

  await app.listen({ port: PORT, host: '0.0.0.0' });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
