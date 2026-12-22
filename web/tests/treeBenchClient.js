// Loaded only by the local benchmark. Real PeerLink, SCTP, encryption, decoder and canvas.
// Replace only LiveKit discovery/signaling, ICE servers and the desktop capture source.
import {verifyDecoders} from '../src/utils/decoderProbe';
import {WebGLRenderer,MeshBasicMaterial,Mesh,PlaneGeometry,Scene,OrthographicCamera} from 'three';
import {CinemaCanvasTexture,bindCinemaTexture} from '../src/utils/cinemaVideoTexture';
import {Reconstruction} from '../src/utils/reconstruction';
import {createPicturePass} from '../src/utils/picturePass';
import {publishNativeScreen} from '../src/utils/nativeScreenShare';
import {NetworkSampler,usableUpload} from '../src/utils/roomNetwork';
import {UploadWindow} from '../src/utils/smartCodec';
import {ScreenRate} from '../src/utils/screenRate';
import {PairMedia} from '../src/utils/pairMedia';
import {publishFrame,receiveScreen,ScreenDecoder,avcReceiveTier,efficientReceiveMask} from '../src/utils/webcodecsScreen';
import {deriveRoomCryptoKey} from '../src/utils/e2eeCrypto';
import {Room,RoomEvent} from 'livekit-client';

