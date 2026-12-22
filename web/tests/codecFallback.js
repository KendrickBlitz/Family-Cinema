// In-process delivery with real WGC, MFT, shared buffers and decoder workers.
// Simulate a receiver without either efficient WebCodecs profile.
import {RoomEvent} from 'livekit-client';
import {verifyDecoders} from '../src/utils/decoderProbe';
import {AVC_TOPIC,VIDEO_TOPIC,receiveScreen,efficientReceiveMask} from '../src/utils/webcodecsScreen';
import {publishNativeScreen} from '../src/utils/nativeScreenShare';
import {HdrDecode} from '../src/utils/hdrDecode';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function room(identity){
  const events=new Map();
  return {state:'connected',localParticipant:{identity,sid:identity},remoteParticipants:new Map(),
    on(name,cb){if(!events.has(name))events.set(name,new Set());events.get(name).add(cb);return this},
    off(name,cb){events.get(name)?.delete(cb);return this},
    send(data,peer,topic){events.get(RoomEvent.DataReceived)?.forEach(cb=>cb(data,peer,null,topic))}};
}
const Web=VideoDecoder;
window.VideoDecoder=class extends Web{
  static isConfigSupported(c){return c.codec.startsWith('avc')?Web.isConfigSupported(c):Promise.resolve({supported:false})}
  configure(c){if(!c.codec.startsWith('avc'))throw Error('disabled');super.configure(c)}
};
const errors=[];
console.warn=(...a)=>errors.push(a.map(String).join(" "));
window.verifyCompat=async()=>{
  const before=await efficientReceiveMask();
  const timings=await verifyDecoders(()=>false);
  const after=await efficientReceiveMask();
  return {before,after,timings,errors:errors.splice(0)};
};
const accept=HdrDecode.prototype.accept;
let crash=false;
HdrDecode.prototype.accept=function(frame){
  if(crash&&this.standalone&&this.session){this.session.close();crash=false}
  return accept.call(this,frame);
};
window.compat=async(pid,codec,still)=>{
  const api=window.syncstageDesktop;
  const src=(await api.captureCatalog()).items.find(s=>s.kind==='window'&&s.className==='CinemaBenchD3D'&&s.id.endsWith(':p'+pid));
  if(!src)throw Error('Missing local fixture');
  const tx=room('host'),rx=room('viewer'),notices=[],keys=[];
  let requested=0,first=0,at=0,last=0,gap=0,initial=0,avc=0,wire=0;
  tx.remoteParticipants.set('viewer',rx.localParticipant);
  rx.remoteParticipants.set('host',tx.localParticipant);
  tx.localParticipant.publishData=async(data,{topic})=>{
    if(topic===VIDEO_TOPIC){
      wire=data[2];
      if(data[3]&1&&!data[8]&&!data[9])keys.push(wire);
    }
    rx.send(data,tx.localParticipant,topic);
  };
  rx.localParticipant.publishData=async(data,{topic})=>{
    if(topic===AVC_TOPIC){requested++;at=performance.now()}
    tx.send(data,rx.localParticipant,topic);
  };
  await api.prepareCapture({sourceId:src.id,audioMode:'none'});
  const share=publishNativeScreen({room:tx,codec,sourceId:src.id,width:1920,height:1080,fps:60,bitrate:8000000,
    reliableRelay:true,passphrase:'fixture'},()=>{},()=>{},e=>notices.push(String(e)),s=>notices.push(s));
  share.setPolicy(true,false);
  const stop=receiveScreen(rx,'fixture',()=> 'host',s=>{
    if(!s)return;
    if(wire===3){
      if(!first){first=performance.now();gap=first-last}
      avc++;
    }else {initial++;last=performance.now()}
  },s=>notices.push(s));
  try{
    await share.ready;
    for(let i=0;i<100&&initial<45;i++)await sleep(40);
    if(initial<45||requested)throw Error("Premature fallback "+JSON.stringify({initial,requested,notices,errors}));
    if(still)await window.freezeFixture();
    const fault=performance.now();
    crash=true;
    if(still)tx.send(new Uint8Array(),rx.localParticipant,'syncstage-webcodecs-pli');
    for(let i=0;i<125&&avc<(still?1:20);i++)await sleep(40);
    return {errors:errors.splice(0),codec,initial,avc,requested,keys,notices,requestToPictureMs:first-at,faultToPictureMs:first-fault,gap};
  }finally{stop();await share.close();crash=false}
};
