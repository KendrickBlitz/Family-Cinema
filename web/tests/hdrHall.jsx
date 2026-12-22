import React from 'react';
import {createRoot} from 'react-dom/client';
import {Theater3DStage} from '../src/components/Theater3DStage';
import {textureUploads} from '../src/utils/cinemaVideoTexture';
import {HdrDecode} from '../src/utils/hdrDecode';
import {ScreenDecoder} from '../src/utils/webcodecsScreen';
import {readCinemaView} from '../src/utils/cinemaView';
import {saveHdr,useHdrStatus} from '../src/hooks/useHdr';
import {checkEquipment,readEquipment} from '../src/utils/hdrCapabilities';
window.probe38=async force=>{await checkEquipment(force);return readEquipment()};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const members=[12,2,8,19].map(id=>({seatId:id,userId:String(id),nickname:'Seat '+id}));
const activeVideoRef={current:null},decodedScreenRef={current:null};
const receiver=new ScreenDecoder(surface=>decodedScreenRef.current=surface,()=>{});
const ctx=receiver.surface.canvas.getContext('2d',{alpha:false});
window.warnings=[];
const warn=console.warn;
console.warn=(...args)=>{window.warnings.push(args.map(String).join(' '));warn(...args)};
function Status(){window.report=useHdrStatus();return null}
createRoot(document.getElementById('root')).render(<>
  <Status/><Theater3DStage view={readCinemaView()} cameraMode="cinema" activeVideoRef={activeVideoRef}
    decodedScreenRef={decodedScreenRef} members={members} myUserId="12" activeSpeakers={[]} houseLightsOn={false}
    animateLights={true} renderPaused={false} roomState={{curtainOpen:true,sourceMode:'webrtc_screenshare'}}
    nativeDanmaku={[]} onPickSeat={()=>{}}/></>);
