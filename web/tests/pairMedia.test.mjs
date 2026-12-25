import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { registerHooks } from 'node:module';
import { setImmediate as drain } from 'node:timers/promises';
import { nackTopic,patchTopic } from '../src/utils/screenRepair.ts';
import { RoomEvent, Track } from 'livekit-client';
import { decryptJsonPayload, encryptJsonPayload } from '../src/utils/e2eeCrypto.ts';

const resolver = registerHooks({resolve(name,context,next) {
  return next(['./hdrSession','./videoProfiles','./hdrDecode','../hooks/useHdr','../utils/hdrOutput','./textureTransport','./reconstruction','./cinemaVideoTexture','./smartCodec','./e2eeCrypto','./pairMedia','./videoTree','./screenPlayout','./screenRepair','./screenRecovery'].includes(name) ? name+'.ts' : name,context);
},load(url,context,next) {
  if (!url.endsWith('/webcodecsScreen.ts')) return next(url,context);
  const source=ts.transpileModule(readFileSync(new URL(url),'utf8'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext},
  }).outputText;
  return {format:'module',source,shortCircuit:true};
}});
const {PairMedia,publishMedia,unpublishMedia,DecodeStall} = await import('../src/utils/pairMedia.ts');
const {config,decoderSupported,efficientReceiveMask,publishFrame, receiveScreen, endStream, VIDEO_TOPIC, ScreenDecoder} = await import('../src/utils/webcodecsScreen.ts');
const {HdrDecode}=await import('../src/utils/hdrDecode.ts');
resolver.deregister();

test('a static share stays direct, only sustained input without decoding triggers fallback',()=>{
  const watch=new DecodeStall();
  let now=0;
  const sample=(received,decoded,dropped=0,ssrc=1)=>watch.sample([
    {type:'inbound-rtp',ssrc,framesReceived:received,framesDecoded:decoded,framesDropped:dropped}
  ],now+=1000);
  for(let i=0;i<20;i++)assert.equal(sample(10,10),false);
  for(let i=1;i<=6;i++)assert.equal(sample(10+i,10),false);
  assert.equal(sample(17,17),false);
  for(let i=1;i<=7;i++)assert.equal(sample(17,17,i),false);
  assert.equal(sample(17,17,8),true);
  assert.equal(sample(1,0,0,2),false);
  for(let i=2;i<=8;i++)assert.equal(sample(i,0,0,2),false);
  assert.equal(sample(9,0,0,2),true);
  assert.equal(watch.sample([],now+=1000),false);
});

test('silent audio with live heartbeat stays direct, connection failure still falls back',t=>{
  const {pair,join}=setup(t);
  join();
  const link=pair.links.get('b');
  link.path='direct';
  link.peer=link.member;
  link.pc={connectionState:'connected',close(){}};
  link.remoteMask=1;
  link.slots=[{receiver:{track:{},getSynchronizationSources:()=>[]}}];
  link.lastSeen=performance.now();
  for(let i=0;i<20;i++)link.tick();
  assert.equal(link.path,'direct');
  link.pc.connectionState='failed';
  link.tick();
  assert.equal(link.path,'relay');
});

test('software AV1 is local to its profile and does not promise hardware 60 fps',async t=>{
  const saved=globalThis.VideoDecoder;
  t.after(()=>{globalThis.VideoDecoder=saved});
  globalThis.VideoDecoder={isConfigSupported:async c=>({
    supported:c.codec.startsWith('av01')&&c.hardwareAcceleration==='prefer-software'
  })};
  assert.ok(await decoderSupported('av1',1280,720,true));
  assert.equal(config('av1',1280,720,true).hardwareAcceleration,'prefer-software');
  assert.equal(config('av1',1280,720,false).hardwareAcceleration,'prefer-hardware');
  assert.equal(await efficientReceiveMask(),0);
  assert.equal(await decoderSupported('h265',1280,720,true),false);
});

test('native HDR waits for a key and returns unread packets once on overload',async t=>{
  const mem=new ArrayBuffer(16+2*1024*1024+3*128*128);
  let closed=0,release;
  const failed=[];
  globalThis.window={setTimeout,syncstageDesktop:{openHdrDecoder:()=>({
    ready:Promise.resolve(mem),frame:()=>new Promise(resolve=>release=resolve),close:()=>closed++
  })}};
  t.after(()=>{delete globalThis.window});
  const decoder=new HdrDecode();
  decoder.open(128,128,'h265',()=>assert.fail('stale result'),q=>failed.push(q.map(f=>f.frameId)));
  const packet=id=>({frameId:id,keyframe:id===1,bytes:new Uint8Array([id])});
  assert.equal(decoder.accept(packet(1)),false);
  await drain();
  assert.equal(decoder.accept(packet(2)),false);
  for(let i=1;i<=5;i++)assert.ok(decoder.accept(packet(i)));
  assert.equal(new Uint8Array(mem)[16],1);
  assert.equal(closed,1);
  assert.deepEqual(failed,[[1,2,3,4,5]]);
  release();await drain();
  assert.equal(failed.length,1);
});

test('a missing or truncated mapping keeps the WebCodecs decoder in charge',async t=>{
  let closed=0,failed=0;
  globalThis.window={setTimeout,syncstageDesktop:{openHdrDecoder:()=>({
    ready:Promise.resolve(new ArrayBuffer(4)),close:()=>closed++
  })}};
  t.after(()=>{delete globalThis.window});
  const decoder=new HdrDecode();
  decoder.open(128,128,'av1',()=>assert.fail(),q=>{assert.equal(q.length,0);failed++});
  await drain();
  assert.equal(decoder.accept({keyframe:true}),false);
  assert.equal(closed,1);
  assert.equal(failed,1);
});

