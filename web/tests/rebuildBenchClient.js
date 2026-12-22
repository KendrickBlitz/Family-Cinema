import { WebGLRenderer, MeshBasicMaterial, Mesh, PlaneGeometry, Scene, OrthographicCamera } from 'three';
import { CinemaCanvasTexture, bindCinemaTexture } from '../src/utils/cinemaVideoTexture';
import { createPicturePass } from '../src/utils/picturePass';
import { presets } from '../src/utils/picture';
import { ReceiverSR } from '../src/utils/receiverSR';
import { RtxPass } from '../src/utils/rtxPass';
import { Reconstruction, ScreenMeter } from '../src/utils/reconstruction';
import { config } from '../src/utils/webcodecsScreen';

const view={width:1920,height:1080};
const renderer=new WebGLRenderer({antialias:false});
renderer.setSize(view.width,view.height);
document.body.replaceChildren(renderer.domElement);
const gl=renderer.getContext();
const scene=new Scene(),camera=new OrthographicCamera(-1,1,1,-1,.1,2);
camera.position.z=1;
const mat=new MeshBasicMaterial({fog:false,toneMapped:false});
const plane=new Mesh(new PlaneGeometry(2,2),mat);
scene.add(plane);
const pass=createPicturePass(renderer);
const original=document.createElement('canvas');
const ctx=original.getContext('2d',{alpha:false});
const sleep=t=>new Promise(done=>setTimeout(done,t));
let texture,units,width,height,sample,decoder,fail,received,output;
const stamp=()=>performance.timeOrigin+performance.now();

function start(callback){
  fail=null;received=0;output=-1;
  decoder?.close();
  decoder=new VideoDecoder({output:frame=>{
    try{ctx.drawImage(frame,0,0);received++;callback(frame.timestamp)}
    catch(e){fail=String(e)}finally{frame.close()}
  },error:e=>fail=String(e)});
  decoder.configure(config('av1',width,height));
}
function decode(i){
  const frame=units[i%units.length];
  decoder.decode(new EncodedVideoChunk({timestamp:i,type:frame.type,data:frame.data}));
}
function draw(filter){
  plane.material=filter?pass.draw(texture,width,height,filter,view):mat;
  renderer.render(scene,camera);
}
window.clip=(w,h,encoded,packets)=>{
  width=original.width=w;height=original.height=h;
  const bytes=Uint8Array.from(atob(encoded),s=>s.charCodeAt(0));
  const meter=new ScreenMeter();
  units=packets.map(([size,pos,key],i)=>{
    meter.add(i*1000/60,size,w,h,'av1');
    return {type:key?'key':'delta',data:bytes.subarray(pos,pos+size)};
  });
  sample=meter.sample;
  texture?.dispose();
  texture=new CinemaCanvasTexture(original);
  bindCinemaTexture(mat,texture);
  return sample;
};

