import {canTryD3d,HdrDecode} from './hdrDecode';
import {config,webDecoderSupported,recordIndependent} from './webcodecsScreen';
import {samples} from './decoderSamples';
import {codecs} from './smartCodec';

let cached:{at:number;probe:Promise<number[]>}|undefined;
if(typeof window!=='undefined'&&window.addEventListener)
  window.addEventListener('syncstage-retest',()=>{cached=undefined});
// Use owned test patterns. Do not touch live media, the desktop, or the room decoder.
async function standalone(i:number,busy:()=>boolean){
  const w=i<3?1920:2560,h=i<3?1080:1440,codec=codecs[i%3];
  if(codec==='h264'||!canTryD3d(codec,w,h)||busy()||!window.syncstageDesktop?.videoIdle?.())return -1;
  const bytes=Uint8Array.from(atob(samples[i]),x=>x.charCodeAt(0));
  const worker=new HdrDecode();
  const ms=await new Promise<number>(resolve=>{
    let n=0,start=0;
    const times:number[]=[];
    const timer=setTimeout(()=>done(-1),1800);
    function done(value:number){
      clearTimeout(timer);
      worker.close();
      resolve(value);
    }
    function send(){
      worker.accept({bytes,frameId:n,timestampUs:n*16667,width:w,height:h,keyframe:true});
    }
    worker.open(w,h,codec,picture=>{
      const ok=picture.displayWidth===w&&picture.displayHeight===h&&picture.format==='NV12';
      picture.close();
      if(!ok||busy())return done(-1);
      if(n)times.push(performance.now()-start);
      if(++n===13)return done(Math.max(.1,Math.round(times.sort((a,b)=>a-b)[6]*10)/10));
      start=performance.now();
      queueMicrotask(send);
    },()=>done(-1),true,true);
    if(worker.isOpen)send();
  });
  recordIndependent(codec,w,h,ms);
  return ms;
}
async function trial(i:number,busy:()=>boolean){
  const w=i<3?1920:2560,h=i<3?1080:1440;
  if(!await webDecoderSupported(codecs[i%3],w,h))return -1;
  const options=config(codecs[i%3],w,h);
  if(options.hardwareAcceleration==='prefer-software'&&canTryD3d(codecs[i%3],w,h)){
    const native=await standalone(i,busy);
    if(native>0)return native;
  }
  const bytes=Uint8Array.from(atob(samples[i]),x=>x.charCodeAt(0));
  const times:number[]=[];
  let error=false,outputs=0;
  const decoder=new VideoDecoder({output:picture=>{
    if(picture.codedWidth<w||picture.codedHeight<h)error=true;
    outputs++;
    picture.close();
  },error:()=>{error=true}});
  let timer:number|undefined;
  try{
    const fail=new Promise<never>((_,reject)=>{timer=window.setTimeout(()=>reject(Error('slow probe')),650)});
    decoder.configure(options);
    // Flushing every frame measures repeated decoder resets. Measure sustained
    // throughput in short batches and include draining the pipeline once per batch.
    for(let batch=0;batch<4;batch++){
      const start=performance.now();
      for(let n=0;n<6;n++)decoder.decode(new EncodedVideoChunk({
        timestamp:(batch*6+n)*16667,type:'key',data:bytes
      }));
      await Promise.race([decoder.flush(),fail]);
      if(error||outputs!==(batch+1)*6)return -1;
      if(batch)times.push((performance.now()-start)/6);
    }
    return Math.max(.1,Math.round(times.sort((a,b)=>a-b)[1]*10)/10);
  } finally {
    window.clearTimeout(timer);
    if(decoder.state!=='closed')decoder.close();
  }
}
export function cachedDecoders(){
  if(cached && performance.now()-cached.at<600000)return cached.probe;
}
export function verifyDecoders(busy:()=>boolean){
  if(cached && performance.now()-cached.at<600000)return cached.probe;
  const probe=(async()=>{
    const times=Array<number>(6).fill(0);
    for(const i of [0,2,1,3,5,4]){
      if(busy()){cached=undefined;break}
      times[i]=await trial(i,busy).catch(()=>-1);
      if(times[i]<0)times[i]=await standalone(i,busy).catch(()=>-1);
    }
    return times;
  })();
  if(!busy())cached={at:performance.now(),probe};
  return probe;
}