test('direct compatibility requests only come from the current watching link',t=>{
  const {pair,join,peer}=setup(t);
  join();
  const link=pair.links.get('b'),received=[],sent=[];
  link.path='direct';
  link.control={readyState:'open',bufferedAmount:0,send:p=>sent.push(p)};
  pair.onAvcFallback=(...v)=>received.push(v);
  assert.equal(pair.requestAvc('b',4321,'h265'),true);
  link.callbacks.control('avcFallback:4321:h264');
  link.callbacks.control('avcFallback:4321:av1:x');
  link.callbacks.control(sent[0]);
  pair.setInterest(peer,false,true);
  link.callbacks.control(sent[0]);
  assert.deepEqual(received,[['b',4321,'h265']]);
});

test('an asynchronous WebCodecs failure tries D3D11VA, then exhausts the profile once',async t=>{
  let crash,opened=0,recover=0;
  const exhausted=[];
  globalThis.window={setTimeout,syncstageDesktop:{openD3dDecoder(){
    opened++;return {ready:Promise.reject(Error('missing worker')),close(){}};
  }}};
  globalThis.document={createElement:()=>({getContext:()=>({})})};
  globalThis.VideoFrame=class {};
  globalThis.EncodedVideoChunk=class {};
  globalThis.VideoDecoder=class {
    static async isConfigSupported(){return {supported:true}}
    constructor(opts){crash=opts.error}
    configure(){}decode(){}close(){}
  };
  const d=new ScreenDecoder(assert.fail,()=>recover++,false,(...v)=>exhausted.push(v));
  t.after(()=>{d.reset();for(const k of ['document','window','VideoFrame','EncodedVideoChunk','VideoDecoder'])delete globalThis[k]});
  const frame={bytes:new Uint8Array(10),frameId:1,keyframe:true,width:1920,height:1080,timestampUs:10000};
  assert.equal(await d.prepare('h265',1920,1080),true);
  d.push('h265',frame);
  crash();crash();
  assert.equal(recover,1);
  d.push('h265',frame);
  await drain();
  d.push('h265',frame);
  assert.equal(opened,1);
  assert.deepEqual(exhausted,[['h265',1920,1080]]);
  assert.equal(await d.prepare('h265',1920,1080),false);
  d.clearRoutes();
  assert.equal(await d.prepare('h265',1920,1080),true);
});

function setup(t,syncPlayout=false,enabled=true,treeRole) {
  const calls=[], signals=[], paths=[], room=new EventEmitter();
  const peer={identity:'b',sid:'remoteSession',trackPublications:new Map()};
  room.state='connected';
  room.remoteParticipants=new Map();
  room.localParticipant={
    identity:'a',sid:'localSession',
    setTrackSubscriptionPermissions(all,allowed){
      assert.equal(all,false);
      this.allowed=allowed.map(entry=>entry.participantIdentity);
    },
    publishTrack:async (track,opts)=>{calls.push(['publish',track.id,opts.source]);},
    unpublishTrack:async (track,stop)=>{calls.push(['unpublish',track.id,stop]);},
    publishData:async (packet,opts)=>signals.push({packet,opts}),
  };
  const timers=new Map();
  let counter=0;
  globalThis.window={
    setTimeout(fn,ms){timers.set(++counter,{fn,ms});return counter;},
    setInterval(){return undefined},
  };
  const pair=new PairMedia(room,'passphrase','example.invalid',{
    treeRole,syncPlayout,path:v=>paths.push(v),receive:()=>{},speakers:()=>{},localSpeaking:()=>false,error:assert.fail,allowScreen:()=>false,
  },enabled);
  t.after(()=>{pair.dispose();delete globalThis.window});
  const join=(who=peer)=>{
    room.remoteParticipants.set(who.identity,who);
    room.emit(RoomEvent.ParticipantConnected,who);
  };
  const leave=(who=peer)=>{
    room.remoteParticipants.delete(who.identity);
    room.emit(RoomEvent.ParticipantDisconnected,who);
  };
  const mic={id:'mic',readyState:'live'};
  const publish=()=>publishMedia(room,mic,{source:Track.Source.Microphone});
  return {room,peer,pair,signals,paths,calls,timers,join,leave,publish,mic};
}

test('no RTP publication while alone or checking, timeout switches the same capture once',async t=>{
  const {pair,join,publish,paths,calls,timers,room,mic}=setup(t);
  await publish();
  join();
  assert.deepEqual(calls,[]);
  const [{fn,ms}]=timers.values();
  assert.equal(ms,5500);
  fn();pair.links.get('b').fallback();
  await drain();
  assert.deepEqual(paths,['waiting','checking','relay']);
  assert.deepEqual(calls,[['publish','mic',Track.Source.Microphone]]);
  await unpublishMedia(room,mic,false);
  assert.deepEqual(calls.at(-1),['unpublish','mic',false]);
});

test('a failed pair adds one shared relay without changing other peers or their subscriptions',async t=>{
  const {pair,room,join,leave,publish,calls}=setup(t);
  const publication=()=>({isDesired:false,setSubscribed(want){this.isDesired=want;}});
  const viewer=id=>({identity:id,sid:'session-'+id,trackPublications:new Map([['mic',publication()]])});
  const c=viewer('c'),d=viewer('d');
  join();join(c);join(d);
  const direct=pair.links.get('b');
  direct.path='direct';
  const sender={getParameters:()=>({encodings:[]}),replaceTrack:async track=>{sender.track=track;}};
  direct.slots=[{sender}];
  await publish();
  assert.equal(calls.length,0);
  pair.links.get('c').fallback();
  await drain();
  assert.equal(pair.path,'mixed');
  assert.equal(direct.path,'direct');
  assert.equal(sender.track.id,'mic');
  assert.deepEqual(room.localParticipant.allowed,['c']);
  assert.equal(c.trackPublications.get('mic').isDesired,true);
  assert.equal(d.trackPublications.get('mic').isDesired,false);
  pair.links.get('d').fallback();
  await drain();
  assert.deepEqual(room.localParticipant.allowed,['c','d']);
  assert.deepEqual(calls,[['publish','mic',Track.Source.Microphone]]);
  leave(c);await drain();
  assert.equal(calls.length,1);
  leave(d);await drain();
  assert.equal(pair.path,'direct');
  assert.deepEqual(calls.at(-1),['unpublish','mic',false]);
  assert.equal(sender.track.id,'mic');
  assert.equal(pair.links.get('b'),direct);
});

