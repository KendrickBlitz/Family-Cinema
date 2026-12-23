import {randomBytes} from 'node:crypto';
import type {FastifyInstance, FastifyRequest} from 'fastify';
import type {Server,Socket} from 'socket.io';
import {STARTER_SOUNDS,type SoundItem} from './soundboard.js';
import type {ApprovedSession,SoundCategory} from './types.js';
import type {TheaterRoomStore} from './roomStore.js';

const MiB=1024*1024;
const builtin=STARTER_SOUNDS.map(({id,name,emoji,category}):SoundItem=>({
  id,name,emoji,category,builtin:true,url:'/uploads/sounds/'+id+'.mp3'
}));
const categories=new Set(['meme','cheer','boo','custom','bgm']);
const prefix=Buffer.from('SS3DE2E1');
type Room={code:string;host:ApprovedSession;state:TheaterRoomStore;sessions:Map<string,ApprovedSession>};
type Bank=Map<string,{item:SoundItem; bytes:Buffer}>;

// Use the existing /api/sounds proxy path. A ticket never goes in the URL.
// Binary transfers stay off the room's latency-sensitive Socket.IO channel.
const UPLOAD_TIMEOUT_MS=20_000;
const MAX_PENDING_GLOBAL=4;

export function labSounds(app:FastifyInstance,io:Server,rooms:Map<string,Room>){
  const banks=new Map<Room,Bank>();
  const pendingByRoom=new Map<Room,number>();
  const pendingByUser=new Set<ApprovedSession>();
  let pendingTotal=0;
  const nextUpload=new WeakMap<ApprovedSession,number>();
  const nextPlay=new WeakMap<ApprovedSession,number>();
  const nextMusic=new WeakMap<Room,number>();
  const nextEffect=new WeakMap<Room,number>();
  function auth(req:FastifyRequest){
    const token=/^Bearer ([\w-]{43})$/.exec(req.headers.authorization||'')?.[1];
    if(!token)return;
    for(const room of rooms.values()){
      const user=room.sessions.get(token);
      if(user?.activeSocketId)return {room,user};
    }
  }
  function list(room:Room){
    return {sounds:[...builtin,...Array.from(banks.get(room)?.values()||[],v=>v.item)]};
  }
  function publish(room:Room){io.to(room.code).emit('sound:catalog_updated',list(room))}
  function bytes(bank?:Bank){
    let n=0;
    if(bank)for(const v of bank.values())n+=v.bytes.length;
    return n;
  }
  function full(room:Room,n:number){
    const bank=banks.get(room);
    let total=0;
    for(const b of banks.values())total+=bytes(b);
    return (bank?.size??0)>=32||bytes(bank)+n>24*MiB||total+n>96*MiB;
  }
  function music(room:Room,item?:SoundItem){
    room.state.setBgm(item?{soundId:item.id,name:item.name,url:item.url,encrypted:true,
      encryptedMeta:item.encryptedMeta,startedAt:Date.now()+700,isPlaying:true}:null);
    io.to(room.code).emit('room:state',room.state.getSnapshot());
  }
  app.get<{Querystring:{id?:string}}>('/api/sounds',async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const ticket=auth(req);
    if(!ticket)return reply.code(401).send({error:'请先进入房间'});
    if(req.query.id===undefined)return list(ticket.room);
    const entry=banks.get(ticket.room)?.get(req.query.id);
    if(!entry)return reply.code(404).send({error:'音频已移除'});
    return reply.header('X-Content-Type-Options','nosniff').type('application/octet-stream').send(entry.bytes);
  });
  app.delete<{Querystring:{id:string}}>('/api/sounds',async(req,reply)=>{
    const ticket=auth(req);
    if(!ticket)return reply.code(401).send({error:'请先进入房间'});
    const {room,user}=ticket;
    const bank=banks.get(room),entry=bank?.get(req.query.id);
    if(!bank||!entry)return reply.code(404).send({error:'音频不存在或属于内置音效'});
    if(user!==room.host&&entry.item.uploadedByUserId!==user.userId)
      return reply.code(403).send({error:'只能移除自己上传的音频'});
    bank.delete(entry.item.id);
    if(room.state.getSnapshot().bgmTrack?.soundId===entry.item.id)music(room);
    publish(room);
    return {ok:true};
  });

  app.addContentTypeParser('application/octet-stream',{parseAs:'buffer'},(_req,body,done)=>done(null,body));
  app.post<{Body:Buffer; Querystring:{category:string}}>('/api/sounds',{
    bodyLimit:8*MiB+36,
    onRequest:async(req,reply)=>{
      const ticket=auth(req);
      if(!ticket)return reply.code(401).send({error:'请先进入房间'});
      const {room,user}=ticket;
      if(user!==room.host&&room.state.getSnapshot().propsMuted)
        return reply.code(403).send({error:'房主已暂停道具'});
      const n=Number(req.headers['content-length']);
      const meta=req.headers['x-sound-meta'];
      if(!categories.has(req.query.category)||req.headers['content-type']!=='application/octet-stream'||
         typeof meta!=='string'||meta.length>1024||!/^e2ee:v1:[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]{22,}={0,2}$/.test(meta))
        return reply.code(400).send({error:'缺少加密音频信息'});
      if(!Number.isSafeInteger(n)||n<=36||n>(req.query.category==='bgm'?8:2)*MiB+36)
        return reply.code(413).send({error:'音效上限 2 MiB，歌曲上限 8 MiB'});
      const isHost=user===room.host;
      const roomPending=pendingByRoom.get(room)??0;
      const roomCap=isHost?2:1;
      if(pendingByUser.has(user)||roomPending>=roomCap||pendingTotal>=MAX_PENDING_GLOBAL||Date.now()<(nextUpload.get(user)??0))
        return reply.code(429).send({error:'上传繁忙，请稍后重试'});
      if(full(room,n))return reply.code(409).send({error:'音频空间已满，请先移除旧音频'});
      pendingByUser.add(user);
      pendingByRoom.set(room,roomPending+1);
      pendingTotal++;
      nextUpload.set(user,Date.now()+1000);
      let released=false;
      const release=()=>{
        if(released)return;
        released=true;
        clearTimeout(timer);
        pendingByUser.delete(user);
        const left=(pendingByRoom.get(room)??1)-1;
        if(left<=0)pendingByRoom.delete(room);
        else pendingByRoom.set(room,left);
        pendingTotal=Math.max(0,pendingTotal-1);
        reply.raw.off('finish',release);
        reply.raw.off('close',release);
      };
      const timer=setTimeout(()=>{
        release();
        if(!reply.raw.headersSent&&!reply.raw.writableEnded){
          reply.raw.writeHead(408,{'content-type':'application/json; charset=utf-8'});
          reply.raw.end(JSON.stringify({error:'上传超时，请重试'}));
        }
        if(!req.raw.destroyed)req.raw.destroy(new Error('sound upload timeout'));
      },UPLOAD_TIMEOUT_MS);
      timer.unref?.();
      reply.raw.once('finish',release).once('close',release);
    }
  },async(req,reply)=>{
    const ticket=auth(req);
    if(!ticket)return reply.code(401).send({error:'连接已失效'});
    const {room,user}=ticket;
    if(user!==room.host&&room.state.getSnapshot().propsMuted)
      return reply.code(403).send({error:'房主已暂停道具'});
    if(!Buffer.isBuffer(req.body)||req.body.length<=36||!req.body.subarray(0,prefix.length).equals(prefix))
      return reply.code(400).send({error:'请上传加密音频'});
    if(full(room,req.body.length))return reply.code(409).send({error:'音频空间已满'});
    const id=randomBytes(16).toString('hex');
    const item:SoundItem={id,url:'/api/sounds?id='+id,category:req.query.category as SoundCategory,
      name:'加密音频',emoji:'🔊',encrypted:true,encryptedMeta:req.headers['x-sound-meta'] as string,
      uploadedBy:user.nickname,uploadedByUserId:user.userId};
    const bank=banks.get(room)??new Map();
    bank.set(id,{item,bytes:req.body});
    banks.set(room,bank);
    publish(room);
    return {sound:item};
  });
  function connect(room:Room,user:ApprovedSession,socket:Socket,active:()=>boolean){
    socket.emit('sound:catalog_updated',list(room));
    socket.on('sound:trigger',p=>{
      if(!active()||typeof p?.soundId!=='string')return;
      const now=Date.now(),snapshot=room.state.getSnapshot();
      if((user!==room.host&&snapshot.propsMuted)||now<(nextPlay.get(user)??0)||now<(nextEffect.get(room)??0))return;
      const item=builtin.find(s=>s.id===p.soundId)??banks.get(room)?.get(p.soundId)?.item;
      if(!item||item.category==='bgm')return;
      nextPlay.set(user,now+800);
      nextEffect.set(room,now+250);
      io.to(room.code).emit('sound:play',{...item,soundId:item.id,triggeredBy:user.nickname,
        seatId:snapshot.members.find(m=>m.userId===user.userId)?.seatId??null,serverStartTime:now+(item.builtin?200:450)});
    });
    socket.on('bgm:set',p=>{
      if(!active()||user!==room.host)return;
      if(p?.soundId===null){music(room);return}
      const item=banks.get(room)?.get(p?.soundId)?.item;
      if(item?.category!=='bgm'||Date.now()<(nextMusic.get(room)??0))return;
      nextMusic.set(room,Date.now()+1000);
      music(room,item);
    });
  }
  return {connect,clear:(room:Room)=>banks.delete(room)};
}
