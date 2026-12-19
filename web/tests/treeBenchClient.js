// Loaded only by the local benchmark. Real PeerLink, SCTP, encryption, decoder and canvas.
// Replace only LiveKit discovery/signaling, ICE servers and the desktop capture source.
import {ScreenRate} from '../src/utils/screenRate';
import {PairMedia} from '../src/utils/pairMedia';
import {publishFrame,receiveScreen,ScreenDecoder} from '../src/utils/webcodecsScreen';
import {deriveRoomCryptoKey} from '../src/utils/e2eeCrypto';
import {RoomEvent} from 'livekit-client';

const now=()=>performance.timeOrigin+performance.now();
const PC=window.RTCPeerConnection;
window.RTCPeerConnection=class extends PC {
  constructor(options){super({...options,iceServers:[]})}
};
const Decoder=window.VideoDecoder;
let pair,room,unsub,clip,codec,key,baseline;
let logs;
const frameIds=new Map();
const push=ScreenDecoder.prototype.push;
ScreenDecoder.prototype.push=function(codec,frame){
  frameIds.set(frame.timestampUs,frame.frameId);
  return push.call(this,codec,frame);
};
window.VideoDecoder=class extends Decoder {
  constructor(init) {
    super({...init,output:picture=>{
      const id=frameIds.get(picture.timestamp);
      init.output(picture);
      logs.draw[id]=now();
    }});
  }
};
let generation;
const makePeer=identity=>({identity,sid:identity+generation,trackPublications:new Map()});
window.shutdown=()=>{unsub?.();pair?.dispose();unsub=pair=undefined;};
window.boot=async (me,ids,role,session,scenario)=>{
  frameIds.clear();
  window.shutdown();
  generation=session;
  const events=new Map();
  logs={targets:[],routes:[],hops:[],tx:[],rx:[],draw:[],ready:[],done:[],paths:{},forwarded:0,pli:0,status:'',errors:[]};
  key=await deriveRoomCryptoKey('local-fixture');
  window.signals=[];
  room={state:'connected',remoteParticipants:new Map(ids.filter(p=>p!==me).map(p=>[p,makePeer(p)])),
    on(k,f){const set=events.get(k)||new Set();set.add(f);events.set(k,set);return this},
    off(k,f){events.get(k)?.delete(f);return this},
    emit(k,...a){events.get(k)?.forEach(fn=>fn(...a))},
    localParticipant:{...makePeer(me),setTrackSubscriptionPermissions(){},async publishData(d,opts){
      if(opts.topic==='syncstage.mesh.v2') signals.push([me,opts.destinationIdentities[0],new TextDecoder().decode(d)]);
      else if(opts.topic==='syncstage-webcodecs-pli') logs.pli++;
      else throw Error('Unexpected SFU payload');
    }}};
  window.deliver=messages=>{
    for(const [from,,data] of messages)room.emit(RoomEvent.DataReceived,new TextEncoder().encode(data),
      room.remoteParticipants.get(from),0,'syncstage.mesh.v2');
    return [Object.values(logs.paths),signals.splice(0)];
  };
  pair=new PairMedia(room,'local-fixture','localhost',{
    syncPlayout:scenario.startsWith('rate')||['steady','jitter','burst','syncLoss','shaped'].includes(scenario),treeRole:role,treeStatus:s=>logs.status=s,path:(_,v)=>logs.paths=v,allowScreen:id=>id==='A',
    speakers(){},receive(){},localSpeaking:()=>false,error:e=>logs.errors.push(e)
  });
  if(me==='A' && scenario.startsWith('rate')){
    logs.live=[];logs.changes=[];
    let next=0,base,pli=false;
    pair.onRouteReady=()=>{pli=true};
    if(scenario!=='rateFixed')pair.rate=new ScreenRate(8e6,bps=>{
      logs.changes.push([now()-base,bps]);next=bps;
    });
    // Pace each original source upload. Never change Windows network settings.
    const install=()=>{
      if(!pair.links.size)throw Error('No active upload paths');
      for(const l of pair.links.values()){
        const ch=l.frames,transmit=ch.send.bind(ch),read=l.queued.bind(l);
        let due=0,q=0;
        l.queued=()=>q+read();
        ch.send=packet=>{
          const t=now(),gap=t-base;
          const kbps=['rateDrop','rateSolo'].includes(scenario)&&gap>=3000&&gap<9000?3000:24000;
          due=Math.max(due,t)+packet.byteLength*8/kbps;
          q+=packet.byteLength;
          setTimeout(()=>{
            q-=packet.byteLength;
            if(ch.readyState==='open')transmit(packet);
          },Math.ceil(due-t));
        };
      }
    };
    window.rateFeed=async ([frameId,bps,size,us,k,payload])=>{
      const bytes=Uint8Array.from(atob(payload),x=>x.charCodeAt(0));
      if(size!==bytes.length)throw Error('probe bytes');
      const t=now();
      if(base===undefined){install();base=t;}
      logs.live.push([t-base,bps,size,us,Math.max(...Array.from(pair.links.values(),l=>l.queued()))]);
      logs.ready[frameId]=t;
      await publishFrame(room,1234,codec,{bytes,keyframe:!!k,frameId,width:1920,height:1080,timestampUs:frameId},key,()=>true,true);
      logs.done[frameId]=now();
      if(next){const cmd=next;next=0;return cmd}
      if(pli){pli=false;return -1}
      return 0;
    };
  }
  window.parents=()=>Object.fromEntries([...(pair.tree?.parent||[])].map(([id,b])=>[id[0],b[0]]));
  window.depart=id=>{
    const old=room.remoteParticipants.get(id);
    room.remoteParticipants.delete(id);
    room.emit(RoomEvent.ParticipantDisconnected,old);
  };
  window.breakVideo=mode=>{
    const time=now();
    for(const link of pair.links.values()){
      if(mode==='shaped'){
        // Token servicing at 3 Mbps for two seconds. Real SCTP still carries
        // the delayed bytes. Expose the simulated backlog to the sender.
        const channel=link.frames,transmit=channel.send.bind(channel),queue=link.queued.bind(link);
        let due=time,backlog=0;
        link.queued=()=>queue()+backlog;
        channel.send=p=>{
          const length=p.byteLength;
          due=Math.max(due,now())+length*8/(now()-time<2000?3000:20000);
          backlog+=length;
          setTimeout(()=>{
            backlog-=length;
            if(channel.readyState==='open')transmit(p);
          },Math.ceil(due-now()));
        };
        continue;
      }
      const send=link.forward.bind(link);
      link.forward=p=>{
        const id=new DataView(p.buffer,p.byteOffset).getUint32(4);
        if(mode==='stall'||(mode==='loss' && id%4===0))return true;
        return mode==='queue'?false:send(p);
      };
    }
    return time;
  };
  const send=pair.sendFrame.bind(pair);
  pair.sendFrame=(p,d)=>{
    const h=new DataView(p.buffer,p.byteOffset);
    if(!h.getUint16(8)){
      const id=h.getUint32(4);
      logs.tx[id]=now();
      if(pair.playout)logs.targets[id]=pair.playout.target;
      if(logs.routes.at(-1)?.plan!==d){
        logs.routes.push({id,t:logs.tx[id],parents:parents(),plan:d});
      }
    }
    return send(p,d);
  };
  if(me!=='A'){
    unsub=receiveScreen(room,'local-fixture',()=> 'A',()=>{},e=>logs.errors.push(e));
    const onFrame=pair.onFrame;
    const counts=new Map();
    pair.onFrame=(p,peer,relayed)=>{
      const h=new DataView(p.buffer,p.byteOffset),id=h.getUint32(4);
      const seed=me.charCodeAt(0);
      const variable=['unsynced','jitter','burst','syncLoss'].includes(scenario);
      const wave=0.5+0.5*Math.sin(id/27+seed);
      let lag=variable?(relayed?20+46*wave:4+5*wave)+(id*seed%5):0;
      if(scenario==='burst'&&relayed && id%210>=85&&id%210<120)lag+=48;
      if(lag>0)setTimeout(deliverFrame,lag);else deliverFrame();
      function deliverFrame(){
      const parts=counts.get(id)||new Set();parts.add(h.getUint16(8));counts.set(id,parts);
      if(parts.size===h.getUint16(10)){
        logs.rx[id]=now();
        logs.hops[id]=relayed?pair.tree.incoming.upstream[0]:'A';
        if(relayed)logs.forwarded++;
        counts.delete(id);
      }
      onFrame(p,peer,relayed);
      }
    };
  }
  room.emit(RoomEvent.Connected);
  window.failures=[];
  for(const [id,link] of pair.links){
    const fail=link.fallback;
    link.fallback=()=>{
      if(!link.disposed) failures.push([id,link.pc?.connectionState,link.pc?.iceConnectionState,link.pc?.signalingState,new Error().stack?.slice(0,180)]);
      fail();
    };
  }
};
window.fixture=(type,raw,frames)=>{
  const bytes=Uint8Array.from(atob(raw),x=>x.charCodeAt(0));
  clip=frames.map(([offset,n,keyframe])=>({bytes:bytes.subarray(offset,offset+n),keyframe,width:1920,height:1080}));
  codec=type;
};
async function bytes(){
  const result={};
  for(const [id,l] of pair.links){
    if(!l.pc)throw Error('Missing link '+id);
    const stats=[...(await l.pc.getStats()).values()];
    const ice=stats.find(s=>s.type==='candidate-pair'&&s.nominated);
    const video=stats.find(s=>s.type==='data-channel'&&s.label==='ss-video');
    if (!ice || !video)throw Error('missing transport counters');
    result[id]=[ice.bytesSent,ice.bytesReceived,video.bytesSent,video.bytesReceived];
  }
  return result;
}
window.mark=async()=>{baseline=await bytes()};
window.play=async (n)=>{
  const t=now()+30;
  for(let id=0;id<n;id++){
    const gap=t+id*1000/60-now();
    if(gap>0)await new Promise(r=>setTimeout(r,gap));
    logs.ready[id]=now();
    await publishFrame(room,1234,codec,{...clip[id%clip.length],frameId:id,timestampUs:id},key,()=>true,true);
    logs.done[id]=now();
  }
};
window.report=async()=>{
  const counters=await bytes();
  for(const [id,a] of Object.entries(counters)) a.forEach((x,i)=>a[i]=x-baseline[id][i]);
  return {...logs,counters};
};