test('an old peer session or a different sender cannot change the current route',async t=>{
  const {pair,room,peer,join,signals}=setup(t);
  join();
  const packet=async from=>new TextEncoder().encode(await encryptJsonPayload('passphrase',{type:'relay',from,to:'localSession'}));
  const inject=(msg,who)=>room.emit(RoomEvent.DataReceived,msg,who,undefined,'syncstage.mesh.v2');
  inject(await packet('oldSession'),peer);
  const valid=await packet(peer.sid);
  inject(valid,{...peer});
  await pair.links.get('b').receiving;
  assert.equal(pair.path,'checking');
  inject(valid,peer);await pair.links.get('b').receiving;
  assert.equal(pair.path,'relay');
  const first=signals[0];
  assert.deepEqual(first.opts.destinationIdentities,['b']);
  const invitation=await decryptJsonPayload('passphrase',new TextDecoder().decode(first.packet));
  assert.equal(invitation.type,'hello');
  assert.equal(invitation.to,peer.sid);
  assert.equal(invitation.sdp,undefined);
});

test('a congested native channel falls back once and relays all five keyframe fragments',async t=>{
  const {room,pair,signals,join}=setup(t);
  join();
  const sent=[];
  const link=pair.links.get('b');
  link.path='direct';
  link.frames={readyState:'open',bufferedAmount:0,send:packet=>sent.push(packet)};
  const bytes=crypto.getRandomValues(new Uint8Array(60104));
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const frame={bytes,frameId:42,width:1280,height:720,timestampUs:120000,keyframe:true};
  await publishFrame(room,1,'h265',frame,key,()=>true,true);
  assert.equal(sent.length,5);
  assert.equal(signals.filter(s=>s.opts.topic===VIDEO_TOPIC).length,0);
  link.frames.bufferedAmount=3*1024*1024;
  await publishFrame(room,1,'h265',frame,key,()=>true,true);
  assert.equal(pair.path,'relay');
  const relay=signals.filter(s=>s.opts.topic===VIDEO_TOPIC);
  assert.equal(relay.length,5);
  assert(relay.every(s=>s.opts.destinationIdentities.join() === 'b'));
  assert.equal(sent.length,5);
  assert(relay.every(s=>s.opts.topic===VIDEO_TOPIC && s.opts.reliable));
  const joined=Buffer.concat(relay.map(s=>s.packet.slice(28)));
  const decoded=await crypto.subtle.decrypt({name:'AES-GCM',iv:joined.subarray(0,12),
    additionalData:relay[0].packet.slice(0,28)},key,joined.subarray(12));
  assert.deepEqual(new Uint8Array(decoded),bytes);
});

test('native fragments are sent directly and addressed to relay-only recipients in one publication',async t=>{
  const {pair,join,signals,leave}=setup(t);
  const c={identity:'c',sid:'session-c',trackPublications:new Map()};
  const d={identity:'d',sid:'session-d',trackPublications:new Map()};
  join();join(c);join(d);
  const direct=pair.links.get('b');
  const sent=[];
  direct.path='direct';
  direct.frames={readyState:'open',bufferedAmount:0,send:packet=>sent.push(packet)};
  pair.links.get('c').fallback();
  pair.links.get('d').fallback();
  const frame={bytes:new Uint8Array(13000),frameId:2,width:1280,height:720,timestampUs:120000,keyframe:true};
  const publish=()=>publishFrame(pair.room,1,'av1',frame,undefined,()=>true,true);
  const video=()=>signals.filter(s=>s.opts.topic===VIDEO_TOPIC);
  await publish();
  assert.equal(sent.length,2);
  assert.equal(video().length,2);
  for (const [i,s] of video().entries()) {
    assert.deepEqual(s.opts.destinationIdentities,['c','d']);
    assert.equal(s.packet,sent[i]);
  }
  leave(c);leave(d);
  await publish();
  assert.equal(sent.length,4);
  assert.equal(video().length,2,'no broadcast on an empty relay list');
});

test('only relay peers are subscribed, including tracks published after the decision',async t=>{
  const {room,pair,join,peer}=setup(t);
  const third={identity:'c',sid:'session-c',trackPublications:new Map()};
  join();join(third);
  pair.links.get('b').path='direct';
  pair.links.get('c').fallback();
  const changes=[];
  room.emit(RoomEvent.TrackPublished,{isDesired:true,setSubscribed:want=>changes.push(want)},peer);
  room.emit(RoomEvent.TrackPublished,{isDesired:false,setSubscribed:want=>changes.push(want)},third);
  assert.deepEqual(changes,[false,true]);
  assert.equal(pair.isRelay({...third}),false);
  assert.equal(pair.isRelay(third),true);
});

test('wait for the video channel even if control has already received a heartbeat',async t=>{
  const {pair,join,room}=setup(t);
  const channels=[];
  globalThis.RTCRtpReceiver={getCapabilities:()=>({codecs:[]})};
  globalThis.RTCPeerConnection=class {
    createDataChannel() {
      const channel={readyState:'connecting',send:()=>{}};
      channels.push(channel);
      return channel;
    }
    close(){}
  };
  t.after(()=>{delete globalThis.RTCRtpReceiver;delete globalThis.RTCPeerConnection;});
  join();
  const link=pair.links.get('b');
  const pc=link.createConnection(false);
  pc.signalingState='have-local-offer';
  link.slots=[0,1,2].map(()=>({currentDirection:'sendrecv',sender:{}}));
  const [control,video]=channels;
  control.readyState='open';control.onopen();control.onmessage({data:'0'});
  assert.equal(pair.path,'checking');
  video.readyState='open';video.onopen();
  assert.equal(pair.path,'checking','SCTP can become ready before the SDP answer is committed');
  pc.signalingState='stable';
  pc.onsignalingstatechange();
  assert.equal(pair.path,'direct');
  room.emit(RoomEvent.Reconnecting);
  room.emit(RoomEvent.Reconnected);
  assert.equal(pair.path,'direct','a signaling hiccup must not downgrade a live peer');
});

