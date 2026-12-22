// Instrument the actual Theater3DStage in the isolated WebView benchmark only.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {Theater3DStage} from '../src/components/Theater3DStage';
import {savePicture} from '../src/hooks/usePicture';
import {config} from '../src/utils/webcodecsScreen';
import {readCinemaView} from '../src/utils/cinemaView';
import {RtxPass} from '../src/utils/rtxPass';

const canvas=document.createElement('canvas');
canvas.width=1280;canvas.height=720;
const ctx=canvas.getContext('2d',{alpha:false});
const surface={canvas,revision:0};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const members=[12,2,8,19].map(id=>({seatId:id,userId:String(id),nickname:'Seat '+id}));
const stage=createRoot(document.getElementById('root'));
let decoder,units,last=-1,error,mode,transport,versionMap,rows,raw=0;
const original=RtxPass.prototype.init;
RtxPass.prototype.init=function(...args){
  this.useTextures=transport!=='rgba'&&this.useTextures;
  original.apply(this,args);
  if(window.testFallback && this.session?.texture)
    this.session.exchange=async()=>{throw Error('simulated loss')};
};
window.hallFrame=(rev,input,rtx,mat,renderer)=>{
  if(!input||!versionMap)return;
  versionMap.set(input.version,rev);
  const current=rtx?.material===mat&&!!mat;
  const id=current?versionMap.get(rtx.completed):rev;
  if(!current)raw++;
  if(id!==undefined&&id>last){
    last=id;
    rows.push([id,performance.timeOrigin+performance.now(),current?rtx.transport:'filter',current?rtx.ms:0]);
  }
  if(window.shot && id===surface.revision && (mode==='original'||current||rtx?.failed==='unsupported')){
    window.picture=renderer.domElement.toDataURL();
    window.shot=false;
  }
  window.stat={id,source:rev,version:input.version,engine:rtx?.engine,failed:rtx?.failed,transport:rtx?.transport,
    current,x:rtx?.x,y:rtx?.y,ms:rtx?.ms,err:error,w:renderer.domElement.width,h:renderer.domElement.height};
};
window.clipHall=async(data,packets)=>{
  const source=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
  units=packets.map(([size,pos,key])=>({type:key?'key':'delta',data:source.subarray(pos,pos+size)}));
  surface.sample={bitsPerPixel:source.length*8/(180*1280*720),fps:60};
  stage.render(<Theater3DStage view={readCinemaView()} cameraMode={window.camera||'cinema'} activeVideoRef={{current:null}}
    decodedScreenRef={{current:surface}} members={members} myUserId="12" activeSpeakers={[]} houseLightsOn={false}
    animateLights={true} renderPaused={false} roomState={{curtainOpen:true,sourceMode:'webrtc_screenshare'}}
    nativeDanmaku={[]} onPickSeat={()=>{}}/>);
  // Let the curtain, seat interpolation and projection settle before grabbing the first reference.
  await sleep(5700);
  return true;
};
let seq=0;
function decode(i){
  decoder.decode(new EncodedVideoChunk({...units[i%units.length],timestamp:++seq}));
}
const reset=()=>{rows=[];versionMap=new Map();last=-1;raw=0};
window.beginHall=async(name,path)=>{
  mode=name;transport=path;error=null;
  savePicture({mode:'original'});await sleep(150);
  decoder?.close();
  decoder=new VideoDecoder({output:f=>{
    ctx.drawImage(f,0,0);surface.revision=f.timestamp;f.close();
  },error:e=>error=String(e)});
  decoder.configure(config('av1',1280,720));
  cursor=0;reset();savePicture({mode,protect:true});decode(0);
  const t=performance.now();
  while(performance.now()-t<20000){
    await sleep(35);
    if(error||window.stat?.failed)break;
    if(window.stat?.id===seq && (mode==='original'||window.stat.current))break;
  }
  return {init:performance.now()-t,...window.stat,error};
};
window.playHall=async count=>{
  reset();
  const first=seq+1,base=performance.now()+60;
  for(let i=0;i<count+90;i++){
    const delay=base+i*1000/60-performance.now();
    if(delay>0)await sleep(delay);
    decode(i);
  }
  await decoder.flush();await sleep(180);
  if(error)throw Error(error);
  return {rows:rows.filter(r=>r[0]>=first+90),stat:window.stat,raw};
};
let cursor=0;
window.freezeHall=async (frame,ref,sequence=false)=>{
  if(ref){
    if(canvas.width!==1920){canvas.width=1920;canvas.height=1080;}
    const image=new VideoFrame(Uint8Array.from(atob(ref),c=>c.charCodeAt(0)),{
      format:'I420',codedWidth:1920,codedHeight:1080,timestamp:++seq,
      colorSpace:{matrix:'bt709',transfer:'bt709',primaries:'bt709',fullRange:false}});
    ctx.drawImage(image,0,0);image.close();surface.revision=seq;
  }else{
    if(!sequence||frame<=cursor)cursor=0;
    for(let i=cursor;i<=frame;i++){decode(i);if(i%4===0)await sleep(15)}
    cursor=frame+1;
    // A flush requires the next chunk to be a key frame.
    if(!sequence)await decoder.flush();
    for(let i=0;i<200&&surface.revision!==seq;i++)await sleep(5);
    if(surface.revision!==seq)throw Error('missing target frame');
  }
  await sleep(sequence?55:250);
  window.picture=null;window.shot=true;
  for(let i=0;i<150&&!window.picture;i++)await sleep(20);
  return window.picture;
};
