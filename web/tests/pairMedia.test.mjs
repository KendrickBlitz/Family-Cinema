import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { registerHooks } from 'node:module';
import { setImmediate as drain } from 'node:timers/promises';
import { RoomEvent, Track } from 'livekit-client';
import { decryptJsonPayload, encryptJsonPayload } from '../src/utils/e2eeCrypto.ts';

const resolver = registerHooks({resolve(name,context,next) {
  return next(['./e2eeCrypto','./pairMedia','./videoTree','./screenPlayout','./screenRecovery'].includes(name) ? name+'.ts' : name,context);
},load(url,context,next) {
  if (!url.endsWith('/webcodecsScreen.ts')) return next(url,context);
  const source=ts.transpileModule(readFileSync(new URL(url),'utf8'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext},
  }).outputText;
  return {format:'module',source,shortCircuit:true};
}});
const {PairMedia,publishMedia,unpublishMedia} = await import('../src/utils/pairMedia.ts');
const {publishFrame, receiveScreen, endStream, VIDEO_TOPIC} = await import('../src/utils/webcodecsScreen.ts');
resolver.deregister();

function setup(t,syncPlayout=false) {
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
    syncPlayout,path:v=>paths.push(v),receive:()=>{},speakers:()=>{},localSpeaking:()=>false,error:assert.fail,allowScreen:()=>false,
  });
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
  pair.tree={feedsChildren:id=>id===peer.sid,usesServer:()=>false,sync(){}};
  assert.deepEqual(pair.sendFrame(p),[]);
  assert.deepEqual(sent,[p]);
});