test('stopped tracks cannot be resurrected by fallback or late events',async t=>{
  const {room,join,peer,publish,pair,mic,calls}=setup(t);
  join();await publish();
  await unpublishMedia(room,mic,false);
  pair.links.get('b').fallback();await drain();
  pair.dispose();
  room.emit(RoomEvent.ParticipantConnected,peer);
  assert.equal(room.listenerCount(RoomEvent.DataReceived),0);
  assert.deepEqual(calls,[]);
});


test('slow SFU publishing cannot stall the direct video path or flush stale deltas',async t=>{
  const {room,pair,join}=setup(t,true);
  join();
  const direct=pair.links.get('b');
  direct.path='direct';
  const ids=[],server=[];
  direct.frames={readyState:'open',bufferedAmount:0,send:p=>ids.push(new DataView(p.buffer).getUint32(4))};
  join({identity:'c',sid:'third',trackPublications:new Map()});
  pair.links.get('c').fallback();
  let resume,requested=0;
  pair.onRouteReady=()=>requested++;
  room.localParticipant.publishData=async(p,options)=>{
    if(options.topic!==VIDEO_TOPIC)return;
    assert.deepEqual(options.destinationIdentities,['c']);
    server.push(new DataView(p.buffer).getUint32(4));
    if(server.length===1)await new Promise(resolve=>resume=resolve);
  };
  for(let i=0;i<65;i++){
    await publishFrame(room,1,'av1',{bytes:new Uint8Array(8000),frameId:i,width:1920,height:1080,
      timestampUs:i*16000,keyframe:i%60===0},undefined,()=>true,true);
  }
  assert.equal(ids.length,65);
  assert.deepEqual(server,[0]);
  assert.equal(requested,1);
  resume();await drain();
  assert.deepEqual(server,[0,60,61,62,63,64]);
});

test('household SFU uses reliable fragments for key and delta, including encrypted screens', async () => {
  const sent = [];
  const room = {localParticipant: {publishData: async (packet, opts) => sent.push({packet,opts})}};
  const key = await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  for (const codec of ['h265','av1']) {
    for (const keyframe of [true,false]) {
      sent.length = 0;
      const bytes = crypto.getRandomValues(new Uint8Array(60104));
      const frame = {bytes,frameId:42,width:1920,height:1080,timestampUs:120000,keyframe};
      await publishFrame(room,7,codec,frame,key,()=>true);
      assert.equal(sent.length,5);
      for(const [i,{packet,opts}] of sent.entries()){
        assert.equal(opts.reliable,true);
        assert.equal(opts.topic,VIDEO_TOPIC);
        assert.equal(new DataView(packet.buffer).getUint16(8),i);
        assert.ok(packet.length<=12*1024);
      }
      const data=Buffer.concat(sent.map(({packet})=>packet.subarray(28)));
      const plain=await crypto.subtle.decrypt({
        name:'AES-GCM',iv:data.subarray(0,12),additionalData:sent[0].packet.subarray(0,28),
      },key,data.subarray(12));
      assert.deepEqual(new Uint8Array(plain),bytes);
    }
  }
});

test('SFU receiver orders fragmented pictures, rejects other senders and cancels buffered output on stop', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:5000});
  t.mock.method(performance,'now',()=>Date.now());
  const decoded=[], replies=[], packets=[];
  const room = new EventEmitter();
  room.state = 'connected';
  room.localParticipant = {
    identity:'viewer',
    publishData: async (packet,opts) => replies.push({packet,opts}),
  };
  const source = {localParticipant:{publishData:async packet=>packets.push(packet)}};
  const peer = {identity:'host'};
  globalThis.window = {setInterval(){}};
  globalThis.document = {createElement:()=>({getContext:()=>({})})};
  globalThis.EncodedVideoChunk = class {constructor(opts){Object.assign(this,opts)}};
  globalThis.VideoDecoder = class {
    static async isConfigSupported(){return {supported:true}}
    configure(){}
    decode(chunk){decoded.push(chunk.timestamp)}
    close(){}
  };
  const stop = receiveScreen(room,'',()=>peer.identity,()=>{}, assert.fail);
  t.after(()=>{
    stop();
    for (const k of ['window','document','EncodedVideoChunk','VideoDecoder']) delete globalThis[k];
  });
  async function send(id, sender=peer) {
    packets.length=0;
    await publishFrame(source,11,'av1',{bytes:new Uint8Array(15000),frameId:id,width:1920,height:1080,
      timestampUs:id*16000,keyframe:id===1},undefined,()=>true);
    for(const packet of packets.reverse()) room.emit(RoomEvent.DataReceived,packet,sender,undefined,VIDEO_TOPIC);
    await drain();
  }
  await send(1,{identity:'stranger'});
  assert.deepEqual(decoded,[]);
  await send(1);
  assert.deepEqual(decoded,[16000]);
  assert.equal(replies.length,1);
  assert.deepEqual(replies[0].opts.destinationIdentities,['host']);
  t.mock.timers.tick(36);
  await send(3);
  await send(2);
  await send(3);
  assert.deepEqual(decoded,[16000,32000]);
  t.mock.timers.tick(17);
  assert.deepEqual(decoded,[16000,32000,48000]);
  await send(4);
  await endStream(source,11);
  room.emit(RoomEvent.DataReceived,packets.at(-1),peer,undefined,'syncstage-webcodecs-end');
  t.mock.timers.tick(200);
  await send(1);
  assert.deepEqual(decoded,[16000,32000,48000]);
});

test('a viewer filter is applied to every fragment and an empty audience never broadcasts',async()=>{
  const sent = [];
  const room = {localParticipant:{publishData:async (_,opts)=>sent.push(opts.destinationIdentities)}};
  const frame = {bytes:new Uint8Array(26000),frameId:1,width:1920,height:1080,timestampUs:1234,keyframe:true};
  for (const codec of ['h265','av1']) {
    sent.length=0;
    await publishFrame(room,1,codec,frame,undefined,()=>true,false,[]);
    assert.deepEqual(sent,[]);
    await publishFrame(room,1,codec,frame,undefined,()=>true,false,['watcher']);
    assert.deepEqual(sent,[['watcher'],['watcher'],['watcher']]);
  }
});

