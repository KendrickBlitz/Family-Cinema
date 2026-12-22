import {profile,sequenceDepth,setRoutes,type CodecChecks,type EfficientCodec,type DecodePath} from './videoProfiles';
import {hdrSamples} from './hdrSamples';
import type {DisplayInfo} from './hdrOutput';

type Extensions=Record<EfficientCodec,boolean|null>;
type Report={at:number;key:string;gpu:string;checks:CodecChecks};
type State={display:DisplayInfo|null;report?:Report;phase:'idle'|'pending'|'checking'|'ready'|'failed'};
let state:State={display:null,phase:'idle'};
const listeners=new Set<()=>void>();
export const readEquipment=()=>state;
export function subscribeEquipment(cb:()=>void){listeners.add(cb);return ()=>{listeners.delete(cb)}}
function publish(update:Partial<State>){
  state={...state,...update};
  listeners.forEach(cb=>cb());
}
const storage='syncstage_hdr_check_4';
let serial=0,busy=false,playing=false,requested=false,timer=0;
export function cinemaBusy(value:boolean){
  if(playing===value)return;
  playing=value;
  if(!value&&requested)schedule();
}
function fingerprint(d:DisplayInfo){
  return JSON.stringify([d.device,d.gpu,d.active,d.bits,d.white,d.peak,window.syncstageDesktop?.appVersion,navigator.userAgent]);
}
function schedule(){
  clearTimeout(timer);
  timer=window.setTimeout(()=>void checkEquipment(),2500);
}
export async function refreshDisplay(){
  const host=window.syncstageDesktop;
  if(!host?.viewerDisplay)return null;
  const version=++serial;
  const display=await host.viewerDisplay().catch(()=>null);
  if(version!==serial)return state.display;
  if(display&&state.report&&state.report.key!==fingerprint(display)){
    setRoutes();
    publish({display,report:undefined,phase:'pending'});
    requested=true;
    schedule();
  }else if(JSON.stringify(state.display)!==JSON.stringify(display))publish({display});
  return display;
}
function timed<T>(job:Promise<T>,ms:number){
  let handle:number;
  const limit=new Promise<never>((_,reject)=>{handle=window.setTimeout(()=>reject(Error('timeout')),ms)});
  return Promise.race([job,limit]).finally(()=>clearTimeout(handle));
}
function steps(y:Uint16Array){
  for(let i=0;i<10;i++)if(y[360*1280+i*128+64]!==480+i)return false;
  return true;
}
async function nativeCheck(codec:EfficientCodec,data:Uint8Array,standalone=false){
  const host=window.syncstageDesktop;
  const session=standalone?host?.openD3dDecoder?.(1280,720,codec,true):host?.openHdrDecoder?.(1280,720,codec);
  if(!session)return false;
  try{
    const memory=await timed(session.ready,1800);
    if(!memory)return false;
    new DataView(memory).setUint32(0,data.length,true);
    new Uint8Array(memory,16,data.length).set(data);
    await timed<unknown>(session.frame(1),800);
    return (!standalone||new Uint8Array(memory)[6]===10)&&new Uint8Array(memory)[4]===1 && steps(new Uint16Array(memory,16+2*1024*1024,1280*720));
  }finally{session.close()}
}
async function webCheck(codec:EfficientCodec,data:Uint8Array<ArrayBuffer>,path:DecodePath){
  const config:VideoDecoderConfig={codec:profile(codec,1280,720,true),codedWidth:1280,codedHeight:720,
    hardwareAcceleration:path==='web'?'prefer-hardware':'prefer-software',optimizeForLatency:true};
  if(!(await timed(VideoDecoder.isConfigSupported(config),700)).supported)return null;
  let frame:VideoFrame|undefined;
  const decoder=new VideoDecoder({output:f=>{frame?.close();frame=f},error:()=>{}});
  try{
    decoder.configure(config);
    decoder.decode(new EncodedVideoChunk({type:'key',timestamp:0,data}));
    await timed(decoder.flush(),950);
    if(!frame||frame.displayWidth!==1280||frame.displayHeight!==720||
      String(frame.colorSpace.primaries)!=='bt2020'||String(frame.colorSpace.transfer)!=='pq')return null;
    if(String(frame.format)!=='I420P10')return false;
    const copy=new Uint8Array(frame.allocationSize());
    const [plane]=await timed(frame.copyTo(copy),600);
    return plane.stride===2560&&steps(new Uint16Array(copy.buffer,plane.offset,1280*720));
  }finally{frame?.close();if(decoder.state!=='closed')decoder.close()}
}
function cache(key:string,registered:Extensions){
  try{
    const r:Report=JSON.parse(localStorage.getItem(storage)??'null');
    if(!r||r.key!==key||typeof r.gpu!=='string')return;
    if(r.checks.av1.registered!==registered.av1||r.checks.h265.registered!==registered.h265)return;
    const entries=[r.checks.av1,r.checks.h265];
    if(!entries.every(c=>c&&['web','software','none'].includes(c.web)&&
      [c.independent,c.native,c.encode,c.precision].every(v=>typeof v==='boolean')))return;
    const ttl=entries.some(c=>c.web==='none'||!c.native)?600000:86400000;
    const age=Date.now()-r.at;
    if(age>=0&&age<ttl)return r;
  }catch{/* private storage */}
}
function ready(report:Report){
  setRoutes(report.checks);
  requested=false;
  publish({report,phase:'ready'});
}
export async function checkEquipment(force=false){
  const host=window.syncstageDesktop;
  if(!host?.viewerDisplay||busy)return;
  busy=true;
  clearTimeout(timer);
  const blocked=()=>document.hidden||playing||!host.videoIdle?.();
  const defer=()=>{
    publish({phase:'pending'});requested=true;
    if(!playing)schedule();
  };
  try{
    const info=await refreshDisplay();
    if(!info||!host.videoIdle||!host.probeHardwareCodecs)throw Error('Device unavailable');
    const key=fingerprint(info);
    const registered=await host.videoExtensions?.().catch(()=>null)??{av1:null,h265:null};
    if(!force&&!requested&&info.device){
      const last=cache(key,registered);
      if(last){ready(last);return}
    }
    if(blocked()){defer();return}
    publish({phase:'checking'});
    // Missing hardware encoders do not prevent a viewer from decoding.
    const encoded=await timed(host.probeHardwareCodecs({hdr:true}),5500)
      .catch(()=>({gpu:info.gpu??'',av1:null,h265:null,av1Backend:undefined}));
    const checks={} as CodecChecks;
    for(const codec of ['h265','av1'] as const){
      if(blocked()){defer();return}
      const bytes=Uint8Array.from(atob(hdrSamples[codec]),c=>c.charCodeAt(0));
      const raw=encoded[codec];
      const encode=!!raw&&sequenceDepth(codec,Uint8Array.from(atob(raw),c=>c.charCodeAt(0)))===10;
      let web:DecodePath='web';
      let precision=await webCheck(codec,bytes,web).catch(()=>null);
      if(precision===null&&codec==='av1'){
        web='software';
        precision=await webCheck(codec,bytes,web).catch(()=>null);
      }
      if(blocked()){defer();return}
      const native=await nativeCheck(codec,bytes).catch(()=>false);
      if(blocked()){defer();return}
      const independent=await nativeCheck(codec,bytes,true).catch(()=>false);
      checks[codec]={registered:registered[codec],encode,native,independent,
        backend:codec==='av1'&&encode?encoded.av1Backend:undefined,web:precision===null?'none':web,precision:!!precision};
    }
    if(blocked()||!state.display||fingerprint(state.display)!==key){defer();return}
    const report={at:Date.now(),key,gpu:encoded.gpu,checks};
    if(info.device)try{localStorage.setItem(storage,JSON.stringify(report))}catch{}
    ready(report);
    window.dispatchEvent(new Event('syncstage-retest'));
  }catch{requested=false;publish({phase:'failed'})}
  finally{busy=false}
}
