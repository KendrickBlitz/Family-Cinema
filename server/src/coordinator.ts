import { performance } from 'node:perf_hooks';
import { randomBytes, randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import serveStatic from '@fastify/static';
import { Server } from 'socket.io';
import { TheaterRoomStore, TOTAL_THEATER_SEATS } from './roomStore.js';
import type { ApprovedSession, FanAvatar } from './types.js';

import { labMedia } from './labMedia.js';
type Media = ReturnType<typeof labMedia>;
// Each generation has a unique media namespace even if the six-digit code is reused.
type Room = {
  mediaId: string;
  code: string;
  keyCheck: string;
  state: TheaterRoomStore;
  host: ApprovedSession;
  sessions: Map<string, ApprovedSession>;
  offlineSince: number;
};
const str = (v: unknown, n: number) => typeof v === 'string' ? v.trim().slice(0, n) : '';
const cipher = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length <= max && /^e2ee:v1:[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]{22,}={0,2}$/.test(v);
const reactions = new Set(['cheer','oooh','clap','nooo','fireworks','throw_tomato','throw_egg',
  'throw_rose','throw_popcorn','throw_slipper','throw_confetti','throw_house']);

function avatar(value?: Partial<FanAvatar>) {
  const result: Partial<FanAvatar> = {};
  for (const key of ['jacketColor','glowstickColor'] as const) {
    if (/^#[a-f0-9]{6}$/i.test(str(value?.[key], 8))) result[key] = value![key];
  }
  if (value?.teamId === null || typeof value?.teamId === 'string') result.teamId = str(value.teamId, 40) || null;
  if (value?.badgeText) result.badgeText = str(value.badgeText, 8);
  if (typeof value?.hairStyle === 'number') result.hairStyle = Math.trunc(value.hairStyle) & 3;
  if (value?.accessory && ['none','cap','glasses','headband'].includes(value.accessory)) result.accessory = value.accessory;
  return result;
}

async function admit(room: Room, session: ApprovedSession, media?: Media) {
  const token = randomBytes(32).toString('base64url');
  session.disconnectedAt = Date.now(); // an unclaimed approval must also expire
  room.sessions.set(token, session);
  const { userId, nickname, role, avatar } = session;
  return { roomCode: room.code, token, user: { userId, nickname, role, avatar, canScreenShare: !!media && session.canScreenShare, isLan: false },
    livekitToken: media ? await media.token(room.mediaId,session) : '', livekitUrl: media?.url || '' };
}

export async function createCoordinator({ graceMs = 60000, webRoot = '', limit = 64, access = '', deviceDb = '', capacity = TOTAL_THEATER_SEATS, media = undefined as Media | undefined } = {}) {
  if (deviceDb && !access) throw Error('Device authorization requires a protected coordinator');
  const devices = deviceDb ? new (await import('./deviceAccess.js')).DeviceAccess(deviceDb) : null;
  const rooms = new Map<string,Room>();
  let previousLoad = performance.eventLoopUtilization();
  let busy = 0;
  const loadTimer = setInterval(() => {
    const current = performance.eventLoopUtilization();
    busy = Math.round(100 * performance.eventLoopUtilization(current, previousLoad).utilization);
    previousLoad = current;
  }, 5000).unref();
  const app = Fastify({ bodyLimit: 4096 });
  const allowed = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/;
  await app.register(cors, { origin: allowed });
  if (webRoot) await app.register(serveStatic, { root: webRoot });
  await app.register(serveStatic, {
    root: fileURLToPath(new URL('../assets/builtin-sounds/',import.meta.url)),
    prefix: '/uploads/sounds/', decorateReply: !webRoot,
  });
  const io = new Server(app.server, {
    connectTimeout: 8000, transports: ['websocket'],
    maxHttpBufferSize: 256 * 1024, cors: { origin: allowed },
    allowRequest: (request, done) => done(null, io.engine.clientsCount < 128 && (!request.headers.origin || allowed.test(request.headers.origin))),
  });
  const lobby = io.of('/lobby');
  const members = (room: Room) => io.to(room.code).emit('room:members',room.state.getSnapshot().members);
  const state = (room: Room) => io.to(room.code).emit('room:state',room.state.getSnapshot());
  const publicKey = (value:unknown) => typeof value==='string' && /^B[A-Za-z0-9+/]{86}=$/.test(value);
  function numberJoin(room:Room) {
    return !!room.host.activeSocketId && io.sockets.sockets.get(room.host.activeSocketId)?.handshake.auth?.numberJoin === 1;
  }
  function knocks(room: Room) {
    if (room.host.activeSocketId) io.to(room.host.activeSocketId).emit('host:knock_list', {knocks: room.state.listKnocks().map(item=>({
      ...item, joinKey:lobby.sockets.get(item.lobbySocketId)?.data.joinKey
    }))});
  }
  function closeRoom(room: Room) {
    if (rooms.get(room.code) !== room) return;
    rooms.delete(room.code);
    void media?.close(room.mediaId).catch(()=>console.warn('lab media room cleanup failed'));
    lobby.to(room.code).emit('lobby:rejected', {reason:'房间已关闭'});
    io.to(room.code).emit('room:closed');
    lobby.in(room.code).disconnectSockets(true);
    io.in(room.code).disconnectSockets(true);
    room.sessions.clear();
  }
  const timer = setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      if (!room.host.activeSocketId && now - room.offlineSince >= graceMs) {
        closeRoom(room);
        continue;
      }
      for (const [token, session] of room.sessions) {
        if (session.role !== 'host' && session.disconnectedAt && now - session.disconnectedAt >= graceMs) {
          room.sessions.delete(token);
          void media?.remove(room.mediaId,session.userId).catch(()=>{});
          room.state.revokeSession(session.sessionId);
        }
      }
    }
  }, Math.min(5000, graceMs)).unref();
  app.addHook('onClose', async () => { devices?.close(); });
  app.addHook('preClose', async () => {
    clearInterval(timer);
    for (const room of rooms.values()) closeRoom(room);
    clearInterval(loadTimer);
    io.engine.close();
  });

  app.get('/internal/check', async (request,reply) => {
    const token = request.headers['x-lab-token'];
    if (media && typeof token === 'string') {
      const claim = await media.claims(token).catch(()=>undefined);
      if (claim) {
        const room = [...rooms.values()].find(r=>r.mediaId===claim.room);
        const member = room && [...room.sessions.values()].find(s=>s.userId===claim.userId);
        if (member && member.canScreenShare === claim.share &&
            (member.activeSocketId || Date.now() - (member.disconnectedAt || 0) < graceMs)) {
          return reply.code(204).send();
        }
      }
    }
    return reply.code(403).send();
  });
  app.get('/api/health', async () => ({status:'ok',service:'SyncStage-3D',experiment:'coordination',media:!!media,deviceAuth:!!devices}));
  app.get('/api/sounds', async () => ({sounds:[]}));
  app.post<{Body: {device?:string; invitation?:string; access?: string; nickname: string; avatar?: Partial<FanAvatar>; keyCheck: string}}>('/api/rooms', async (request, reply) => {
    const usingDevice = request.body?.device !== undefined;
    if (usingDevice && !devices) return reply.code(403).send({error:'此节点未开启设备授权。',reason:'unsupported'});
    if (!usingDevice && access && request.body?.access !== access) return reply.code(403).send({error:'实验开房码不正确'});
    const nick = str(request.body?.nickname, 24);
    if (!nick || !cipher(request.body?.keyCheck, 512)) return reply.code(400).send({error:'请检查昵称和加密暗语'});
    if (rooms.size >= limit) return reply.code(429).send({error:'实验房间已满，请稍后再试'});
    if (usingDevice && !devices!.allow(request.body.device, request.body.invitation)) {
      return reply.code(403).send({reason:'authorization',error:request.body.invitation
        ? '邀请码无效、已使用或已过期，请联系管理员。' : '这台设备的授权已失效，请使用新邀请码。'});
    }
    let code: string;
    do { code = String(randomInt(100000,1000000)); } while (rooms.has(code));
    const state = new TheaterRoomStore({deployMode:'cloud',e2eeRequired:true,reconnectGraceSec:graceMs/1000});
    const host = state.createApprovedSession({nickname:nick,role:'host',canScreenShare:false,isLan:false,avatar:avatar(request.body.avatar)});
    const room: Room = {mediaId:'lab-'+randomBytes(16).toString('hex'), code, host, state, sessions:new Map(), keyCheck:request.body.keyCheck, offlineSince:Date.now()};
    rooms.set(code,room);
    reply.header('Cache-Control','no-store');
    return admit(room,host,media);
  });

  lobby.on('connection', socket => {
    const room = rooms.get(socket.handshake.auth?.roomCode);
    if (!room) {
      socket.emit('lobby:error',{message:'房间不存在或已关闭'});
      socket.disconnect();
      return;
    }
    socket.join(room.code);
    socket.emit('lobby:status',{hostOnline:room.state.hasOnlineHost(), keyCheck:room.keyCheck,
      numberJoin:numberJoin(room), host:room.host.nickname, count:room.sessions.size, capacity});
    socket.once('lobby:knock', p => {
      const nickname = str(p?.nickname,24);
      if (!nickname || room.state.listKnocks().length >= 32) {
        socket.emit('lobby:error',{message:'请填写昵称或稍后重试'});
        return;
      }
      if (p.joinKey !== undefined) {
        if (!numberJoin(room) || !publicKey(p.joinKey)) {
          socket.emit('lobby:error',{message:'房主暂不支持房间号加入，请使用完整邀请链接。'});
          return;
        }
        socket.data.joinKey = p.joinKey;
      }
      room.state.enqueueKnock({lobbySocketId:socket.id, nickname, avatar:avatar(p.avatar),
        note:str(p.note,50),ipMasked:'实验房间',isLan:false});
      socket.emit('lobby:waiting',{hostOnline:room.state.hasOnlineHost()});
      knocks(room);
    });
    socket.on('disconnect', () => {
      if (room.state.removeKnockBySocket(socket.id)) knocks(room);
    });
  });

  io.use((socket, next) => {
    const {roomCode,token} = socket.handshake.auth || {};
    const room = rooms.get(roomCode);
    const session = room?.sessions.get(token);
    if (!room || !session || session.activeSocketId ||
        (!room.host.activeSocketId && Date.now() - room.offlineSince >= graceMs) ||
        (session.disconnectedAt && Date.now() - session.disconnectedAt >= graceMs) ||
        !room.state.bindSocket(session.sessionId,socket.id,false)) {
      return next(new Error('UNAUTHORIZED'));
    }
    socket.data = {room,session};
    next();
  });
  io.on('connection', socket => {
    const {room,session}: {room: Room; session: ApprovedSession} = socket.data;
    const store = room.state;
    const host = session === room.host;
    const {userId,nickname,role} = session;
    let since = Date.now(), messages = 0;
    socket.use((_, next) => {
      if (Date.now()-since >= 1000) { since = Date.now(); messages = 0; }
      if (++messages > 100) return socket.disconnect(true);
      next();
    });
    socket.join(room.code);
    // Approved members only. No echo, broadcast, or public speed-test endpoint.
    let nextInfo = 0, nextUpload = 0;
    socket.on('network:status', ack => {
      if (typeof ack !== 'function' || Date.now() < nextInfo) return;
      nextInfo = Date.now() + 3000;
      ack({busy, occupancy: Math.min(100, Math.round(100 * rooms.size / limit)), probe: 131072});
    });
    socket.on('network:upload', (payload, ack) => {
      if (typeof ack !== 'function') return;
      if (Date.now() < nextUpload || !Buffer.isBuffer(payload) || payload.length !== 131072) return ack(false);
      nextUpload = Date.now() + 60000;
      ack(true);
    });
    socket.emit('room:state',store.getSnapshot());
    members(room);
    if (host) {
      knocks(room);
      lobby.to(room.code).emit('lobby:status',{hostOnline:true});
    }
    socket.on('host:decide_knock', async p => {
      if (!host) return;
      const knock = store.popKnock(p?.knockId);
      if (!knock) return;
      knocks(room);
      const guest = lobby.sockets.get(knock.lobbySocketId);
      if (!guest?.rooms.has(room.code)) return;
      const full = room.sessions.size >= capacity;
      if (p.approved !== true || full) {
        guest.emit('lobby:rejected',{reason:full?'座位已满':'房主未批准入场'});
      } else {
        const sealed = guest.data.joinKey ? p.sealed : undefined;
        if (guest.data.joinKey && (!publicKey(sealed?.host) ||
            typeof sealed.iv!=='string' || !/^[A-Za-z0-9+/]{16}$/.test(sealed.iv) ||
            typeof sealed.payload!=='string' || !/^[A-Za-z0-9+/]{24,768}={0,2}$/.test(sealed.payload))) {
          guest.emit('lobby:error',{message:'加密邀请已失效，请重新敲门。'});
          guest.disconnect();
          return;
        }
        const viewer = store.createApprovedSession({nickname:knock.nickname, avatar:knock.avatar,
          role:'viewer', canScreenShare:!!media && p.canScreenShare === true, isLan:false});
        try {
          const ticket = await admit(room,viewer,media);
          guest.emit('lobby:approved',sealed ? {...ticket,sealed:{
            host:sealed.host,iv:sealed.iv,payload:sealed.payload
          }} : ticket);
        }
        catch { remove(viewer); guest.emit('lobby:error',{message:'媒体授权失败'}); }
      }
      guest.disconnect();
    });
    function remove(viewer: ApprovedSession) {
      for (const [token, s] of room.sessions) if (s === viewer) room.sessions.delete(token);
      void media?.remove(room.mediaId,viewer.userId).catch(()=>{});
      const sharing = store.getSnapshot().screenSharerIdentity === viewer.userId;
      store.revokeSession(viewer.sessionId);
      if (viewer.activeSocketId) {
        const peer = io.sockets.sockets.get(viewer.activeSocketId);
        if (peer !== socket) peer?.emit('room:kicked',{reason:'你已被房主移出放映厅'});
        peer?.disconnect(true);
      }
      members(room);
      if (sharing) state(room);
    }
    if (media) {
      socket.on('host:set_screenshare_perm',async p=>{
        if (!host || p?.userId === userId || typeof p?.canScreenShare !== 'boolean') return;
        const viewer = store.setMemberScreenSharePerm(p.userId,p.canScreenShare);
        if (!viewer) return;
        state(room);
        try {
          await media.update(room.mediaId,viewer).catch(()=>media.remove(room.mediaId,viewer.userId).catch(()=>{}));
          const livekitToken = await media.token(room.mediaId,viewer);
          if (viewer.activeSocketId) io.to(viewer.activeSocketId).emit('auth:livekit_token_refreshed',
            {canScreenShare:viewer.canScreenShare,livekitToken});
        } catch { console.warn('lab media authorization failed'); }
      });
      socket.on('screenshare:announce',p=>{
        if (!session.canScreenShare || typeof p?.active !== 'boolean') return;
        store.setScreenShareState({active:p.active,sharerIdentity:userId,sharerName:nickname});
        state(room);
      });
      socket.on('room:set_screen_transform',p=>{
        if (session.canScreenShare && p && typeof p === 'object') { store.setScreenTransform(p); state(room); }
      });
      let lastClip = 0;
      socket.on('theater:voice_clip_relay',p=>{
        const data = p?.encryptedAudioB64;
        if (typeof data !== 'string' || data.length > 250000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || Date.now()-lastClip < 1000) return;
        lastClip = Date.now();
        const member = store.getSnapshot().members.find(m=>m.userId===userId);
        io.to(room.code).emit('theater:voice_clip',{id:randomBytes(8).toString('hex'),userId,nickname,
          seatId:member?.seatId, badgeText:member?.avatar.badgeText || nickname, encryptedAudioB64:data, mimeType:'audio/webm', timestamp:lastClip});
      });
    }
    socket.on('host:kick_member', p => {
      if (!host) return;
      const viewer = [...room.sessions.values()].find(s => s.userId === p?.userId);
      if (viewer && viewer !== room.host) remove(viewer);
    });
    socket.on('room:leave_explicit', () => host ? closeRoom(room) : remove(session));
    socket.on('sync:ping', p => {
      if (Number.isFinite(p?.clientTime)) socket.emit('sync:pong',{clientTime:p.clientTime,serverTime:Date.now()});
    });
    socket.on('room:set_stream', p => {
      if (!host || !cipher(p?.encryptedMediaEnvelope,220000)) return;
      store.setDirectStream({mode:p.mode === 'vod'?'vod':'live',encryptedMediaEnvelope:p.encryptedMediaEnvelope,
        targetLiveLatencySec:Number.isFinite(p.targetLiveLatencySec)?Math.max(0,Math.min(120,p.targetLiveLatencySec)):8});
      state(room);
    });
    socket.on('player:control', p => {
      if (!host || !p) return;
      store.applyPlaybackControl({
        isPlaying:typeof p.isPlaying === 'boolean'?p.isPlaying:undefined,
        mediaTime:Number.isFinite(p.mediaTime)?Math.max(0,p.mediaTime):undefined,
        playbackRate:Number.isFinite(p.playbackRate)?Math.min(4,Math.max(.25,p.playbackRate)):undefined,
        curtainOpen:typeof p.curtainOpen === 'boolean'?p.curtainOpen:undefined,
        targetLiveLatencySec:Number.isFinite(p.targetLiveLatencySec)?Math.min(120,Math.max(0,p.targetLiveLatencySec)):undefined,
      });
      state(room);
    });
    socket.on('player:sync_all_live', () => {
      if (host) io.to(room.code).emit('player:force_live_edge',{triggeredBy:nickname});
    });
    socket.on('chat:send', p => {
      if (!cipher(p?.encryptedChatEnvelope,16384)) return;
      io.to(room.code).emit('chat:message',{id:randomBytes(8).toString('hex'),userId,nickname,role,text:'',
        encryptedChatEnvelope:p.encryptedChatEnvelope,danmaku:p.danmaku!==false,color:'#ffffff',timestamp:Date.now()});
    });
    socket.on('theater:set_lights', p => {
      if (typeof p?.on === 'boolean' && store.setHouseLights(p.on)) state(room);
    });
    socket.on('theater:pick_seat', p => {
      if (Number.isInteger(p?.seatId) && store.pickSeat(userId,p.seatId)) members(room);
    });
    socket.on('theater:look', p => {
      const look = store.updateLook(userId,p?.yaw,p?.pitch);
      if (look) socket.to(room.code).emit('theater:look',{userId,...look});
    });
    socket.on('theater:update_avatar', p => {
      if (store.updateAvatar(userId,avatar(p))) members(room);
    });
    socket.on('room:mute_props', p => {
      if (host && typeof p?.muted === 'boolean') { store.setPropsMuted(p.muted); state(room); }
    });
    let lastReaction = 0;
    socket.on('theater:react', p => {
      if (!reactions.has(p?.type) || Date.now()-lastReaction < 250) return;
      const snapshot = store.getSnapshot();
      if (!host && snapshot.propsMuted) return;
      lastReaction = Date.now();
      io.to(room.code).emit('theater:reaction',{userId,nickname,type:p.type,timestamp:lastReaction,
        id:randomBytes(8).toString('hex'),seatId:snapshot.members.find(m=>m.userId===userId)?.seatId});
    });
    socket.on('disconnect', () => {
      const sharing = store.getSnapshot().screenSharerIdentity === userId;
      store.unbindSocket(session.sessionId,socket.id);
      if (!rooms.has(room.code)) return;
      if (host) {
        room.offlineSince = Date.now();
        lobby.to(room.code).emit('lobby:status',{hostOnline:false});
      }
      members(room);
      if (sharing) state(room);
    });
  });
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const host = process.env.LAB_HOST || '127.0.0.1';
  const access = process.env.LAB_ACCESS || '';
  if (host !== '127.0.0.1' && access.length < 20) throw Error('Missing LAB_ACCESS');
  const env = process.env;
  const media = env.LAB_LIVEKIT_URL ? labMedia(env.LAB_LIVEKIT_URL,env.LIVEKIT_INTERNAL_HOST || '',
    env.LIVEKIT_API_KEY || '',env.LIVEKIT_API_SECRET || '') : undefined;
  const app = await createCoordinator({media,webRoot:process.env.SYNCSTAGE_LAB_WEB_ROOT,access,
    deviceDb:env.LAB_DEVICE_DB, limit:access ? 4 : 64, capacity:access ? (env.LAB_ROOM_CAPACITY === '7' ? 7 : 6) : TOTAL_THEATER_SEATS});
  const address = await app.listen({host,port: Number(process.env.PORT || 3407)});
  console.log('SyncStage room lab',address);
}