test('watch changes never detach the mic and keep screen audio only on request',async t=>{
  const {pair,peer,join,room,publish,mic}=setup(t);
  join();
  const direct=pair.links.get('b');
  direct.path='direct';
  const changes=[];
  direct.slots=[0,1,2].map(i=>({sender:{
    getParameters:()=>({encodings:[]}),
    async replaceTrack(track){this.track=track;changes.push([i,track?.id])}
  }}));
  const tracks=()=>direct.slots.map(s=>s.sender.track);
  const video={id:'v'},audio={id:'a'};
  await publish();
  await publishMedia(room,video,{source:Track.Source.ScreenShare});
  await publishMedia(room,audio,{source:Track.Source.ScreenShareAudio});
  pair.setInterest(peer,false,true);
  await drain();
  assert.deepEqual(tracks(),[mic,null,audio]);
  pair.setInterest(peer,false,false);
  await drain();
  assert.deepEqual(tracks(),[mic,null,null]);
  pair.setInterest(peer,true,true);
  await drain();
  assert.deepEqual(tracks(),[mic,video,audio]);
  assert.deepEqual(changes.filter(([i])=>i===0),[[0,'mic']]);
});

test('inactive direct and SFU viewers are skipped independently, a forwarding branch still receives',t=>{
  const {pair,peer,join}=setup(t);
  const c={identity:'c',sid:'C',trackPublications:new Map()};
  join();join(c);
  const direct=pair.links.get('b'),sent=[];
  direct.path='direct';
  direct.frames={readyState:'open',bufferedAmount:0,send:p=>sent.push(p)};
  pair.links.get('c').fallback();
  const p=new Uint8Array(100);
  pair.setInterest(peer,false,false);
  assert.deepEqual(pair.sendFrame(p),['c']);
  assert.equal(sent.length,0);
  pair.setInterest(c,false,true);
  pair.setInterest({...peer},true,true);
  assert.deepEqual(pair.sendFrame(p),[]);
  assert.equal(sent.length,0);
  pair.tree={feedsChildren:id=>id===peer.sid,usesServer:()=>false,warming:()=>false,sync(){}};
  assert.deepEqual(pair.sendFrame(p),[]);
  assert.deepEqual(sent,[p]);
});


test('one spike, missing stats and an equally slow relay do not switch a healthy pair',t=>{
  const {pair,join}=setup(t);
  join();
  const link=pair.links.get('b');
  link.path='direct';
  const sample=(rtt,loss=0,server=8)=>pair.observeRoutes({b:{rtt,loss}},server);
  sample(440);sample(450);pair.observeRoutes({});
  sample(400);sample(390);sample(390,0,300);sample(15);
  assert.equal(link.path,'direct');
  sample(8,18);sample(8,17);
  assert.equal(link.path,'direct');
  sample(8,18);
  assert.equal(link.path,'relay');
});

test('a timed out probe keeps the relay live and backs off without republishing',async t=>{
  const {pair,join,publish,calls,timers,peer}=setup(t);
  join();
  const link=pair.links.get('b');
  link.compatible=true;
  link.path='direct';
  for(let n=0;n<3;n++)pair.observeRoutes({b:{rtt:440}},4);
  await publish();
  assert.equal(link.path,'relay');
  assert.equal(timers.get(link.retryTimer).ms,9000);
  link.beginProbe(1);
  link.retryTimer=undefined;
  assert.equal(pair.isRelay(peer),true);
  assert.equal(timers.get(link.deadline).ms,8500);
  timers.get(link.deadline).fn();
  await drain();
  assert.equal(timers.get(link.retryTimer).ms,18000);
  const stale=await encryptJsonPayload('passphrase',{type:'relay',from:peer.sid,to:'localSession',round:0,recover:false});
  link.signal(new TextEncoder().encode(stale),peer);
  await link.receiving;
  assert.equal(link.compatible,true);
  assert.deepEqual(calls,[['publish','mic',Track.Source.Microphone]]);
  const retry=timers.get(link.retryTimer);
  link.dispose();
  retry.fn();
  assert.equal(link.probing,false);
});

test('a relay probe must verify both endpoints and stable media before direct activation',async t=>{
  const {pair,join,publish,calls,peer,mic}=setup(t);
  const channels=[],sent=[];
  globalThis.RTCRtpReceiver={getCapabilities:()=>({codecs:[]})};
  globalThis.RTCPeerConnection=class {
    signalingState='stable';
    createDataChannel(){
      const channel={readyState:'open',send:s=>sent.push(s)};
      channels.push(channel);return channel;
    }
    close(){}
  };
  t.after(()=>{delete globalThis.RTCRtpReceiver;delete globalThis.RTCPeerConnection});
  join();
  const link=pair.links.get('b');
  link.compatible=true;
  link.fallback();
  await publish();
  link.beginProbe(1);
  link.createConnection(false);
  const sender={replaceTrack:async track=>{sender.track=track},getParameters:()=>({encodings:[]})};
  link.slots=[{sender},{sender:{}},{sender:{}}].map(t=>({...t,currentDirection:'sendrecv'}));
  const [control]=channels;
  const message=data=>control.onmessage({data});
  message('0');
  for(let i=1;i<=3;i++){
    link.tick();
    message('route:pong:'+link.ping);
    assert.equal(pair.isRelay(peer),true);
  }
  await drain();
  assert.ok(sent.includes('route:ready'));
  assert.equal(sender.track,mic);
  assert.equal(pair.isRelay(peer),true);
  message('route:ready');
  await drain();
  assert.equal(pair.path,'direct');
  assert.deepEqual(calls,[['publish','mic',Track.Source.Microphone],['unpublish','mic',false]]);
});