// Read only during the separate offline quality sweep. Never stall the timed run.
const pixels=new Uint8Array(view.width*view.height*4);
async function read(){
  gl.readPixels(0,0,view.width,view.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
  const luma=new Uint8Array(view.width*view.height);
  for(let y=0;y<view.height;y++){
    let p=(view.height-y-1)*view.width*4;
    for(let x=0;x<view.width;x++,p+=4)
      luma[y*view.width+x]=Math.round(16+(pixels[p]*.2126+pixels[p+1]*.7152+pixels[p+2]*.0722)*219/255);
  }
  const stream=new Blob([luma]).stream().pipeThrough(new CompressionStream('deflate'));
  const bytes=new Uint8Array(await new Response(stream).arrayBuffer());
  let str='';
  for(let i=0;i<bytes.length;i+=8192)str+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(str);
}
window.initQuality=()=>{
  start(i=>output=i);
  const policy=new Reconstruction();
  return policy.choose(0,texture.id,width,height,view.width,view.height,sample).filter;
};
window.sampleQuality=async(i,filters)=>{
  decode(i);
  for(let j=0;j<500 && output!==i && !fail;j++)await sleep(1);
  if(fail||output!==i)throw Error(fail||'decode timeout '+i);
  if(!filters)return [];
  texture.needsUpdate=true;
  const results=[];
  for(const filter of filters){
    draw(filter);
    results.push(await read());
  }
  if(gl.getError())throw Error('GL readback error');
  return results;
};
window.playBench=async(smart,count)=>{
  const policy=new Reconstruction();
  const meter=new ScreenMeter();
  let last=-1,latest=-1,raf,updated=0,enhanced=0;
  const display=[];
  pass.release();
  const onUpdate=texture.onUpdate;
  texture.onUpdate=()=>{updated++;onUpdate()};
  start(i=>{latest=i});
  const render=now=>{
    raf=requestAnimationFrame(render);
    const strategy=smart?policy.choose(now,texture.id,width,height,view.width,view.height,meter.sample):null;
    if(last===latest)return;
    last=latest;
    texture.needsUpdate=true;
    draw(strategy?.filter);
    display.push([last,stamp(),!!strategy?.filter]);
    if(strategy?.filter)enhanced++;
  };
  raf=requestAnimationFrame(render);
  try{
    const base=performance.now()+20;
    for(let i=0;i<count+120;i++){
      const delay=base+1000*i/60-performance.now();
      if(delay>0)await sleep(delay);
      if(fail)throw Error(fail);
      meter.add(performance.now(),units[i%units.length].data.length,width,height,'av1');
      decode(i);
    }
    await decoder.flush();await sleep(100);
    if(fail||gl.getError()||updated!==display.length)throw Error(fail||'inconsistent screen upload');
    return {display,enhanced,received,updated};
  }finally{cancelAnimationFrame(raf);texture.onUpdate=onUpdate}
};

// Force each candidate only in the isolated lab. Count unique *output* uploads,
// excluding repeats of a decoded source when a late result arrives.
let ai, engine, policy, protect, auto;
function automatic(t){
  const selected=auto.choose(t,engine.slice(5),texture.id,width,height,1920,1080,sample,texture.version);
  if(ai&&ai.engine!==selected){ai.release();ai=null}
  if(selected&&!ai)ai=new RtxPass(selected);
}
function drawEngine(t){
  if(ai){
    const material=ai.draw(texture,width,height,1920,1080,protect,t);
    if(ai.failure)throw Error(engine+' '+ai.failure);
    if(material){
      plane.material=material;
      renderer.render(scene,camera);
      return true;
    }
  }
  const f=engine==='original'?null:engine==='auto-quality'?presets.quality:policy.choose(t,texture.id,width,height,1920,1080,sample).filter;
  draw(f);
  return !ai && !!f;
}
window.beginSR=async (name,enableProtection=true)=>{
  protect=enableProtection;
  ai?.release();ai=null;
  pass.release();
  engine=name;policy=new Reconstruction();auto=name.startsWith('auto-')?new ReceiverSR():null;
  start(i=>output=i);
  decode(0);
  for(let i=0;i<500&&output!==0&&!fail;i++)await sleep(2);
  if(fail||output!==0)throw Error(fail||'init decode');
  texture.needsUpdate=true;
  const t=performance.now();
  if(['gaming','rtx'].includes(name)){
    ai=new RtxPass(name);
    for(let i=0;i<4000;i++){
      if(drawEngine(performance.now()))break;
      await sleep(5);
    }
    if(!ai.ready)throw Error('no native output');
  }else drawEngine(performance.now());
  return performance.now()-t;
};
window.qualitySR=async(i,take)=>{
  if(i)decode(i);
  for(let j=0;j<500&&output!==i&&!fail;j++)await sleep(1);
  if(fail||output!==i)throw Error(fail||'decode timeout');
  if(!take)return;
  texture.needsUpdate=true;
  drawEngine(performance.now());
  if(ai){
    for(let j=0;j<500&&ai.busy;j++)await sleep(1);
    if(!drawEngine(performance.now())||ai.busy||ai.submitted!==texture.version)throw Error('no matching SR output');
  }
  if(gl.getError())throw Error('GL error');
  if(take==='blind')return renderer.domElement.toDataURL('image/png');
  return read();
};
window.perfSR=async(count)=>{
  const display=[];
  let latest=-1,last=-1,raf,rawVersion=-1,enhancedVersion=-1;
  const ids=new Map();
  start(i=>{latest=i});
  const render=now=>{
    if(fail)return;
    raf=requestAnimationFrame(render);
    try{
      if(latest===-1)return;
      if(auto)automatic(now);
      if(last!==latest){
        last=latest;
        texture.needsUpdate=true;
        ids.set(texture.version,last);
      }else if(!ai)return;
      const enhanced=drawEngine(now);
      if(ai){
        // When submitting a newer input, the ready texture still represents the previous one.
        if(enhanced){
          if(enhancedVersion===ai.output.version)return;
          enhancedVersion=ai.output.version;
        }else if(rawVersion===texture.version)return;
      }
      rawVersion=texture.version;
      const shown=ai&&enhanced?ids.get(ai.completed):last;
      if(shown>=0 && (!display.length||shown>display.at(-1)[0]))display.push([shown,stamp(),+enhanced,ai?.ms||0,
        enhanced&&ai?ai.engine:'',auto?.gpu?.load,auto?.policy.reason]);
    }catch(e){fail=String(e)}
  };
  raf=requestAnimationFrame(render);
  try{
    const base=performance.now()+20;
    for(let i=0;i<count+90;i++){
      const delay=base+i*1000/60-performance.now();
      if(delay>0)await sleep(delay);
      if(fail)throw Error(fail);
      decode(i);
    }
    await decoder.flush();await sleep(120);
    if(fail||gl.getError()||received!==count+90)throw Error(fail||'flush failed');
    return display.filter(row=>row[0]>=90);
  }finally{cancelAnimationFrame(raf)}
};
window.endSR=()=>{ai?.release();ai=null;};