const now=()=>performance.timeOrigin+performance.now();
const PC=window.RTCPeerConnection;
window.RTCPeerConnection=class extends PC {
  constructor(options){super({...options,iceServers:[]})}
};
const Decoder=window.VideoDecoder;
let pair,room,unsub,clip,codec,key,baseline;
let logs;
const frameIds=new Map();
const prime=ScreenDecoder.prototype.prime;
ScreenDecoder.prototype.prime=function(codec,frame,due){
  const result=prime.call(this,codec,frame,due);
  if(this.staged?.frame===frame){
    frameIds.set(frame.timestampUs,frame.frameId);
    logs.submitted[frame.frameId]=now();
  }
  return result;
};
const push=ScreenDecoder.prototype.push;
ScreenDecoder.prototype.push=function(codec,frame){
  if(window.qualityFrames)window.qualityFrames[frame.frameId]=frame.bytes.slice();
  frameIds.set(frame.timestampUs,frame.frameId);
  if(this.staged?.frame!==frame)logs.submitted[frame.frameId]=now();
  if(profile?.startsWith('source-'))return; // Keep transport/assembly, remove viewer GPU work.
  return push.call(this,codec,frame);
};
window.VideoDecoder=class extends Decoder {
  constructor(init) {
    super({...init,output:picture=>{
      const id=frameIds.get(picture.timestamp);
      if(id!==undefined && logs.submitted[id]!=null)logs.decodeMs[id]=now()-logs.submitted[id];
      init.output(picture);
    }});
  }
};
let generation,relay,monitor;
let profile,verified,hardware,display;
window.testProbe=async (id,mode)=>{
  profile=mode;
  const t=now();
  if(id==='A'){
    const probe=()=>window.syncstageDesktop.probeHardwareCodecs({verify:true,sourceId:'window:1:0',width:1920,height:1080,fps:60});
    hardware=await probe();
    const start=now();
    const hit=await probe();
    return {hardware,cold:start-t,hit:hit.cached,warm:now()-start};
  }
  verified=await verifyDecoders(()=>false);
  return {verified,ms:now()-t};
};
// Isolate the actual cinema texture and material from unrelated architecture draws.
function createDisplay(){
  const gl=new WebGLRenderer({antialias:false});
  gl.setSize(1920,1080);
  document.body.appendChild(gl.domElement);
  const mat=new MeshBasicMaterial();
  const scene=new Scene(),camera=new OrthographicCamera(-1,1,1,-1,.1,2);
  camera.position.z=1;
  const geo=new PlaneGeometry(2,2);
  const screen=new Mesh(geo,mat);
  scene.add(screen);
  const smart=profile?.startsWith('video-rebuild-');
  const policy=smart?new Reconstruction():null;
  const pass=smart?createPicturePass(gl):null;
  if(smart)logs.reconstruction={};
  let texture,latest,last=-1,raf;
  const render=()=>{
    raf=requestAnimationFrame(render);
    if(!latest)return;
    const strategy=pass?.prepare() && policy.choose(performance.now(),texture?.id??0,
      latest.canvas.width,latest.canvas.height,1920,1080,latest.sample);
    if(last===latest.revision)return;
    last=latest.revision;
    if(texture?.image!==latest.canvas || texture.userData.width!==latest.canvas.width || texture.userData.height!==latest.canvas.height){
      texture?.dispose();
      texture=new CinemaCanvasTexture(latest.canvas);
      texture.userData.width=latest.canvas.width; texture.userData.height=latest.canvas.height;
      const update=texture.onUpdate;
      texture.onUpdate=()=>{update();logs.uploads.push(now());logs.shown.push(frameIds.get(latest.timestampUs))};
      bindCinemaTexture(mat,texture);
    }
    texture.needsUpdate=true;
    if(strategy){
      logs.reconstruction[strategy.label]=(logs.reconstruction[strategy.label]||0)+1;
      if(strategy.filter)screen.material=pass.draw(texture,latest.canvas.width,latest.canvas.height,strategy.filter);
      else {screen.material=mat;pass.release()}
    }
    gl.render(scene,camera);
  };
  render();
  return {present:s=>latest=s,close:()=>{
    cancelAnimationFrame(raf);pass?.dispose();texture?.dispose();geo.dispose();mat.dispose();gl.dispose();gl.domElement.remove();
  }};
}
window.connectLocalRelay=async token=>{
  relay=new Room();
  relay.on(RoomEvent.DataReceived,(packet,participant,kind,topic)=>{
    if(topic!=='syncstage-webcodecs-video'||participant?.identity!=='A')return;
    logs.fromServer+=packet.byteLength;
    const h=new DataView(packet.buffer,packet.byteOffset);
    const id=h.getUint32(4);
    if(h.getUint16(8)+1===h.getUint16(10)){
      logs.rx[id]=now();logs.hops[id]='SFU';
    }
    room.emit(RoomEvent.DataReceived,packet,room.remoteParticipants.get('A'),kind,topic);
  });
  await relay.connect('ws://127.0.0.1:28470',token);
};
window.endLocalRelay=async()=>{await relay?.disconnect();relay=undefined};
const makePeer=identity=>({identity,sid:identity+generation,trackPublications:new Map()});
window.shutdown=()=>{display?.close();display=undefined;clearInterval(monitor);unsub?.();pair?.dispose();unsub=pair=undefined;};
window.boot=async (me,ids,role,session,scenario)=>{
  frameIds.clear();
  const constrained=scenario.startsWith('rateCap')||scenario==='captureLow';
  let uplink=scenario==='rateCapQuit'?8:scenario==='rateCapWave'?12:Number(scenario.slice(7));
  const videoTest=profile?.replace('video-rebuild-','video-adaptive-').match(/^video-(fixed|adaptive)-(wave|[0-9]+)-(text|motion|dense)$/);
  if(videoTest)uplink=videoTest[2]==='wave'?8:Number(videoTest[2]);
  window.qualityFrames=(videoTest || /^rateCap\d+$/.test(scenario)) && me==='G'?[]:null;
  window.readQuality=(from,to)=>window.qualityFrames.slice(from,to).map(b=>{
    let s='';
    for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192));
    return btoa(s);
  });
  window.shutdown();
  generation=session;
  const events=new Map();
  logs={uploads:[],shown:[],boundaries:[],notices:[],submitted:[],decodeMs:[],exit:[],fromServer:0,overlap:[],distribution:[],serverBytes:0,targets:[],routes:[],hops:[],tx:[],rx:[],draw:[],ready:[],done:[],paths:{},forwarded:0,pli:0,status:'',errors:[]};
  key=await deriveRoomCryptoKey('local-fixture');
  window.signals=[];
  room={state:'connected',remoteParticipants:new Map(ids.filter(p=>p!==me).map(p=>[p,makePeer(p)])),
    on(k,f){const set=events.get(k)||new Set();set.add(f);events.set(k,set);return this},
    off(k,f){events.get(k)?.delete(f);return this},
    emit(k,...a){events.get(k)?.forEach(fn=>fn(...a))},
    localParticipant:{...makePeer(me),setTrackSubscriptionPermissions(){},async publishData(d,opts){
      if(opts.topic==='syncstage.mesh.v2') signals.push([me,opts.destinationIdentities[0],new TextDecoder().decode(d)]);
      else if(opts.topic==='syncstage-webcodecs-pli') logs.pli++;
      else if(relay && opts.topic==='syncstage-webcodecs-video' && opts.destinationIdentities?.length){
        logs.serverBytes+=d.byteLength;
        return relay.localParticipant.publishData(d,opts);
      }else throw Error('Unexpected SFU payload');
    }}};
  window.deliver=messages=>{
    for(const [from,,data] of messages)room.emit(RoomEvent.DataReceived,new TextEncoder().encode(data),
      room.remoteParticipants.get(from),0,'syncstage.mesh.v2');
    return [Object.values(logs.paths),signals.splice(0)];
  };
  pair=new PairMedia(room,'local-fixture','localhost',{
    treeBudget:constrained?64:24,syncPlayout:scenario.startsWith('capture')||scenario.startsWith('rate')||['steady','jitter','burst','syncLoss','shaped'].includes(scenario),treeRole:role,treeStatus:s=>logs.status=s,path:(_,v)=>logs.paths=v,allowScreen:id=>id==='A',
    speakers(){},receive(){},localSpeaking:()=>false,error:e=>logs.errors.push(e)
  });
  pair.setAvcTier(await avcReceiveTier());
  if(constrained)pair.setEfficientMask(await efficientReceiveMask());
  if(profile){
    if(me==='G'){
      if(profile==='avc')pair.setEfficientMask(0);
      if(profile==='hevc')pair.setEfficientMask(pair.out.efficient & 10);
      if(!profile.startsWith('source-'))display=createDisplay();
    }
    pair.setDecodeTimings(verified||[0,0,0,0,0,0]);
  }
  window.avcReady=()=>pair.canSendAvc(1080,ids.filter(id=>id!==me));
  if(me==='A' && (scenario.startsWith('rate') || videoTest)){
    logs.live=[];logs.changes=[];
    let next=0,base;
    // Match the desktop's coalescing window instead of forcing an instant IDR.
    let duePli=Infinity;
    pair.onRouteReady=()=>{duePli=Math.min(duePli,now()+45)};
    if(scenario!=='rateFixed')pair.rate=new ScreenRate(8e6,bps=>{
      logs.changes.push([now()-base,bps]);next=bps;
    });
    const estimates=new UploadWindow();
    const budgetFor=(ms)=>{
      const usable=usableUpload({sharedExit:true,uplink,loss:0,rtt:40},true);
      return profile && pair.tree.currentStream===undefined?estimates.sample(ms,usable,'test-line'):usable;
    };
    window.compressedStart=()=>{
      if(!profile){
        const selected=pair.compressionCodec(1080,ids.slice(1),{h264:codec==='h264',h265:codec==='h265',av1:codec==='av1'});
        if(selected!==codec)throw Error('codec negotiation failed '+selected);
      }
      const budget=budgetFor(0);
      pair.updateDistribution(budget,{},10,true);
      if(profile){
        if(profile==='lan')pair.updateDistribution(undefined,Object.fromEntries(ids.slice(1).map(id=>[id,{kind:'lan',rtt:1}])),1,false,0,1);
        const plan=pair.smartPlan(ids.slice(1),hardware,{height:1080,fps:60,motion:true,preferQuality:false,limit:8e6});
        logs.plan=plan;
        if(!plan)throw Error('no verified encoder');
        codec=plan.codec;
        pair.activeMode={codec,height:1080};
      }
      pair.tree.start(1234,8e6,true);
      const initial=pair.rate.startCompressed(pair.tree.sharedRate);
      return profile?{codec,initial}:initial;
    };
    // Pace each original source upload. Never change Windows network settings.
    const install=()=>{
      // Two direct uploads fit the budget. This fault test has no live SFU.
      if(['rateBranch','rateQuit','rateMesh','rateStable','rateForward'].includes(scenario))pair.tree.setDistribution({
        upload:scenario==='rateMesh'?72e6:24e6,local:new Set(),reachable:new Set(),rtt:new Map(),serverActive:false
      });
      if(!pair.links.size)throw Error('No active upload paths');
      let sharedDue=0;
      for(const l of pair.links.values()){
        const ch=l.frames,transmit=ch.send.bind(ch),read=l.queued.bind(l);
        let due=0,q=0;
        l.queued=()=>q+read();
        ch.send=packet=>{
          const t=now(),gap=t-base;
          const kbps=profile==='lan'?1000000:constrained?uplink*1000:['rateDrop','rateSolo'].includes(scenario)&&gap>=3000&&gap<9000?3000:24000;
          due=Math.max(constrained?sharedDue:due,t)+packet.byteLength*8/kbps;
          if(constrained)sharedDue=due;
          q+=packet.byteLength;
          setTimeout(()=>{
            q-=packet.byteLength;
            if(ch.readyState==='open')transmit(packet);
          },Math.ceil(due-t));
        };
      }
    };
    if(videoTest){window.shapeVideo=()=>{base=now();install()}}
    window.rateFeed=async ([frameId,bps,size,us,k,payload])=>{
      const bytes=Uint8Array.from(atob(payload),x=>x.charCodeAt(0));
      if(size!==bytes.length)throw Error('probe bytes');
      const t=now();
      if(base===undefined){install();base=t;}
      if(scenario==='rateCapWave' && frameId%30===0){
        uplink=frameId>=180 && frameId<480?5:12;
        // Let the link actually change at 3/8 s. Production sampling runs every 2 s.
        if(!profile||frameId%120===0)pair.updateDistribution(budgetFor(frameId*1000/60),{},10,true,0,40);
      }
      if(scenario==='rateShared' && frameId%60===0){
        const sec=frameId/60;
        // First five seconds deliberately model the old independent-SFU
        // assumption. Then use detection, with a manual override when masked.
        const detected=logs.exit.at(-1)?.shared;
        const override=sec<5 ? false : detected ? undefined : true;
        if(sec>=5 && override)logs.manualExit=true;
        pair.updateDistribution(sec<11?12:24,{},10,override??detected);
        const view=pair.topology();
        logs.distribution.push({sec,parents:view.parents,server:view.relayed,cap:pair.tree.sharedRate});
      }
      logs.live.push([t-base,bps,size,us,Math.max(...Array.from(pair.links.values(),l=>l.queued()))]);
      logs.ready[frameId]=t;
      await publishFrame(room,1234,codec,{bytes,keyframe:!!k,frameId,width:1920,height:1080,timestampUs:frameId},key,()=>true,true);
      logs.done[frameId]=now();
      if(next){const cmd=next;next=0;return cmd}
      if(now()>=duePli){duePli=Infinity;return -1}
      return 0;
    };
  }
  if(me==='A' && scenario.startsWith('capture')){
    window.chooseCapture=async sourceId=>{
      const real=await window.syncstageDesktop.probeHardwareCodecs({verify:true,sourceId,width:1920,height:1080,fps:60});
      pair.updateDistribution(usableUpload({sharedExit:true,uplink:8,loss:0,rtt:40},true),{},10,true,0,40);
      logs.plan=pair.smartPlan(ids.slice(1),real,{height:1080,fps:60,motion:true,preferQuality:false,limit:8e6});
      if(!logs.plan)throw Error('no eligible window codec');
      return codec=logs.plan.codec;
    };
    window.captureFixture=async(sourceId,duration)=>{
      const bridge=window.syncstageDesktop;
      const devices=await bridge.probeHardwareCodecs();
      const low=scenario==='captureLow';
      if(!devices[codec==='h265'?'hevc':codec]||!(await bridge.prepareCapture({sourceId,audioMode:'none'})).ok)
        throw Error(codec+' native fixture not supported');
      logs.capture=[];
      pair.updateDistribution(low?usableUpload({sharedExit:true,uplink:8,loss:0,rtt:40},true):scenario==='captureMesh'?72:24,{},10,low);
      if(!profile && low && pair.compressionCodec(1080,ids.slice(1),{...devices,h265:devices.hevc})!==codec)throw Error('unexpected negotiated codec');
      const options={height:1080,fps:60,motion:true,preferQuality:false,limit:8e6};
      const begin=now();
      const refresh=()=>{
        if(videoTest[2]==='wave')uplink=now()-begin<3000||now()-begin>=12000?8:3;
        pair.updateDistribution(usableUpload({sharedExit:true,uplink,loss:0,rtt:40},true),{},10,true,0,40);
      };
      if(videoTest){
        logs.ice=[];
        refresh();window.shapeVideo();
        const sample=async()=>{
          const counters=await bytes();
          logs.ice.push([now()-begin,Object.entries(counters).reduce((sum,[id,v])=>sum+v[0]-baseline[id][0],0)]);
        };
        monitor=setInterval(()=>void sample().catch(e=>logs.errors.push(String(e))),1000);
      }
      const interval=videoTest?setInterval(refresh,600):undefined;
      const reselect=profile && !profile.endsWith('baseline')?current=>{
        if(videoTest)return pair.smartPlan(ids.slice(1),hardware,options,current);
        const t=(now()-begin)/1000;
        // Same production scorer, with a simulated change to viewer capability
        // or path. Leave codec activation, IDR validation and all media real.
        if(profile==='cycle'){
          const link=pair.links.get('G');
          link.efficient=t<10?2:t<20?0:15;
          if(t<10)link.avcTier=0;else link.avcTier=51;
        }
        const lan=profile==='network' && t<10;
        pair.updateDistribution(lan?undefined:6.2,lan?Object.fromEntries(ids.slice(1).map(id=>[id,{kind:'lan',rtt:1}])):{},10,!lan,0,lan?1:40);
        return pair.smartPlan(ids.slice(1),hardware,options,current);
      }:undefined;
      const share=publishNativeScreen({room,passphrase:'local-fixture',sourceId,codec,lowUplink:low,reselect,adaptiveVideo:videoTest?.[1]==='adaptive'||profile==='cycle',preferDetail:videoTest?.[3]==='text',
        width:1920,height:1080,fps:60,bitrate:8000000,adaptiveRate:true,reliableRelay:true},
        ()=>{},s=>logs.capture.push(s),e=>logs.errors.push(e.message),m=>logs.notices.push(m));
      try{
        share.setPolicy(true,false);
        await share.ready;
        await new Promise(resolve=>setTimeout(resolve,duration));
        logs.beforeStop=pair.watchSummary();
      }finally{clearInterval(interval);await share.close()}
    };
  }
  window.stopWatching=()=>{
    pair.setLocalPolicy(false,true,true);
    unsub?.setWatching(false);
    return now();
  };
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
  if(me==='A'&&scenario==='roles'){
    window.capacity=id=>{
      // Frame boundaries at 60 Hz. One short recovery is followed by a relapse.
      const sec=id/60;
      const mbps=sec<3?72:sec<6?24:sec<9?12:sec===10?12:sec<16?24:72;
      pair.updateDistribution(mbps,{},10);
      const topology=pair.topology();
      logs.distribution.push({id,mbps,parents:topology.parents,server:topology.relayed,serverBytes:logs.serverBytes,
        directBytes:[...pair.links.values()].reduce((n,l)=>n+(l.sentForTest||0),0)});
    };
  }else window.capacity=undefined;
  const send=pair.sendFrame.bind(pair);
  pair.sendFrame=(p,d)=>{
    const h=new DataView(p.buffer,p.byteOffset);
    if(!h.getUint16(8)){
      const id=h.getUint32(4);
      logs.tx[id]=now();
      const format=h.getUint8(2);
      const width=h.getUint16(12),height=h.getUint16(14);
      if(videoTest && (h.getUint8(3)&1))(logs.keyIds??=[]).push(id);
      if(logs.boundaries.at(-1)?.format!==format||logs.boundaries.at(-1)?.height!==height)
        logs.boundaries.push({format,width,height,id,t:now(),flags:h.getUint8(3)});
      if(pair.tree?.warm)logs.overlap.push([id,pair.tree.warm.pending.size]);
      if(pair.playout)logs.targets[id]=pair.playout.target;
      if(logs.routes.at(-1)?.plan!==d){
        logs.routes.push({id,t:logs.tx[id],parents:parents(),plan:d});
      }
    }
    return send(p,d);
  };
  if(me!=='A'){
    unsub=receiveScreen(room,'local-fixture',()=> 'A',s=>{if(s)logs.draw[frameIds.get(s.timestampUs)]=now();display?.present(s)},e=>logs.errors.push(e));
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
    if(scenario==='roles'&&me==='A'){
      const original=link.sendFrame.bind(link);
      link.sendFrame=p=>{link.sentForTest=(link.sentForTest||0)+p.byteLength;return original(p)};
    }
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
    const ice=stats.find(s=>s.type==='transport'&&s.selectedCandidatePairId) ??
      stats.find(s=>s.type==='candidate-pair'&&s.nominated);
    const video=stats.find(s=>s.type==='data-channel'&&s.label==='ss-video');
    if (!ice || !video)throw Error('missing transport counters');
    result[id]=[ice.bytesSent,ice.bytesReceived,video.bytesSent,video.bytesReceived];
  }
  return result;
}
window.mark=async()=>{
  baseline=await bytes();
  if(!relay)return;
  // Reconstruct the boundary from video and transport byte counters. Only A and
  // LiveKit are inside it. Never count the internal A -> SFU upload.
  const sample=async()=>{
    const t=now();
    const pc=relay.engine.pcManager;
    const stats=await (pc.subscriber??pc.publisher).getStats();
    const reports=new Map([['subscribe',stats]]);
    const sampler=new NetworkSampler();
    const seen=sampler.sample(reports,0);
    const direct=Object.values(await bytes());
    const transports=[...stats.values()].filter(v=>v.type==='transport');
    const sel=stats.get(transports[0]?.selectedCandidatePairId);
    const scope=id=>{
      const ip=stats.get(id)?.address||'';
      return !ip?'masked':ip.includes('.local')?'mdns':ip==='::1'||ip.startsWith('127.')?'loop':
        /^(fe[89ab]|f[cd])/i.test(ip)?'local6':ip.includes(':')?'v6':'v4';
    };
    logs.exit.push({t,direct:direct.reduce((n,r)=>n+r[2],0),sfu:logs.fromServer,
      directTransport:direct.reduce((n,r)=>n+r[0],0),
      serverTransport:transports.reduce((n,v)=>n+v.bytesReceived,0),
      scopes:[scope(sel?.localCandidateId),scope(sel?.remoteCandidateId)],shared:seen.sharedExit,route:sampler.server});
  };
  monitor=setInterval(()=>void sample().catch(e=>logs.errors.push(String(e))),500);
};
window.play=async (n)=>{
  const t=now()+30;
  for(let id=0;id<n;id++){
    const gap=t+id*1000/60-now();
    if(gap>0)await new Promise(r=>setTimeout(r,gap));
    if(window.capacity && id%60===0)capacity(id);
    logs.ready[id]=now();
    await publishFrame(room,1234,codec,{...clip[id%clip.length],frameId:id,timestampUs:id},key,()=>true,true);
    logs.done[id]=now();
  }
};
window.report=async()=>{
  const counters=await bytes();
  for(const [id,a] of Object.entries(counters)) a.forEach((x,i)=>a[i]=x-baseline[id][i]);
  return {...logs,counters,feedback:logs.beforeStop??pair.watchSummary(),hidden:document.hidden};
};