test('private rooms ignore wakeups, peer invitations and recovery messages',async t=>{
  const {pair,join,timers,peer}=setup(t,false,false);
  join();
  const link=pair.links.get('b');
  link.recheck();
  for(const type of ['hello','probe','wake']){
    const msg=await encryptJsonPayload('passphrase',{from:peer.sid,to:'localSession',type,recover:true,round:type==='probe'?1:0,sdp:'unused'});
    link.signal(new TextEncoder().encode(msg),peer);
  }
  await link.receiving;
  assert.equal(timers.size,0);
  assert.equal(link.path,'relay');
  assert.equal(link.pc,undefined);
  assert.deepEqual(pair.recovery(),{});
});

test('interface change refreshes Internet ICE once and leaves active LAN tracks alone',async t=>{
  const {pair,join,timers}=setup(t);
  join();
  const link=pair.links.get('b');
  link.compatible=true;
  link.path='direct';
  const offers=[];
  link.pc={signalingState:'stable',createOffer(opts){offers.push(opts);return new Promise(()=>{})},close(){}};
  pair.observeRoutes({b:{kind:'lan',rtt:4}});
  link.recheck();
  assert.equal(offers.length,0);
  pair.observeRoutes({b:{kind:'nat',rtt:55}});
  link.recheck();link.recheck();
  assert.deepEqual(offers,[{iceRestart:true}]);
  timers.get(link.refreshTimer).fn();
  assert.equal(link.path,'direct');
});


test('a late modern hello enables one retry, while a legacy peer stays on the original fallback',async t=>{
  const {pair,join,peer,timers}=setup(t);
  join();
  const link=pair.links.get('b');
  link.fallback();
  const send=async data=>{
    const msg=await encryptJsonPayload('passphrase',{from:peer.sid,to:'localSession',...data});
    link.signal(new TextEncoder().encode(msg),peer);
    await link.receiving;
  };
  await send({type:'relay'});
  link.recheck();
  assert.equal(link.retryTimer,undefined);
  await send({type:'hello',recover:true});
  const timer=link.retryTimer;
  assert.equal(timers.get(timer).ms,9000);
  await send({type:'hello',recover:true});
  assert.equal(link.retryTimer,timer);
  link.recheck();
  const early=link.retryTimer;
  assert.equal(timers.get(early).ms,4000);
  await send({type:'wake',recover:true});
  assert.equal(link.retryTimer,early);
  assert.equal(link.path,'relay');
});

test('the answering side never initiates a second probe on reconnect',async t=>{
  const {pair,room,peer,join,signals}=setup(t);
  const published=Promise.withResolvers();
  room.localParticipant.publishData=async packet=>{
    signals.push({packet});
    if(signals.length===2)published.resolve();
  };
  room.localParticipant.identity='z';
  join();
  const link=pair.links.get(peer.identity);
  link.compatible=true;
  link.fallback();
  link.recheck();
  assert.equal(link.retryTimer,undefined);
  assert.equal(link.probing,false);
  assert.equal(link.path,'relay');
  await published.promise;
  const messages=await Promise.all(signals.map(s=>decryptJsonPayload('passphrase',new TextDecoder().decode(s.packet))));
  assert(messages.some(m=>m.type==='wake'));
  assert(!messages.some(m=>m.type==='probe'));
});


test('a repair is unicast, byte-identical and unavailable after opting out, leaving or stopping',async t=>{
  const {room,pair,signals,peer,join}=setup(t,true);
  join();
  const sent=[];
  const link=pair.links.get('b');
  link.path='direct';
  link.repair=true;
  link.frames={readyState:'open',bufferedAmount:0,send:packet=>sent.push(packet)};
  pair.reconcile();
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt']);
  const frame={bytes:new Uint8Array(22000),frameId:19,width:1920,height:1080,timestampUs:1234,keyframe:false};
  const push=async id=>publishFrame(room,71,'av1',{...frame,frameId:id},key,()=>true,true);
  const ask=(id,who=peer)=>room.emit(RoomEvent.DataReceived,new Uint8Array([0,0,0,71,0,0,0,id,1]),who,undefined,nackTopic);
  const patched=()=>signals.filter(s=>s.opts.topic===patchTopic);
  await push(19);
  assert.equal(patched().length,0);
  ask(19,{...peer,sid:'different'});
  assert.equal(patched().length,0);
  ask(19);ask(19);
  assert.equal(patched().length,1);
  assert.equal(patched()[0].packet,sent[1]);
  assert.deepEqual(patched()[0].opts,{topic:patchTopic,reliable:true,destinationIdentities:['b']});
  await push(20);
  pair.setInterest(peer,false,true);
  ask(20);
  await push(21);
  pair.setInterest(peer,true,true);
  ask(21);
  await push(22);
  await endStream(room,71);
  ask(22);
  assert.equal(patched().length,1);
});

test('a coordinator peer retains the same direct H.265 and AV1 data channel through relay loss',async t=>{
  const {room,pair,signals}=setup(t);
  const self={identity:'a',sid:'mesh-a'},peer={identity:'b',sid:'mesh-b'};
  const channel={peers:new Map([['b',peer]]),self,online:true,send(){},dispose(){}};
  const counts=[];
  pair.onDirect=peers=>counts.push(peers.get('b'));
  room.state='disconnected';
  pair.useSignal(channel);
  const link=pair.links.get('b');
  const sent=[];
  link.path='direct';
  link.frames={readyState:'open',bufferedAmount:0,send:packet=>sent.push(packet)};
  pair.reconcile();
  const frame={bytes:new Uint8Array(13000),keyframe:true,frameId:1,width:1920,height:1080,timestampUs:10};
  await publishFrame(room,1,'h265',frame,undefined,()=>true,true);
  assert.equal(sent.length,2);
  room.state='connected';
  const relayPeer={identity:'b',sid:'lk-b',trackPublications:new Map()};
  room.remoteParticipants.set('b',relayPeer);
  room.emit(RoomEvent.Connected);
  assert.equal(pair.videoSession(relayPeer),'mesh-b');
  assert.equal(pair.videoSession({...relayPeer}),undefined);
  room.state='disconnected';
  room.remoteParticipants.clear();
  room.emit(RoomEvent.Disconnected);
  assert.equal(pair.links.get('b'),link);
  assert.equal(counts.at(-1),true);
  pair.setInterest(peer,false,true);
  assert.equal(counts.at(-1),false);
  await publishFrame(room,2,'av1',frame,undefined,()=>true,true);
  assert.equal(sent.length,2);
  pair.setInterest(peer,true,true);
  await publishFrame(room,2,'av1',frame,undefined,()=>true,true);
  assert.equal(sent.length,4);
  assert.equal(signals.length,0);
  channel.peers.clear();pair.refresh();
  assert.equal(pair.links.size,0);
});

