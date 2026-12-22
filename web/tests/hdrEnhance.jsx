// Isolated viewer only. Use the actual screen decoder draw and projection paths.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {Theater3DStage} from '../src/components/Theater3DStage';
import {RoomEntryTransition} from '../src/components/RoomEntryTransition';
import {RtxHdrPass} from '../src/utils/hdrRtx';
import {comparePicture,savePicture} from '../src/hooks/usePicture';
import {useRtxStatus} from '../src/hooks/useRtxStatus';
import {hdrTransition} from '../src/utils/hdrManager';
import {hdrTrace} from '../src/utils/hdrTrace';
import {confirmPicture,visualCheck,savePaperWhite,selectDisplay,saveEnhancement,useHdrStatus} from '../src/hooks/useHdr';
import {readEquipment,refreshDisplay} from '../src/utils/hdrCapabilities';
import {ScreenDecoder} from '../src/utils/webcodecsScreen';
import {readCinemaView} from '../src/utils/cinemaView';
import {adjustScreenLight} from '../src/hooks/useScreenLight';
import {HdrPanel} from '../src/components/HdrPanel';
import {useHdrManagementStatus,saveHdrManagement} from '../src/hooks/useHdrManagement';
let roomRoot;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
let units,decoder,seq=0,rows,versions,latest,cinema,failed;
const members=[12,2,8,19].map(id=>({seatId:id,userId:String(id),nickname:'Seat '+id}));
const receiver=new ScreenDecoder(()=>{},()=>{});
const surface=receiver.surface,ctx=surface.canvas.getContext('2d',{alpha:false});
const errors=[];
let timings;
function mark(key,id){
  if(!timings)return;
  const t=performance.now(),prev=timings[key];
  if(prev&&t-prev[0]>45)timings.gaps.push([key,Math.round(t-timings.start),Math.round(t-prev[0]),prev[1],id]);
  timings[key]=[t,id];
}
const warn=console.warn;
console.warn=(...a)=>{if(errors.length<12)errors.push(a.map(String).join(' '));warn(...a)};
function Status(){
  window.report=useHdrStatus();window.management=useHdrManagementStatus();window.sr=useRtxStatus();
  return null;
}
window.reviewState=()=>({choice:visualCheck(),active:hdrTrace.state==="原生 HDR",label:window.report,film:window.management?.filmWhite,path:latest?.path,trace:hdrTrace.report()});
window.testDisplay=async()=>({
  state:window.management,report:window.report,extended:matchMedia('(dynamic-range: high)').matches,
  display:await window.syncstageDesktop.viewerDisplay(),native:await window.syncstageDesktop.viewerHdr('status')
});
window.managementPanel=()=>{
  const host=document.createElement('div');document.body.append(host);
  const panel=createRoot(host);
  panel.render(<HdrPanel/>);
  window.dismiss=()=>{panel.unmount();host.remove()};
};
window.leaveHall=()=>{roomRoot.unmount();receiver.reset();decoder?.close();decoder=undefined};
window.setCalibration=calibrate=>saveHdrManagement({calibrate});
window.selectPicture=(mode,smartRtx=true)=>savePicture({mode,smartRtx,protect:true});
// Keep the room prewarmed. Deliver the first PQ frame at precisely the same
// callback that would mount the room, so this isolates the display transition.
window.entryWithPq=()=>new Promise(resolve=>{
  const host=document.createElement('div');document.body.append(host);
  const overlay=createRoot(host),wake={current:0},start=performance.now(),log=[];
  const record=phase=>log.push({phase,ms:Math.round(performance.now()-start),step:hdrTransition.snapshot(),
    wake:+wake.current.toFixed(3),state:window.management.state,report:window.report});
  const off=hdrTransition.subscribe(()=>record('display'));
  function Entry(){
    const [phase,set]=React.useState('exiting');
    return <RoomEntryTransition phase={phase} wordmarkRect={null} wakeProgressRef={wake}
      onPhaseChange={p=>{record(p);set(p)}} onAudioGain={()=>{}}
      onMountTheater={()=>{record('mount');window.feedPq()}}
      onComplete={()=>{off();record('done');resolve(log);queueMicrotask(()=>{overlay.unmount();host.remove()})}}/>;
  }
  overlay.render(<Entry/>);
});
window.feedPq=()=>{
  const bytes=new Uint16Array(1280*720*1.5).fill(512);
  const frame=new VideoFrame(bytes,{format:'I420P10',timestamp:Math.round(++seq*1e6/60),codedWidth:1280,codedHeight:720,
    colorSpace:{transfer:'pq',primaries:'bt2020',matrix:'bt2020-ncl',fullRange:false}});
  receiver.draw(frame,ctx);
};
window.replaceClip=(data,packets)=>{
  const source=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
  units=packets.map(([size,pos,key])=>({type:key?'key':'delta',data:source.subarray(pos,pos+size)}));
};
window.hallFrame=(rev,input,hdr,active,renderer)=>{
  mark('draw',rev);
  cinema=hdr;
  if(!input||!rows)return;
  versions.set(input.version,Math.round(surface.timestampUs*60/1e6));
  const gpu=hdr.gpu;
  const id=versions.get(active?gpu?.version:input.version);
  latest={id,active,review:!!document.querySelector('.hdr-look-mount[aria-hidden=false]'),path:active?gpu?.path:'SDR',label:window.report,size:[renderer.domElement.width,renderer.domElement.height],
    sr:window.sr,spatial:gpu?.last?.[25],linear:gpu?.linear?[gpu.linear.width,gpu.linear.height]:null,mode:hdr.ai?.mode,pressure:hdr.budget.level};
  if(id!==undefined&&id> (rows.at(-1)?.[0]??-1))rows.push([id,Date.now(),latest.path]);
};
window.prepare=async(data,packets,simulation,seat=false)=>{
  if(simulation){
    const real=window.matchMedia.bind(window);
    const range=Object.assign(new EventTarget(),{matches:true});
    window.testRange=next=>{range.matches=next;range.dispatchEvent(new Event('change'))};
    window.matchMedia=s=>s==='(dynamic-range: high)'?range:real(s);
  }
  const display=await refreshDisplay();
  selectDisplay(display?.displayId??display?.device,display?.device);
  if(window.skipFirstLook)confirmPicture('later');
  window.replaceClip(data,packets);
  savePicture({mode:'original'});
  adjustScreenLight({quality:'电影',enabled:!window.disableLight,reduceFlashes:false});
  roomRoot=createRoot(document.querySelector('#root'));
  roomRoot.render(<><Status/><Theater3DStage view={readCinemaView()} cameraMode="cinema" {...(seat?{cameraMode:'seat'}:{})} activeVideoRef={{current:null}}
    decodedScreenRef={{current:surface}} members={members} myUserId="12" activeSpeakers={[]} houseLightsOn={false}
    animateLights={true} renderPaused={false} roomState={{curtainOpen:true,sourceMode:'webrtc_screenshare'}}
    nativeDanmaku={[]} onPickSeat={()=>{}}/></>);
  await wait(3800);
  return {display:readEquipment().display,extended:matchMedia('(dynamic-range: high)').matches};
};
window.grayChart=async option=>{
  confirmPicture('later'); // Don't sample the optional UI over the chart.
  versions=new Map();rows=[];latest=null;
  const enhance=option!=='off'&&matchMedia('(dynamic-range: high)').matches;
  saveHdrManagement({managed:false,calibrate:option!=='uncal'});
  saveEnhancement(enhance?'smart':'off');
  adjustScreenLight({enabled:option!=='darkroom'});
  const levels=[0,4,8,12,16,24,32,48,64,96,118,128,160,192,224,255];
  const bytes=new Uint8Array(1280*720*1.5).fill(128);
  const black=option==='black'||option==='darkroom';
  for(let y=0;y<720;y++)for(let i=0;i<levels.length;i++){
    const start=y*1280+i*80;
    bytes.fill(black?16:16+Math.round(219*levels[i]/255),start,start+80);
  }
  for(let i=0;i<50;i++){
    receiver.draw(new VideoFrame(bytes,{format:'I420',timestamp:Math.round(++seq*1e6/60),codedWidth:1280,codedHeight:720,
      colorSpace:{transfer:'bt709',primaries:'bt709',matrix:'bt709',fullRange:false}}),ctx);
    await wait(30);
  }
  if(!latest)throw Error('Missing gray chart frames');
  return {active:!!latest.active,path:latest.path,precision:window.roomPrecision};
};
function decode(i){
  decoder.decode(new EncodedVideoChunk({...units[i%units.length],timestamp:Math.round(++seq*1e6/60)}));
}
// Isolated scheduling check. The driver output is a constant gray FP16
// buffer, so none of these frames can be used for quality/performance claims.
window.fixtureDriver=kind=>{
  const buffers=new Map();
  window.driverActions={joint:0,single:0};
  RtxHdrPass.prototype.process=async function(frame,peak,target){
    window.driverActions[target?'joint':'single']++;
    if(target&&kind==='blocked')throw Error('RTX_VSR_INACTIVE');
    const [w,h]=target??[frame.displayWidth,frame.displayHeight];
    if(!buffers.has(w*h))buffers.set(w*h,new Uint16Array(w*h*4).fill(0x3800));
    return buffers.get(w*h);
  };
};
window.run=async(mode,count,slow=false,waitForSr=false)=>{
  if(slow){
    const process=RtxHdrPass.prototype.process;
    RtxHdrPass.prototype.process=async function(...args){
      const data=await process.apply(this,args);
      await wait(21);
      return data;
    };
  }
  decoder?.close();
  failed=null;
  decoder=new VideoDecoder({output:f=>{mark('decoded',Math.round(f.timestamp*60/1e6));receiver.draw(f,ctx)},error:e=>failed=String(e)});
  decoder.configure({codec:'avc1.64002a',codedWidth:1920,codedHeight:1080,optimizeForLatency:true,hardwareAcceleration:'prefer-hardware'});
  versions=new Map();rows=[];
  saveEnhancement(mode);await wait(100);
  decode(0);await wait(240);decode(1);
  for(let t=0;t<160;t++){
    if(failed)throw Error(failed);
    if(latest?.id===seq&&(mode==='off'?!latest.active:latest.active))break;
    await wait(50);
  }
  const cs=surface.hdrFrame?.colorSpace?.toJSON();
  // Keep feeding at 60 fps during native initialization. Do not discard
  // stalls after the measurement has begun, including a fallback to spatial.
  const start=performance.now()+(window.testDelay??100);
  const frameRate=window.inputFPS||60;
  timings={start,gaps:[]};
  const feedDelays=[];
  const tasks=[];
  const observer=new PerformanceObserver(list=>{
    for(const e of list.getEntries())tasks.push([Math.round(e.startTime-start),Math.round(e.duration)]);
  });
  observer.observe({type:'longtask'});
  let first=seq+61,warmup=0;
  for(let i=0;i<count+60+warmup;i++){
    const sleep=start+i*1000/frameRate-performance.now();
    if(sleep>0)await wait(sleep);
    const delay=performance.now()-start-i*1000/frameRate;
    if(delay>30)feedDelays.push([i,Math.round(delay)]);
    decode(i);
    if(waitForSr&&i===warmup+59&&warmup<1200&&
       !(latest?.active&&latest.linear?.[0]>1280&&latest.sr?.state==='active'))warmup++;
  }
  first+=warmup;
  await decoder.flush();await wait(180);
  if(failed)throw Error(failed);
  observer.disconnect();
  const stats={gaps:timings.gaps,tasks,feedDelays,rows:rows.filter(r=>r[0]>=first),warmupFrames:60+warmup,latest,cs,errors:errors.splice(0)};
  if(mode==='smart'){
    comparePicture(true);await wait(120);
    const wasOff=!latest.active;
    comparePicture(false);await wait(160);
    if(!wasOff||!latest.active)throw Error('Compare/recovery failed');
  }
  return stats;
};
// Only delay the cost samples, never the render loop or the display driver.
// This exercises the production overload policy separately from GPU timings.
window.probePressure=async()=>{
  const gpu=cinema.gpu,submitted=gpu.submitted;
  let samples=0;
  gpu.submitted=async function(){
    await submitted.call(gpu);
    if(samples++<3)await wait(28);
  };
  try{
    const {rows,latest}=await window.run('smart',156);
    return {samples,frames:rows.length,paths:[...new Set(rows.map(r=>r[2]))],latest};
  }finally{gpu.submitted=submitted}
};
// Never read back frame data while timing. Replay a fixed frame afterwards.
window.freeze=async(zero=false,index=120)=>{
  const first=seq;
  for(let i=0;i<=index;i++){
    while(decoder.decodeQueueSize>4)await wait(3);
    decode(i);
    await wait(12);
  }
  await decoder.flush();
  for(let i=0;i<100&&latest.id!==first+index+1;i++)await wait(20);
  if(latest.id!==first+index+1)throw Error('stale frame');
  const gpu=cinema.gpu;
  if(!latest.active||!gpu?.linear)return;
  if(zero){
    const d=readEquipment().display;
    gpu.inputSdr(surface.hdrFrame,gpu.version+1,{hdr:true,peak:d.peak,white:d.white},{curve:'off'});
  }
  const device=gpu.device,bytes=1920*1080*8;
  const buf=device.createBuffer({size:bytes,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
  const enc=device.createCommandEncoder();
  enc.copyTextureToBuffer({texture:gpu.linear},{buffer:buf,bytesPerRow:1920*8},[1920,1080]);
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const a=new Uint8Array(buf.getMappedRange());
  const b64=a.toBase64();
  buf.unmap();buf.destroy();
  return b64;
};

// Exercise selected streams through HTMLVideoElement, not the screen decoder.
// Reuse a remuxed public clip locally to avoid signed CDNs expiring between runs.
let movie;
window.loadMovie=async encoded=>{
  movie=document.createElement('video');
  movie.muted=true;
  movie.preload='auto';
  movie.src=URL.createObjectURL(new Blob([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],{type:'video/mp4'}));
  await new Promise((ok,fail)=>{
    movie.onloadeddata=ok;
    movie.onerror=()=>fail(Error('Cannot decode reference clip'));
  });
  URL.revokeObjectURL(movie.src);
  saveEnhancement(matchMedia('(dynamic-range: high)').matches?'smart':'off');
  saveHdrManagement({calibrate:true});
  adjustScreenLight({enabled:true});
  roomRoot.render(<><Status/><Theater3DStage key="selected" view={{distance:'标准',height:'居中'}} cameraMode="cinema"
    activeVideoRef={{current:movie}} members={[]} myUserId="12" activeSpeakers={[]} houseLightsOn={false}
    animateLights={false} renderPaused={false} roomState={{curtainOpen:true,sourceMode:'direct_stream'}}
    nativeDanmaku={[]} onPickSeat={()=>{}}/></>);
  await wait(2300);
  return movie.videoWidth/movie.videoHeight;
};
let sampledTime;
window.movieFrame=async(t,white)=>{
  savePaperWhite(white);
  if(Math.abs(movie.currentTime-t)>.025){
    const presented=new Promise(resolve=>movie.requestVideoFrameCallback((_,info)=>resolve(info.mediaTime)));
    movie.currentTime=t+.01;
    sampledTime=await Promise.race([presented,wait(3500).then(()=>null)]);
  }
  await wait(700);
  if(sampledTime==null||Math.abs(sampledTime-t)>.02)throw Error('Unexpected frame at '+t+': '+sampledTime);
  return {pts:sampledTime,active:latest?.active,path:latest?.path,trace:hdrTrace.report(),
    precision:window.roomPrecision,film:window.management?.filmWhite};
};