window.feed=async(bytes,codec,hardwareAcceleration)=>{
  receiver.reset();
  const decoder=new VideoDecoder({output:frame=>receiver.draw(frame,ctx),error:e=>console.warn(e)});
  decoder.configure({codec,codedWidth:1280,codedHeight:720,hardwareAcceleration,optimizeForLatency:true});
  decoder.decode(new EncodedVideoChunk({timestamp:1000,type:'key',data:Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))}));
  await decoder.flush();decoder.close();
  await sleep(320);
  return receiver.surface.hdrFrame?.colorSpace.toJSON();
};
window.streamTest=async(bytes,codec)=>{
  receiver.reset();
  const rev=receiver.surface.revision;
  receiver.push(codec,{width:1280,height:720,timestampUs:100,keyframe:true,frameId:1,
    bytes:Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))});
  if(receiver.decoder?.state==='configured')await receiver.decoder.flush();
  for(let i=0;i<120&&receiver.independent&&receiver.surface.revision===rev;i++)await sleep(20);
  if(receiver.surface.revision===rev)throw Error('no picture '+JSON.stringify(window.warnings.slice(-5)));
  await sleep(450);
};
window.nativeTest=async(bytes,codec)=>{
  const data=Uint8Array.from(atob(bytes),c=>c.charCodeAt(0));
  await window.streamTest(bytes,codec);
  const results=[];
  for(let n=0;n<40&&receiver.precise&&!receiver.precise.memory;n++)await sleep(50);
  results.push([!!receiver.precise,!!receiver.precise?.memory,receiver.retryHdrAt[codec],document.hidden]);
  if(window.failFirst&&receiver.precise?.session){
    window.failFirst=false;
    receiver.precise.session.frame=()=>Promise.reject(Error('forced cold start failure'));
  }
  for(let i=2;i<=6;i++){
    const rev=receiver.surface.revision,start=performance.now();
    receiver.push(codec,{width:1280,height:720,timestampUs:i*16667,keyframe:true,frameId:i,bytes:data});
    while(receiver.surface.revision===rev&&performance.now()-start<600)await sleep(2);
    results.push([receiver.surface.nativeHdr,receiver.surface.hdrFrame?.format,performance.now()-start]);
    if(!receiver.surface.nativeHdr){
      for(let n=0;n<40&&receiver.precise&&!receiver.precise.memory;n++)await sleep(50);
    }
  }
  window.lastKey={codec,unit:{bytes:data,width:1280,height:720,keyframe:true}};
  return results;
};
window.videoTest=async()=>{
  const video=document.createElement('video');
  video.muted=true;video.src='./sample.mp4';
  await new Promise((res,rej)=>{video.onloadeddata=res;video.onerror=()=>rej(Error(video.error.message))});
  activeVideoRef.current=video;decodedScreenRef.current=null;
  await sleep(550);
  try{
    const f=new VideoFrame(video,{timestamp:1});
    const data={format:f.format,color:f.colorSpace.toJSON(),id:window.hdr?.id,src:window.hdr?.src};
    f.close();return data;
  }catch(e){return String(e)}
};
window.inspect=async mode=>{
  saveHdr(mode);
  await sleep(400);
  window.requestMask=true;await sleep(70);
  const gpu=window.hdr?.gpu;
  let samples=[];
  if(gpu?.linear){
    const device=gpu.device, buf=device.createBuffer({size:10240,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
    const encoder=device.createCommandEncoder();
    encoder.copyTextureToBuffer({texture:gpu.linear,origin:[0,360,0]},{buffer:buf,bytesPerRow:10240},[1280,1]);
    device.queue.submit([encoder.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const words=new Float16Array(buf.getMappedRange());
    samples=Array.from({length:10},(_,i)=>words[(i*128+64)*4]);
    buf.unmap();buf.destroy();
  }
  return {mode,status:window.report,samples,mask:window.mask,errors:window.warnings.splice(0,3),
    display:await window.syncstageDesktop?.viewerDisplay?.(),extended:matchMedia('(dynamic-range: high)').matches};
};
window.hallFrame=(hdr,renderer,texture)=>{
  window.hdr=hdr;
  if(window.timing && texture){
    const timing=window.timing;
    const id=Math.round(receiver.surface.timestampUs/16667);
    if(id>=62 && id<182)timing.versions.set(texture.version,id);
    const uploads=textureUploads.get(receiver.surface.canvas);
    const displayed=receiver.surface.hdrInput?timing.versions.get(hdr.gpu?.version):
      uploads!==timing.uploads&&id>=62&&id<182?id:undefined;
    timing.uploads=uploads;
    if(displayed!==undefined&&!timing.presented.has(displayed)){
      timing.presented.add(displayed);
      timing.times.push(performance.now());
    }
  }
  if(!window.requestMask)return;
  window.requestMask=false;
  const gl=renderer.getContext(),p=new Uint8Array(4);
  gl.readPixels(gl.drawingBufferWidth>>1,gl.drawingBufferHeight>>1,1,1,gl.RGBA,gl.UNSIGNED_BYTE,p);
  window.mask=Array.from(p);
};

import {adjustScreenLight} from '../src/hooks/useScreenLight';
window.failNative=async()=>{
  const session=receiver.precise?.session;
  if(!session)throw Error('No active native decoder');
  session.frame=()=>Promise.reject(Error('forced test failure'));
  const rev=receiver.surface.revision;
  const base=window.lastKey;
  receiver.push(base.codec,{...base.unit,frameId:receiver.lastId+1,timestampUs:10000000});
  for(let n=0;n<100&&receiver.surface.revision===rev;n++)await sleep(10);
  return {recovered:receiver.surface.revision>rev&&!receiver.surface.nativeHdr,closed:!receiver.precise};
};
window.lightTest=async()=>{
  receiver.reset();
  const w=1280,h=720;
  const frame=(level,right=level)=>{
    const pixels=new Uint16Array(w*h*1.5).fill(512);
    pixels.fill(level,0,w*h);
    if(right!==level)for(let j=0;j<h;j++)pixels.fill(right,j*w+w/2,j*w+w);
    const f=new VideoFrame(pixels,{format:'I420P10',timestamp:Math.round(performance.now()*1000),codedWidth:w,codedHeight:h,
      colorSpace:{transfer:'pq',matrix:'bt2020-ncl',primaries:'bt2020',fullRange:false}});
    receiver.draw(f,ctx);
  };
  const sample=()=>{
    const probes=window.hdr.gpu?.light?.current?.data;
    if(!probes)throw Error('missing probes '+JSON.stringify([window.report,window.warnings]));
    const [renderer,target,gentle]=window.probeField;
    const data=new Uint8Array(target.width*target.height*4);
    renderer.readRenderTargetPixels(target,0,0,target.width,target.height,data);
    let sum=0;
    for(let i=0;i<20*12*6;i++)sum+=(data[4*i]/255)**2;
    return {left:probes[4*16*4],right:probes[(4*16+15)*4],field:+(sum/1440).toFixed(7),gentle};
  };
  const test=async(a,b=a,delay=480)=>{frame(a,b);await sleep(delay);return sample()};
  const dark=await test(64),mid=await test(512),flash=await test(940),split=await test(940,64);
  const black=await test(64,64,1150);
  adjustScreenLight({reduceFlashes:true});
  const gentle=await test(940,940,140);
  adjustScreenLight({enabled:false});
  await sleep(120);
  const disabled=!window.hdr.gpu?.light;
  adjustScreenLight({reduceFlashes:false,enabled:true});
  return {dark,mid,flash,split,black,gentle,disabled};
};

window.hdrMovie=async(codec,base64,packets,transport)=>{
  receiver.clearRoutes();
  const prototype=HdrDecode.prototype;
  const open=prototype.open;
  if(transport==='mapped')prototype.open=function(...args){args[7]=false;return open.apply(this,args)};
  const data=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
  const make=(idx,id)=>{
    const [pos,size,key]=packets[idx];
    return {frameId:id,timestampUs:Math.round(16667*id),width:1920,height:1080,keyframe:key,bytes:data.slice(pos,pos+size)};
  };
  window.lastKey={codec,unit:make(0,1)};
  receiver.reset();
  receiver.push(codec,make(0,1));
  if(receiver.decoder)await receiver.decoder.flush();
  else for(let i=0;i<120&&receiver.independent?.depth;i++)await sleep(20);
  for(let i=0;i<80&&receiver.precise&&!receiver.precise.memory;i++)await sleep(30);
  const send=async(first,id,count)=>{
    const start=performance.now();
    for(let i=0;i<count;i++){
      const t=start+i*1000/60;
      while(performance.now()<t-.8)await sleep(Math.max(0,t-performance.now()-1));
      receiver.push(codec,make(first+i,id+i));
    }
  };
  // Warm the driver and GPU with the first GOP, then measure two GOPs.
  await send(0,2,60);
  const decoded=new Set();
  const present=receiver.present;
  receiver.present=surface=>{
    if(surface.timestampUs>=62*16667)decoded.add(surface.timestampUs);
    present(surface);
  };
  await sleep(65);
  const before=receiver.independent?.sharedFrames??0;
  window.timing={times:[],versions:new Map(),presented:new Set()};
  await send(60,62,120);
  await sleep(110);
  const {times}=window.timing;
  window.timing=null;
  receiver.present=present;
  prototype.open=open;
  const shared=(receiver.independent?.sharedFrames??0)-before;
  let mae,colors,referenceMae;
  if(transport){
    const ctx=receiver.surface.canvas.getContext('2d');
    const pixels=ctx.getImageData(0,0,1920,1080).data;
    colors=Array.from({length:6},(_,i)=>Array.from(pixels.slice((1920*500+100+i*320)*4,(1920*500+100+i*320)*4+3)));
    let delta=0;
    for(let i=0,k=0;i<pixels.length;i+=4)
      for(let j=0;j<3;j++)delta+=Math.abs(pixels[i+j]-window.reference[k++]);
    referenceMae=+(delta/(1920*1080*3)).toFixed(3);
    if(transport==='mapped')window.baseline=pixels;
    else{
      let sum=0;
      for(let i=0;i<pixels.length;i++)sum+=Math.abs(pixels[i]-window.baseline[i]);
      mae=+(sum/(1920*1080*3)).toFixed(3);
    }
  }
  return {codec,transport,shared,mae,referenceMae,colors,decoded:decoded.size,screen:times.length,
    fps:+((times.length-1)*1000/(times.at(-1)-times[0])).toFixed(2),
    maxGap:Math.max(...times.slice(1).map((x,i)=>x-times[i])),status:window.report,
    warnings:window.warnings.splice(0,10).filter(e=>/HDR|D3D11VA/.test(e))};
};