test('single-encode AVC requires every current session to advertise a sufficient tier',async t=>{
  const {pair,room,join,peer,leave,signals}=setup(t,true,true,'viewer');
  pair.setAvcTier(51);
  assert(!pair.canSendAvc(1080,['b']));
  join();
  const send=async (avc,from=peer.sid)=>{
    const msg=await encryptJsonPayload('passphrase',{type:'relay',from,to:'localSession',avc});
    room.emit(RoomEvent.DataReceived,new TextEncoder().encode(msg),peer,undefined,'syncstage.mesh.v2');
    await pair.links.get('b').receiving;
  };
  await send(undefined);
  assert(!pair.canSendAvc(1080,['b']));
  await send(51,'retired-session');
  assert(!pair.canSendAvc(1080));
  await send(42);
  assert(pair.canSendAvc(1080,['b']));
  assert(!pair.canSendAvc(1440));
  assert(!pair.canSendAvc(1080,['b','missing']));
  await send(51);
  assert(pair.canSendAvc(1440));
  const hello=await decryptJsonPayload('passphrase',new TextDecoder().decode(signals[0].packet));
  assert.equal(hello.avc,51);
  leave();
  join({...peer,sid:'new-session'});
  assert(!pair.canSendAvc(1080));
});

test('AVC uses distinct encrypted frame type without changing HEVC or AV1 and skips muted viewers',async t=>{
  const {pair,room,peer,join}=setup(t);
  join();
  assert(!pair.canSendAvc(1080));
  const sent=[],link=pair.links.get('b');
  link.path='direct';
  link.frames={readyState:'open',bufferedAmount:0,send:p=>sent.push(p)};
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt']);
  const frame={bytes:new Uint8Array(14000),width:1920,height:1080,timestampUs:21,keyframe:true,frameId:7};
  for(const [codec,wire] of [['h265',1],['av1',2],['h264',3]]){
    await publishFrame(room,4,codec,frame,key,()=>true,true);
    assert.equal(sent.length,2);
    assert(sent.every(p=>p[2]===wire && p[3]===3));
    sent.length=0;
  }
  pair.setInterest(peer,false,true);
  await publishFrame(room,4,'h264',frame,key,()=>true,true);
  assert.equal(sent.length,0);
});

test('a complete direct AVC rescue replaces a stalled partial branch without mixing or double decode',async t=>{
  const {pair,room,peer}=setup(t);
  const packets=[],seen=[];
  const {deriveRoomCryptoKey}=await import('../src/utils/e2eeCrypto.ts');
  const key=await deriveRoomCryptoKey('passphrase');
  const source={localParticipant:{publishData:async p=>packets.push(p)}};
  const frame={bytes:new Uint8Array(16500),width:1920,height:1080,timestampUs:1234,frameId:9,keyframe:true};
  await publishFrame(source,11,'h264',frame,key,()=>true);
  assert.equal(packets.length,2);
  globalThis.document={createElement:()=>({getContext:()=>({})})};
  globalThis.EncodedVideoChunk=class {constructor(opts){Object.assign(this,opts)}};
  let finish;
  const first=new Promise(resolve=>{finish=resolve});
  globalThis.VideoDecoder=class {
    static async isConfigSupported(){return {supported:true}}
    configure(config){this.codec=config.codec}
    decode(chunk){seen.push([this.codec,chunk.timestamp,chunk.data.length]);finish()}
    close(){}
  };
  const stop=receiveScreen(room,'passphrase',()=>peer.identity,()=>{},assert.fail);
  t.after(()=>{
    stop();
    for(const name of ['document','EncodedVideoChunk','VideoDecoder'])delete globalThis[name];
  });
  const partial=packets[0].slice();
  partial[partial.length-1]^=1;
  pair.onFrame(partial,peer,true);
  pair.onFrame(packets[1],peer,false);
  pair.onFrame(packets[0],peer,false);
  pair.onFrame(packets[1],peer,true);
  let timer;
  try{await Promise.race([first,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('no rescued frame')),1000)})])}
  finally{clearTimeout(timer)}
  await drain();
  assert.deepEqual(seen,[['avc1.64002a',1234,16500]]);
});

test('compressed selection intersects session decode tiers and native encoders, never assumes a legacy peer',async t=>{
 const {pair,room,join,peer,leave}=setup(t,true,true,'viewer');
 const hw={av1:true,h265:true,h264:true};
 const pick=(h=1080,caps=hw)=>pair.compressionCodec(h,['b'],caps);
 assert.equal(pick(),undefined);
 join();
 const send=async(efficient,from=peer.sid)=>{
   const msg=await encryptJsonPayload('passphrase',{type:'relay',from,to:'localSession',efficient,avc:42});
   room.emit(RoomEvent.DataReceived,new TextEncoder().encode(msg),peer,undefined,'syncstage.mesh.v2');
   await pair.links.get('b').receiving;
 };
 await send(3,'stale');
 assert.equal(pick(),undefined);
 await send(17);
 assert.equal(pick(),'h264');
 await send(3);
 assert.equal(pick(),'av1');
 assert.equal(pick(1080,{...hw,av1:false}),'h265');
 assert.equal(pick(1440),undefined);
 await send(11);
 assert.equal(pick(1440),'h265');
 leave();join({...peer,sid:'new-session'});
 assert.equal(pick(),undefined);
});

