import {minimumClient,requireClient,supportsClient,upgradeReply} from './clientVersion.js';
import { Rollout } from './rollout.js';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { randomBytes, randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import {privateResponses} from './httpPrivacy.js';
import cors from '@fastify/cors';
import serveStatic from '@fastify/static';
import { Server } from 'socket.io';
import { canonicalIp, resolveSocketIp } from './clientIp.js';
import { TheaterRoomStore, TOTAL_THEATER_SEATS } from './roomStore.js';
import type { ApprovedSession, FanAvatar } from './types.js';

import { labSounds } from './labSounds.js';
import { labMedia } from './labMedia.js';
import {ticketDigest} from './roomTicket.js';
import { attachAccounts, type AccountMode, type FriendsMode } from './accounts.js';
type Media = ReturnType<typeof labMedia>;
// Each generation has a unique media namespace even if the six-digit code is reused.
type Room = {
  inviteStage?:string;
  adminId:string;
  created:number;
  lastProbe:number;
  mediaId: string;
  code: string;
  keyCheck: string;
  rotation?:string;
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

async function admit(room: Room, session: ApprovedSession, media?: Media) {
  const token = randomBytes(32).toString('base64url');
  session.disconnectedAt = Date.now(); // an unclaimed approval must also expire
  room.sessions.set(ticketDigest(token), session);
  const { userId, nickname, role, avatar } = session;
  return { roomCode: room.code, token, user: { userId, nickname, role, avatar, canScreenShare: !!media && session.canScreenShare, isLan: false },
    livekitToken: media ? await media.token(room.mediaId,session) : '', livekitUrl: media?.url || '' };
}

export async function createCoordinator({ managementSocket='', graceMs = 60000, webRoot = '', limit = 64, access = '', deviceDb = '', capacity = TOTAL_THEATER_SEATS, media = undefined as Media | undefined,
  friendsMode='off' as FriendsMode,privateChat=false,
  passkeyOrigin=undefined as string|undefined,accountMode='off' as AccountMode, accountLimit=1000, accountMail=undefined as import('./accountMail.js').MailDelivery|undefined, accountProxy=false, accountPilot=undefined as 'accounts'|'enroll'|undefined } = {}) {
  if(!['off','basic','full'].includes(friendsMode)||typeof privateChat!=='boolean')throw Error('Invalid social configuration');
  if(friendsMode!=='off'&&(accountMode!=='closed'||!deviceDb))throw Error('Friends require accounts');
  if(privateChat&&friendsMode==='off')throw Error('Private chat requires friends');
  if (deviceDb && !access) throw Error('Device authorization requires a protected coordinator');
  if(accountPilot&&(!deviceDb||media||webRoot))throw Error('Invalid account pilot');
  if(accountPilot==='accounts'&&(!accountMail||!passkeyOrigin||!accountProxy))throw Error('Incomplete account pilot');
  const devices = deviceDb ? new (await import('./deviceAccess.js')).DeviceAccess(deviceDb,!!accountPilot) : null;
  const rooms = new Map<string,Room>();
  let previousLoad = performance.eventLoopUtilization();
  let busy = 0;
  const loadTimer = setInterval(() => {
    const current = performance.eventLoopUtilization();
    busy = Math.round(100 * performance.eventLoopUtilization(current, previousLoad).utilization);
    previousLoad = current;
  }, 5000).unref();
  const app = Fastify({ logger:false, bodyLimit: 4096, requestTimeout: 90000 });
  privateResponses(app);
  const allowed = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/;
  await app.register(cors, { origin: allowed, methods:['GET','POST','DELETE','HEAD'] });
  // A missing mail connector must never silently re-enable the legacy device/access-code route.
  let accounts:ReturnType<typeof attachAccounts>;
  try{
    if(devices?.hasAccountPolicy()&&!accountMail)throw Error('This account database requires the configured email connector');
    if(passkeyOrigin&&!accountMail)throw Error('Passkeys require account email');
    if(accountMail&&accountMode==='off')throw Error('Email requires accounts');
    accounts=attachAccounts(app,deviceDb,accountMode,accountLimit,accountProxy,accountMail,passkeyOrigin,friendsMode,privateChat);
  }catch(e){
    clearInterval(loadTimer);
    devices?.close();
    throw e;
  }
  if (webRoot) await app.register(serveStatic, { root: webRoot });
  await app.register(serveStatic, {
    root: fileURLToPath(new URL('../assets/builtin-sounds/',import.meta.url)),
    prefix: '/uploads/sounds/', decorateReply: !webRoot,
  });
  const maxRoomSockets=128, maxLobbySockets=64;
  const waitingByIp=new Map<string,number>();
  const io = new Server(app.server, {
    connectTimeout: 8000, transports: ['websocket'],
    maxHttpBufferSize: 256 * 1024, cors: { origin: allowed },
    allowRequest: (request, done) => done(null, io.engine.clientsCount < maxRoomSockets+maxLobbySockets && (!request.headers.origin || allowed.test(request.headers.origin))),
  });
  const lobby = io.of('/lobby');
  accounts?.listenChat(app);
  lobby.use(requireClient);
  io.use(requireClient);
  const audio = labSounds(app,io,rooms);
  // Bound to approved sessions, never to caller-supplied identities or room codes.
  // Retain the binding during Socket.IO's grace period so an existing direct
  // call can survive a signaling reconnect without rebuilding its tracks.
  const mesh = new WeakMap<ApprovedSession,{nonce:string; sid:string}>();
  const pendingRounds=new WeakMap<ApprovedSession,string>();
  const pendingGrants=new WeakMap<ApprovedSession,{revision:string;ready:boolean}>();
  const permissionChanges=new WeakMap<ApprovedSession,Promise<void>>();
  // Retransmissions carry the latest grant and stream, never a cached JWT or
  // old playback URL. A reconnect or a permission change can supersede delivery.
  async function redeliver(room:Room,member:ApprovedSession){
    const sid=member.activeSocketId;
    const peer=sid && io.sockets.sockets.get(sid);
    const generation=room.mediaId;
    const round=pendingRounds.get(member);
    const grant=pendingGrants.get(member);
    if(!peer||room.rotation||(!round&&!grant)||grant&&!grant.ready)return;
    const share=member.canScreenShare;
    try{
      const token=media?await media.token(generation,member):'';
      if(!peer.connected||member.activeSocketId!==sid||room.rotation||generation!==room.mediaId||
          room.sessions.get(peer.data.digest)!==member||share!==member.canScreenShare||pendingGrants.get(member)!==grant)return;
      if(round&&pendingRounds.get(member)===round){
        peer.emit('keys:commit',{round,token,stream:room.state.getSnapshot().encryptedMediaEnvelope??null,canScreenShare:share});
      }
      if(grant){
        peer.emit('auth:livekit_token_refreshed',{canScreenShare:share,livekitToken:token,revision:grant.revision});
        // Legacy clients do not acknowledge. Avoid restarting healthy calls
        // after every transient signaling outage on those versions.
        if(peer.handshake.auth.grantAck!==1)pendingGrants.delete(member);
      }
    }catch{
      // Re-enter through the same authenticated reconnect path. Never fall back to an old credential.
      if(peer.connected&&member.activeSocketId===sid&&generation===room.mediaId)peer.conn.close();
    }
  }
  function roster(room:Room) {
    const peers = [...room.sessions.values()].flatMap(s => {
      const entry = mesh.get(s);
      return entry ? [{identity:s.userId,sid:entry.sid}] : [];
    });
    for (const s of room.sessions.values()) {
      if (s.activeSocketId && mesh.has(s)) io.to(s.activeSocketId).emit('mesh:roster', peers);
    }
  }
  const members = (room: Room) => io.to(room.code).emit('room:members',room.state.getSnapshot().members);
  const state = (room: Room) => io.to(room.code).emit('room:state',room.state.getSnapshot());
  const publicKey = (value:unknown) => typeof value==='string' && /^B[A-Za-z0-9+/]{86}=$/.test(value);
  function numberJoin(room:Room) {
    return !!room.host.activeSocketId && io.sockets.sockets.get(room.host.activeSocketId)?.handshake.auth?.numberJoin === 1;
  }
  function knocks(room: Room) {
    if (room.host.activeSocketId) io.to(room.host.activeSocketId).emit('host:knock_list', {knocks: room.state.listKnocks().map(item=>({
      ...item, joinKey:lobby.sockets.get(item.lobbySocketId)?.data.joinKey,
      invitedHandle:lobby.sockets.get(item.lobbySocketId)?.data.invitation?.handle
    }))});
  }
  function closeRoom(room: Room) {
    if (rooms.get(room.code) !== room) return;
    rooms.delete(room.code);
    if(room.inviteStage)accounts?.activity?.close(room.inviteStage);
    audio.clear(room);
    void media?.close(room.mediaId).catch(()=>console.warn('lab media room cleanup failed'));
    lobby.to(room.code).emit('lobby:rejected', {reason:'房间已关闭'});
    io.to(room.code).emit('room:closed');
    lobby.in(room.code).disconnectSockets(true);
    io.in(room.code).disconnectSockets(true);
    room.sessions.clear();
  }
  const timer = setInterval(() => {
    accounts?.activity?.sweep();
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
          if (mesh.delete(session)) roster(room);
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

  // This separate listener is never registered with Fastify, Caddy or the room socket.
  // In production it uses a Linux abstract socket inside the private container network.
  type Sample={at:number; publisher:boolean; path?:string; rtt?:number; down?:number;
    codec?:string;width?:number;height?:number;fps?:number};
  const samples=new WeakMap<ApprovedSession,Sample>();
  if(managementSocket){
    const rollout=deviceDb&&!accountPilot?new Rollout(deviceDb+'.updates',undefined,true):undefined;
    rollout?.routes(app,accountProxy);
    app.addHook('onClose',async()=>{rollout?.close()});
    const admin=createServer((req,res)=>{
      if(req.url==='/updates'&&rollout)return rollout.manage(req,res);
      const respond=(status:number,data:unknown)=>{
        res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','Connection':'close'});
        res.end(JSON.stringify(data));
      };
      const key=req.url?.match(/^\/close\/([0-9a-f]{32})$/)?.[1];
      if(req.method==='POST'&&key){
        const room=[...rooms.values()].find(r=>r.adminId===key);
        if(!room)return respond(404,{closed:false});
        closeRoom(room);
        return respond(200,{closed:true});
      }
      if(req.method!=='GET'||req.url!=='/rooms')return respond(404,{});
      const now=Date.now();
      const list=[...rooms.values()].map(room=>{
        const online=[...room.sessions.values()].filter(s=>!!s.activeSocketId);
        const snapshot=room.state.getSnapshot(), sharer=snapshot.screenSharerIdentity;
        const current=online.map(s=>{
          const v=samples.get(s);
          return v&&now-v.at<=25000&&v.publisher===(s.userId===sharer)?v:undefined;
        }).filter((s):s is Sample=>!!s);
        const video=current.find(s=>s.publisher);
        const paths=current.filter(s=>!s.publisher);
        const count=(kind:string)=>paths.filter(s=>s.path===kind).length;
        const avg=current.flatMap(s=>s.rtt==null?[]:[s.rtt]);
        const down=paths.flatMap(s=>s.down==null?[]:[s.down]);
        if(now-room.lastProbe>=8000){
          room.lastProbe=now;
          io.to(room.code).emit('diagnostics:request',{request:now});
        }
        return {id:room.adminId,host:room.host.nickname,hostOnline:!!room.host.activeSocketId,
          created:room.created,capacity,online:online.length,waiting:room.state.listKnocks().length,
          mode:sharer?'share':snapshot.encryptedMediaEnvelope?'stream':'idle',
          direct:count('direct'),relay:count('relay'),forwarded:count('forwarded'),off:count('off'),
          samples:current.length,rtt:avg.length?Math.round(avg.reduce((a,b)=>a+b,0)/avg.length):null,
          relayMbps:down.length?Number(down.reduce((a,b)=>a+b,0).toFixed(2)):null,
          video:video&&{codec:video.codec,width:video.width,height:video.height,fps:video.fps}};
      });
      respond(200,{at:now,rooms:list});
    });
    await new Promise<void>((resolve,reject)=>{
      admin.once('error',reject);
      admin.listen(managementSocket,()=>{admin.off('error',reject);resolve()});
    });
    admin.unref();
    app.addHook('onClose',async()=>{admin.closeAllConnections();admin.close()});
  }

  // Deliberately absent from the public proxy allowlist.
  app.get('/internal/idle', async () => ({idle: rooms.size === 0 && !io.engine.clientsCount,
    rooms:rooms.size, participants:io.sockets.sockets.size}));
  app.get('/internal/check', async (request,reply) => {
    const token = request.headers['x-lab-token'];
    if (media && typeof token === 'string') {
      const claim = await media.claims(token).catch(()=>undefined);
      if (claim) {
        const room = [...rooms.values()].find(r=>r.mediaId===claim.room);
        const member = room && [...room.sessions.values()].find(s=>s.userId===claim.userId);
        if (room && !room.rotation && (room.host.activeSocketId || Date.now()-room.offlineSince<graceMs) &&
            member && member.canScreenShare === claim.share &&
            (member.activeSocketId || Date.now() - (member.disconnectedAt || 0) < graceMs)) {
          return reply.code(204).send();
        }
      }
    }
    return reply.code(403).send();
  });
  app.get('/api/health', async () => ({status:'ok',minSupportedVersion:minimumClient,service:'SyncStage-3D',experiment:'coordination',media:!!media,deviceAuth:!!devices}));
  app.post<{Body: {device?:string; invitation?:string; access?: string; nickname: string; avatar?: Partial<FanAvatar>; keyCheck: string}}>('/api/rooms', {bodyLimit:12288}, async (request, reply) => {
    if(!supportsClient(request.headers['x-syncstage-version']))return reply.code(426).send(upgradeReply);
    const accountOnly=!!accountMail;
    if(accountPilot==='enroll'&&(!request.body?.device||!devices?.canEnrollPilotDevice())){
      return reply.code(403).send({error:'试点设备登记已关闭或缺少设备凭据'});
    }
    const owner=accountOnly?accounts?.hostOwner(request.headers.authorization):undefined;
    if(accountOnly&&!owner){
      return reply.code(403).send({reason:'account',error:'请登录有开房权限的账号。在账号的设备管理中可绑定开房授权。'});
    }
    const usingDevice = !accountOnly&&request.body?.device !== undefined;
    if (usingDevice && !devices) return reply.code(403).send({error:'此节点未开启设备授权。',reason:'unsupported'});
    if (!accountOnly && !usingDevice && access && request.body?.access !== access) return reply.code(403).send({error:'实验开房码不正确'});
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
    const host = state.createApprovedSession({nickname:nick,role:'host',canScreenShare:false,isLan:false,avatar:request.body.avatar});
    const room: Room = {adminId:randomBytes(16).toString('hex'),created:Date.now(),lastProbe:0,mediaId:'lab-'+randomBytes(16).toString('hex'), code, host, state, sessions:new Map(), keyCheck:request.body.keyCheck, offlineSince:Date.now()};
    rooms.set(code,room);
    if(owner&&accounts?.activity)room.inviteStage=accounts.activity.register({
      owner,code,ready:()=>rooms.get(code)===room&&numberJoin(room),
      bind:(id,binding)=>{
        const guest=lobby.sockets.get(id);
        if(!guest?.rooms.has(code)||guest.data.invitation||guest.data.knocked)return;
        guest.data.invitation=binding;
        return ()=>{
          if(!guest.connected)return;
          guest.emit('lobby:rejected',{reason:'观影邀请已失效'});
          guest.disconnect();
        };
      }
    });
    reply.header('Cache-Control','no-store');
    return {...await admit(room,host,media),inviteStage:room.inviteStage};
  });

  lobby.on('connection', socket => {
    const {address,headers}=socket.handshake;
    const forwarded=headers['x-syncstage-client'];
    const ip=accountProxy && typeof forwarded==='string' && canonicalIp(forwarded)
      || resolveSocketIp(address,headers['x-forwarded-for']) || canonicalIp(address);
    const count=waitingByIp.get(ip)??0;
    if(lobby.sockets.size>maxLobbySockets||count>=8){
      socket.emit('lobby:error',{message:'大厅等待人数已满，请稍后再试'});
      socket.disconnect();
      return;
    }
    waitingByIp.set(ip,count+1);
    socket.once('disconnect',()=>{
      const remaining=(waitingByIp.get(ip)??1)-1;
      if(remaining)waitingByIp.set(ip,remaining);
      else waitingByIp.delete(ip);
    });
    const room = rooms.get(socket.handshake.auth?.roomCode);
    if (!room || room.rotation) {
      socket.emit('lobby:error',{message:room?'房间正在更新密钥，请稍后再试':'房间不存在或已关闭'});
      socket.disconnect();
      return;
    }
    socket.join(room.code);
    socket.emit('lobby:status',{hostOnline:room.state.hasOnlineHost(), keyCheck:room.keyCheck,
      numberJoin:numberJoin(room), host:room.host.nickname, count:room.sessions.size, capacity});
    socket.once('lobby:knock', p => {
      socket.data.knocked=true;
      const binding=socket.data.invitation;
      if((binding||p?.directed)&&(!binding||!binding.valid()||binding.joinKey!==p?.joinKey)){
        socket.emit('lobby:rejected',{reason:'请重新获取观影邀请'});
        socket.disconnect();
        return;
      }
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
      room.state.enqueueKnock({lobbySocketId:socket.id, nickname, avatar:p.avatar,
        note:str(p.note,50),ipMasked:'实验房间',isLan:false});
      socket.emit('lobby:waiting',{hostOnline:room.state.hasOnlineHost()});
      knocks(room);
    });
    socket.on('disconnect', () => {
      socket.data.invitation?.finish();
      if (room.state.removeKnockBySocket(socket.id)) knocks(room);
    });
  });

  io.use((socket, next) => {
    if(io.sockets.sockets.size>=maxRoomSockets)return next(new Error('ROOM_CAPACITY_FULL'));
    const {roomCode,token} = socket.handshake.auth || {};
    const room = rooms.get(roomCode);
    const digest=ticketDigest(token);
    delete socket.handshake.auth.token;
    const session = room?.sessions.get(digest);
    if (!room || !session || session.activeSocketId ||
        (!room.host.activeSocketId && Date.now() - room.offlineSince >= graceMs) ||
        (session.disconnectedAt && Date.now() - session.disconnectedAt >= graceMs) ||
        !room.state.bindSocket(session.sessionId,socket.id,false)) {
      return next(new Error('UNAUTHORIZED'));
    }
    socket.data = {room,session,digest};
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
    let nextRegistration = 0, nextRenewal = 0, signalWindow = 0, signals = 0;
    const active = () => socket.connected && session.activeSocketId === socket.id &&
      rooms.get(room.code) === room && room.sessions.get(socket.data.digest) === session;
    socket.use(([name],next)=>{
      if(!active())return;
      if(room.rotation && !['host:rotate_keys','room:leave_explicit','sync:ping'].includes(name))return;
      next();
    });
    audio.connect(room,session,socket,active);
    let answered=0;
    socket.on('diagnostics:sample',p=>{
      if(!active()||!room.lastProbe||answered===room.lastProbe||Date.now()-room.lastProbe>6000||!p||p.request!==room.lastProbe)return;
      answered=room.lastProbe;
      const num=(v:unknown,max:number)=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=max?v:undefined;
      const codec=['h264','h265','av1','vp8','vp9'].includes(p.codec)?p.codec:undefined;
      const path=['direct','relay','forwarded','off'].includes(p.path)?p.path:undefined;
      const publisher=room.state.getSnapshot().screenSharerIdentity===userId;
      samples.set(session,{at:Date.now(),publisher,path,rtt:num(p.rtt,60000),down:num(p.down,10000),
        ...(publisher?{codec,width:num(p.width,16384),height:num(p.height,16384),fps:num(p.fps,500)}:{})});
    });
    socket.on('mesh:register', nonce => {
      if (!active() || typeof nonce !== 'string' || !/^[a-zA-Z0-9-]{32,48}$/.test(nonce)) return;
      const prior = mesh.get(session);
      if (Date.now() < nextRegistration) return;
      nextRegistration = Date.now() + 500;
      if (prior?.nonce !== nonce) {
        mesh.set(session,{nonce,sid:'m_'+randomBytes(16).toString('hex')});
      }
      roster(room);
    });
    socket.on('mesh:leave', nonce => {
      if (active() && mesh.get(session)?.nonce === nonce && mesh.delete(session)) roster(room);
    });
    socket.on('mesh:signal', p => {
      const from=mesh.get(session)?.sid;
      if (!active() || !from || p?.from !== from || typeof p.to !== 'string' || p.to===from ||
          !cipher(p.data, 32768)) return;
      if (Date.now() - signalWindow >= 1000) {signalWindow=Date.now();signals=0}
      if (++signals > 24) return;
      const target = [...room.sessions.values()].find(s=>mesh.get(s)?.sid===p.to);
      if (target?.activeSocketId) io.to(target.activeSocketId).emit('mesh:signal',
        {identity:userId,from,to:p.to,data:p.data});
    });
    socket.on('media:renew', async ack => {
      if (typeof ack !== 'function' || !active() || !media || Date.now() < nextRenewal) return;
      nextRenewal = Date.now() + 3000;
      const share = session.canScreenShare;
      const generation=room.mediaId;
      try {
        const token = await media.token(generation,session);
        if (active() && !room.rotation && generation===room.mediaId && share === session.canScreenShare) ack({token,url:media.url});
      } catch { ack(null); }
    });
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
    socket.emit('keys:status',{supported:true,paused:!!room.rotation});
    socket.on('keys:applied',round=>{
      if(typeof round==='string'&&pendingRounds.get(session)===round)pendingRounds.delete(session);
    });
    socket.on('auth:media_applied',revision=>{
      if(typeof revision==='string'&&pendingGrants.get(session)?.revision===revision)pendingGrants.delete(session);
    });
    void redeliver(room,session);
    socket.emit('room:state',store.getSnapshot());
    members(room);
    if (host) {
      knocks(room);
      lobby.to(room.code).emit('lobby:status',{hostOnline:true});
    }
    socket.on('host:decide_knock', async p => {
      if (!host || !active() || room.rotation) return;
      const knock = store.popKnock(p?.knockId);
      if (!knock) return;
      knocks(room);
      const guest = lobby.sockets.get(knock.lobbySocketId);
      if (!guest?.rooms.has(room.code)) return;
      const binding=guest.data.invitation;
      if(binding&&!binding.valid()){
        guest.emit('lobby:rejected',{reason:'观影邀请已失效'});
        guest.disconnect();
        return;
      }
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
          const generation=room.mediaId;
          const ticket = await admit(room,viewer,media);
          if(!active()||generation!==room.mediaId||room.rotation||!guest.connected||binding&&!binding.valid()){
            remove(viewer);
            guest.emit('lobby:rejected',{reason:'观影邀请已失效'});
            guest.disconnect();
            return;
          }
          guest.emit('lobby:approved',sealed ? {...ticket,sealed:{
            host:sealed.host,iv:sealed.iv,payload:sealed.payload
          }} : ticket);
        }
        catch { remove(viewer); guest.emit('lobby:error',{message:'媒体授权失败'}); }
      }
      guest.disconnect();
    });
    function remove(viewer: ApprovedSession,reason='你已被房主移出放映厅') {
      for (const [token, s] of room.sessions) if (s === viewer) room.sessions.delete(token);
      if (mesh.delete(viewer)) roster(room);
      void media?.remove(room.mediaId,viewer.userId).catch(()=>{});
      const sharing = store.getSnapshot().screenSharerIdentity === viewer.userId;
      store.revokeSession(viewer.sessionId);
      if (viewer.activeSocketId) {
        const peer = io.sockets.sockets.get(viewer.activeSocketId);
        if (peer !== socket) peer?.emit('room:kicked',{reason});
        peer?.disconnect(true);
      }
      members(room);
      if (sharing) state(room);
    }
    if (media) {
      socket.on('host:set_screenshare_perm',async p=>{
        if (!host || !active() || room.rotation || p?.userId === userId || typeof p?.canScreenShare !== 'boolean') return;
        const viewer = store.setMemberScreenSharePerm(p.userId,p.canScreenShare);
        if (!viewer) return;
        state(room);
        const generation=room.mediaId;
        const grant={revision:randomBytes(16).toString('hex'),ready:false};
        pendingGrants.set(viewer,grant);
        const current=()=>!room.rotation&&generation===room.mediaId&&pendingGrants.get(viewer)===grant&&
          [...room.sessions.values()].includes(viewer);
        const task=(permissionChanges.get(viewer)??Promise.resolve()).then(async()=>{
          if(!current())return;
          const share=viewer.canScreenShare;
          try {
            await media.update(generation,viewer).catch(()=>media.remove(generation,viewer.userId));
          }catch{
            if(!current())return;
            if(!share) {
              remove(viewer,'投屏授权更新失败，请重新敲门');
              if(socket.handshake.auth.rotation===1)void rotate(true);
              return;
            }
          }
          if(!current()||viewer.canScreenShare!==share)return;
          grant.ready=true;
          await redeliver(room,viewer);
        }).catch(()=>console.warn('lab media authorization failed'));
        permissionChanges.set(viewer,task);
      });
      socket.on('screenshare:resume',()=>{
        if(!active() || !session.canScreenShare || store.getSnapshot().screenSharerIdentity)return;
        store.setScreenShareState({active:true,sharerIdentity:userId,sharerName:nickname});
        state(room);
      });
      socket.on('screenshare:announce',p=>{
        if (!active() || !session.canScreenShare || typeof p?.active !== 'boolean') return;
        const owner=store.getSnapshot().screenSharerIdentity;
        if (owner && owner!==userId || !p.active && !owner) return;
        store.setScreenShareState({active:p.active,sharerIdentity:userId,sharerName:nickname});
        state(room);
      });
      socket.on('room:set_screen_transform',p=>{
        if (active() && (host || store.getSnapshot().screenSharerIdentity===userId) &&
            p && typeof p === 'object') { store.setScreenTransform(p); state(room); }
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
    async function rotate(revocationFailed=false){
      if(!host||(!active()&&!revocationFailed)||socket.handshake.auth.rotation!==1||room.rotation&&room.rotation!=='failed')return;
      const round=randomBytes(16).toString('hex');
      room.rotation=round;
      const previous=room.mediaId;
      room.mediaId='lab-'+randomBytes(16).toString('hex');
      void media?.close(previous).catch(()=>{});
      lobby.to(room.code).emit('lobby:rejected',{reason:'房间密钥已更新，请重新敲门'});
      lobby.in(room.code).disconnectSockets(true);
      for(const member of room.sessions.values()){
        mesh.delete(member);
        pendingRounds.delete(member);
        pendingGrants.delete(member);
      }
      const snap=store.getSnapshot();
      if(snap.screenSharerIdentity)store.setScreenShareState({active:false,sharerIdentity:snap.screenSharerIdentity,sharerName:''});
      state(room);
      const current=()=>room.rotation===round && rooms.get(room.code)===room;
      const retry='房间密钥已更新，请使用新版重新敲门';
      try{
        // A failed revocation can finish after the owner's socket went away.
        // Hold admission closed until the owner reconnects and explicitly retries.
        if(!active())throw Error();
        const participants=[...room.sessions.values()].filter(s=>s!==session);
        const ready=socket.timeout(6000).emitWithAck('keys:begin',{round});
        const replies=Promise.all(participants.map(async member=>{
          const peer=member.activeSocketId && io.sockets.sockets.get(member.activeSocketId);
          if(!peer||peer.handshake.auth.rotation!==1)return;
          const result=await peer.timeout(6000).emitWithAck('keys:begin',{round}).catch(()=>null);
          if(!result||!publicKey(result.guest)||!cipher(result.proof,1024))return;
          return {member,peer,offer:{id:member.userId,guest:result.guest,proof:result.proof}};
        }));
        const [ok,answers]=await Promise.all([ready,replies]);
        if(ok!==true||!current()||!active())throw Error();
        const peers=answers.filter(p=>p!==undefined);
        const plan=await socket.timeout(10000).emitWithAck('keys:seal',{
          round,peers:peers.map(p=>p.offer),stream:snap.encryptedMediaEnvelope
        });
        if(!active()||!current()||!cipher(plan?.check,512)||plan.check===room.keyCheck||
          !Array.isArray(plan.deliveries)||plan.deliveries.length!==peers.length||
          (snap.encryptedMediaEnvelope?!cipher(plan.stream,220000):plan.stream!==null))throw Error();
        const offered=new Set<ApprovedSession>();
        const stage=async(peer:typeof socket,member:ApprovedSession,sealed?:unknown)=>{
          const token=media?await media.token(room.mediaId,member):'';
          if(!current()||!peer.connected||member.activeSocketId!==peer.id)return;
          offered.add(member);
          const accepted=await peer.timeout(6000).emitWithAck('keys:stage',{round,check:plan.check,sealed});
          if(accepted===true)return {member,peer,token};
        };
        const [owner,...viewers]=await Promise.all([stage(socket,session),...peers.map(({peer,member},i)=>{
          const box=plan.deliveries[i];
          if(!publicKey(box?.host)||!/^([A-Za-z0-9+/]{16})$/.test(box.iv)||
            !/^[A-Za-z0-9+/]{64}$/.test(box.payload))return;
          return stage(peer,member,{host:box.host,iv:box.iv,payload:box.payload}).catch(()=>undefined);
        })]);
        if(!owner||!current()||!active())throw Error();
        const retained=[owner,...viewers.filter(v=>v!==undefined).filter(v=>v.peer.connected&&v.member.activeSocketId===v.peer.id)];
        let discarded=false;
        for(const member of participants)if(!retained.some(v=>v.member===member)){
          if(offered.has(member))discarded=true;
          remove(member,retry);
        }
        // Never commit a candidate already delivered to a session we just dropped.
        if(discarded)throw Error();
        room.keyCheck=plan.check;
        store.replaceEncryptedEnvelope(plan.stream);
        room.rotation=undefined;
        for(const entry of retained){
          pendingRounds.set(entry.member,round);
          entry.peer.emit('keys:commit',{round,token:entry.token,stream:plan.stream,canScreenShare:entry.member.canScreenShare});
        }
        state(room);
      }catch{
        if(!current())return;
        room.rotation='failed';
        io.to(room.code).emit('keys:failed');
      }
    }
    socket.on('host:rotate_keys',()=>void rotate());
    socket.on('host:kick_member', p => {
      if (!host || !active() || room.rotation) return;
      const viewer = [...room.sessions.values()].find(s => s.userId === p?.userId);
      if (viewer && viewer !== room.host) {
        remove(viewer);
        if(socket.handshake.auth.rotation===1)void rotate();
      }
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
      if (store.updateAvatar(userId,p)) members(room);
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
      samples.delete(session);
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

async function startCoordinator(){
  const host = process.env.LAB_HOST || '127.0.0.1';
  const access = process.env.LAB_ACCESS || '';
  if (host !== '127.0.0.1' && access.length < 20) throw Error('Missing LAB_ACCESS');
  const env = process.env;
  const media = env.LAB_LIVEKIT_URL ? labMedia(env.LAB_LIVEKIT_URL,env.LIVEKIT_INTERNAL_HOST || '',
    env.LIVEKIT_API_KEY || '',env.LIVEKIT_API_SECRET || '') : undefined;
  if(env.LAB_PASSKEY_ORIGIN&& !env.LAB_PASSKEY_ORIGIN.startsWith('https://')&&host!=='127.0.0.1')
    throw Error('Public passkey endpoints require HTTPS');
  const accountMail=env.LAB_MAIL_PROVIDER==='managed'
    ? (await import('./managedMail.js')).managedMail(env)
    : env.LAB_MAIL_PROVIDER?(await import('./directMail.js')).directMail(env):undefined;
  if(!['0','1'].includes(env.LAB_PRIVATE_CHAT??'0'))throw Error('Invalid LAB_PRIVATE_CHAT');
  const app = await createCoordinator({
    friendsMode:(env.LAB_FRIENDS??'off') as FriendsMode,privateChat:env.LAB_PRIVATE_CHAT==='1',
    managementSocket:process.platform==='linux'&&env.LAB_MAIL_PROVIDER==='managed'&&existsSync('/app/.room-admin-enabled')?'\0syncstage-room-control':'',
    accountMail,passkeyOrigin:env.LAB_PASSKEY_ORIGIN,media,webRoot:process.env.SYNCSTAGE_LAB_WEB_ROOT,access,
    accountMode:(env.LAB_ACCOUNTS || 'off') as AccountMode,accountLimit:Number(env.LAB_ACCOUNT_LIMIT || 1000),
    accountProxy:env.LAB_ACCOUNT_PROXY==='1',deviceDb:env.LAB_DEVICE_DB, limit:access ? 4 : 64,
    capacity:access ? (env.LAB_ROOM_CAPACITY === '7' ? 7 : 6) : TOTAL_THEATER_SEATS});
  await app.listen({host,port: Number(process.env.PORT || 3407)});
  console.log('SyncStage room service ready');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  startCoordinator().catch(()=>{
    console.error('Room coordinator startup failed. Check configuration, storage and listener.');
    process.exit(1);
  });
}