test('cold decoder can drain after its first output but cannot retain a persistent queue',t=>{
 const orig=['document','VideoDecoder','EncodedVideoChunk'].map(key=>[key,globalThis[key]]);
 t.after(()=>{for(const [k,v] of orig){if(v===undefined)delete globalThis[k];else globalThis[k]=v}});
 let native,requests=0;
 globalThis.document={createElement:()=>({getContext:()=>({drawImage(){}})})};
 globalThis.EncodedVideoChunk=class {};
 globalThis.VideoDecoder=class {
   constructor({output}){native=this;this.output=output;this.decodeQueueSize=0}
   configure(){}
   close(){this.state='closed'}
   decode(){this.decodeQueueSize++}
 };
 const decoder=new ScreenDecoder(()=>{},()=>requests++,true);
 const push=(frameId,keyframe=false)=>decoder.push('h265',{width:1920,height:1080,bytes:new Uint8Array(2),frameId,timestampUs:frameId,keyframe});
 push(0,true);
 for(let i=1;i<=12;i++)push(i);
 native.output({displayWidth:1920,displayHeight:1080,close(){}});
 push(13);
 assert.equal(requests,0);
 native.decodeQueueSize=2;
 native.output({displayWidth:1920,displayHeight:1080,close(){}});
 native.decodeQueueSize=10;
 push(14);
 assert.equal(requests,1);
 push(15,true);
 native.decodeQueueSize=21;
 push(16);
 assert.equal(requests,2);
});

test('smart negotiation requires current measurements and keeps the running tree unchanged',async t=>{
 const {pair,room,join,peer,leave}=setup(t,true,true,'viewer');
 const report={h264:'GPU',av1:'GPU',hevc:'GPU',encodeMs:{h264:1,hevc:2,av1:2}};
 const pick=(height=1080,ids=['b'])=>pair.smartPlan(ids,report,{height,fps:60,motion:true,preferQuality:true,limit:8e6})?.codec;
 join();
 const link=pair.links.get('b');
 const send=async(timing,from=peer.sid)=>{
   const msg=await encryptJsonPayload('passphrase',{type:'relay',from,to:'localSession',efficient:15,avc:51,timing});
   room.emit(RoomEvent.DataReceived,new TextEncoder().encode(msg),peer,undefined,'syncstage.mesh.v2');
   await link.receiving;
 };
 await send(undefined);
 assert.equal(pick(),undefined);
 await send([1,1,1,1,1,1],'former');
 assert.equal(pick(),undefined);
 await send([1,1,1,1,1,-1]);
 assert.equal(pick(),'av1');
 assert.equal(pick(1440),'h265');
 assert.equal(pick(1080,['b','missing']),undefined);
 assert.equal(pair.tree.currentStream,undefined);
 pair.tree.start(1234,8e6,true);
 pair.activeMode={codec:'av1',height:1080};
 const watch=(stream,screen=60,decoded=60,queue=0)=>link.readWatch(JSON.stringify([stream,{received:60,decoded,screen,decodeMs:2,queue}]));
 watch(1233);
 assert.deepEqual(pair.watchSummary(),{});
 watch(1234,30);
 assert.equal(pair.watchSummary().b.screen,30);
 assert.equal(pick(),'av1');
 for(let n=0;n<2;n++){link.watch.at-=700; watch(1234,25,25,5)}
 assert.equal(pick(),'h265');
 pair.activeMode={codec:'h265',height:1080};
 link.watch.at-=700;
 watch(1234);
 assert.equal(pick(),'h265');
 assert.equal(pair.tree.currentStream,1234);
 pair.setInterest(peer,false,true);
 watch(1234);
 assert.deepEqual(pair.watchSummary(),{});
 pair.tree.stop(1234);
 assert.equal(pair.watchSummary(),undefined);
 leave();join({...peer,sid:'new-session'});
 assert.equal(pick(),undefined);
});

test('a primed codec keeps the old canvas until due, then releases exactly one picture on reset or commit',t=>{
 const orig=['document','VideoDecoder','EncodedVideoChunk','window'].map(key=>[key,globalThis[key]]);
 t.after(()=>{for(const [k,v] of orig){if(v===undefined)delete globalThis[k];else globalThis[k]=v}});
 const decoders=[],shown=[],closed=[];
 globalThis.window={setTimeout};
 globalThis.document={createElement:()=>({getContext:()=>({drawImage(){}})})};
 globalThis.EncodedVideoChunk=class {constructor(init){this.timestamp=init.timestamp}};
 globalThis.VideoDecoder=class {
   constructor(init){this.init=init;this.decodeQueueSize=0;decoders.push(this)}
   configure(){}
   decode(c){this.ts=c.timestamp}
   finish(){
     const timestamp=this.ts;
     this.init.output({timestamp,displayWidth:1920,displayHeight:1080,close:()=>closed.push(timestamp)});
   }
   close(){this.state='closed'}
 };
 const d=new ScreenDecoder(s=>shown.push(s.timestampUs),()=>assert.fail('unexpected recovery'),true);
 const f=i=>({frameId:i,timestampUs:i,keyframe:true,bytes:new Uint8Array([1]),width:1920,height:1080});
 const first=f(1);
 d.prime('av1',first,performance.now()+80);
 decoders[0].finish();
 assert.deepEqual(shown,[]);
 d.push('av1',first);
 assert.deepEqual(shown,[1]);
 const key=f(3);
 d.prime('h265',key,performance.now()+80);
 decoders[1].finish();
 assert.deepEqual(shown,[1]);
 d.push('av1',f(2));decoders[0].finish();
 d.push('h265',key);
 assert.equal(decoders[0].state,'closed');
 assert.equal(decoders.length,2);
 assert.deepEqual(shown,[1,2,3]);
 assert.deepEqual(closed,[1,2,3]);
 d.prime('h265',f(4),performance.now()+80);
 assert.equal(decoders.length,2);
 const resize={...f(4),width:1280,height:720};
 d.prime('h265',resize,performance.now()+80);
 decoders[2].finish();
 assert.deepEqual(shown,[1,2,3]);
 d.push('h265',resize);
 assert.equal(decoders[1].state,'closed');
 d.prime('h264',f(5),performance.now()+80);
 decoders[3].finish();d.reset();
 assert.equal(decoders[3].state,'closed');
 assert.deepEqual(closed,[1,2,3,4,5]);
 assert.deepEqual(shown,[1,2,3,4]);
});
