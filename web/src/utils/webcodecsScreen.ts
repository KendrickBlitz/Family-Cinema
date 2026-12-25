import {hdrPacket,hdrTopic,hdrAnswer,parseHdr,sessionState} from './hdrSession';
import { Room, RoomEvent, type RemoteParticipant } from 'livekit-client';
import { ScreenMeter, type ScreenSample } from './reconstruction';
import {profile,routeFor,sequenceDepth} from './videoProfiles';
import { HdrDecode, canTryD3d } from './hdrDecode';
import { hdrSignal } from './textureTransport';
import { textureUploads } from './cinemaVideoTexture';
import { ScreenGaps, patchTopic } from './screenRepair';
import { FrameQueue } from './screenPlayout';
import { pairMedia } from './pairMedia';
import { receipt, RECEIPT_TOPIC, ScreenRecovery } from './screenRecovery';
import { deriveRoomCryptoKey } from './e2eeCrypto';

export type ScreenCodec = 'h265' | 'av1' | 'h264';
// Immutable wire IDs. Existing clients reject the new type rather than
// trying to feed AVC access units to their HEVC or AV1 decoder.
const format={h265:1,av1:2,h264:3} as const;
export interface AccessUnit {
  pq?:boolean;
  codec?:ScreenCodec;
  bytes: Uint8Array<ArrayBuffer>;
  frameId: number;
  timestampUs: number;
  keyframe: boolean;
  width: number;
  height: number;
}
export interface DecodedScreen {
  codec?:ScreenCodec;
  // Requested only by the local viewer on an eligible HDR display.
  retainSdr?:boolean;
  hdrInput?:boolean;
  hdrFrame?:VideoFrame;
  nativeHdr?:boolean;
  sample?:ScreenSample;
  canvas: HTMLCanvasElement;
  revision: number;
  timestampUs?:number;
}
export const VIDEO_TOPIC = 'syncstage-webcodecs-video';
export const AVC_TOPIC = 'syncstage-screen-avc-v1';
export const PLI_TOPIC = 'syncstage-webcodecs-pli';
const END_TOPIC = 'syncstage-webcodecs-end';
const HEADER = 28;
const FRAGMENT = 12 * 1024 - HEADER;
const MAX_BYTES = 2 * 1024 * 1024 + 28;
const MAGIC = 0x5356;

const softwareSizes=new Set<string>();
const nativeTimings=new Map<string,{at:number;ms:number}>();
export function recordIndependent(codec:ScreenCodec,w:number,h:number,ms:number){
  nativeTimings.set(codec+w+'x'+h,{at:performance.now(),ms});
}
function timedIndependent(codec:ScreenCodec,w:number,h:number){
  const t=nativeTimings.get(codec+w+'x'+h);
  return t&&performance.now()-t.at<600000&&t.ms>0&&t.ms<1000/60;
}
const softwareKey=(w:number,h:number,ten:boolean)=>w+'x'+h+(ten?'-10':'');
if(typeof window!=='undefined'&&window.addEventListener)
  window.addEventListener('syncstage-retest',()=>{softwareSizes.clear();nativeTimings.clear()});
export function config(codec: ScreenCodec,width=1920,height=1080,ten=false): VideoDecoderConfig {
  return {
    // No description: Windows MFT produces in-band SPS/PPS and Annex B.
    codec: codec==='h264' ? (width*height>1920*1080?'avc1.640033':'avc1.64002a') :
      profile(codec,width,height,ten),
    codedWidth:width,codedHeight:height,
    hardwareAcceleration: codec==='av1' && ((ten&&routeFor(codec)?.web==='software')||softwareSizes.has(softwareKey(width,height,ten)))
      ? 'prefer-software':'prefer-hardware',
    optimizeForLatency: true,
  };
}
export async function webDecoderSupported(codec: ScreenCodec,width=1920,height=1080,ten=false) {
  try {
    const options=config(codec,width,height,ten);
    if((await VideoDecoder.isConfigSupported(options)).supported)return true;
    if(codec!=='av1'||options.hardwareAcceleration==='prefer-software')return false;
    if(!(await VideoDecoder.isConfigSupported({...options,hardwareAcceleration:'prefer-software'})).supported)return false;
    // Software decode is a local fallback. Do not advertise 60 fps without a timing test.
    if(softwareSizes.size>=24)softwareSizes.clear();
    softwareSizes.add(softwareKey(width,height,ten));
    return true;
  } catch {
    return false;
  }
}

export async function decoderSupported(codec:ScreenCodec,width=1920,height=1080,ten=false){
  return await webDecoderSupported(codec,width,height,ten)||!!timedIndependent(codec,width,height)||(ten&&codec!=='h264'&&!!routeFor(codec)?.independent);
}

// Report only a supported decode tier to other smart-room members. Probe
// before signaling so availability never delays voice or ICE negotiation.
export async function avcReceiveTier(){
  if(!await decoderSupported('h264'))return 0;
  return await decoderSupported('h264',2560,1440)?51:42;
}

// Bit 0/1 = 1080p60 AV1/HEVC, bit 2/3 = 1440p60. Do not infer
// playback support from a device's ability to encode or use RTP.
export async function efficientReceiveMask(){
  const tiers=['av1','h265','av1','h265'] as const;
  const flags=await Promise.all(tiers.map(async(codec,i)=>{
    const w=i<2?1920:2560,h=i<2?1080:1440;
    if(timedIndependent(codec,w,h))return 1<<i;
    return await webDecoderSupported(codec,w,h)&&config(codec,w,h).hardwareAcceleration!=='prefer-software'?1<<i:0;
  }));
  return flags.reduce((a,b)=>a|b,0);
}

// Surface lifetime is independent of React renders. Only the texture revision changes per frame.
export class ScreenDecoder {
  readonly surface:DecodedScreen = { canvas: document.createElement('canvas'), revision: 0 };
  private decoder?: VideoDecoder;
  private independent?:HdrDecode;
  private precise?:HdrDecode;
  private readonly routes=new Map<string,'web'|'independent'|'software'|'failed'>();
  private noWeb=new Set<string>();
  private retryKey?:ReturnType<typeof setTimeout>;
  private profileKey='';
  private stall?:ReturnType<typeof setTimeout>;
  private waitingSince?:number;
  private blocked=0;
  private ten=false;
  private path:'web'|'independent'|'software'='web';
  private key(codec:ScreenCodec,w:number,h:number,ten:boolean){return codec+softwareKey(w,h,ten)}
  clearRoutes(){this.routes.clear();this.noWeb.clear();this.blocked=0}
  async prepare(codec:ScreenCodec,w:number,h:number,ten=false){
    const key=this.key(codec,w,h,ten);
    if(!this.routes.has(key)){
      const web=await webDecoderSupported(codec,w,h,ten);
      const software=web&&config(codec,w,h,ten).hardwareAcceleration==='prefer-software';
      if(this.routes.size>=32)this.clearRoutes();
      if(!web)this.noWeb.add(key);
      this.routes.set(key,web&&!software?'web':canTryD3d(codec,w,h)?'independent':software?'software':'failed');
    }
    return this.routes.get(key)!=='failed';
  }
  private failed(compatibility=false){
    const codec=this.codec!;
    const next=compatibility?'independent':this.path==='web'&&canTryD3d(codec,this.width,this.height)?'independent':
      codec==='av1'&&!this.noWeb.has(this.profileKey)&&this.path!=='software'&&typeof VideoDecoder!=='undefined'?'software':'failed';
    this.routes.set(this.profileKey,next);
    this.reset();
    if(next==='failed')this.unavailable?.(codec,this.width,this.height);
    else {
      this.recover();
      // The previous request may still be inside both PLI throttles.
      this.retryKey=setTimeout(()=>{if(!this.decoder&&!this.independent)this.recover()},360);
    }
  }
  // A stalled decoder is different from a quiet window. Only count pending
  // input and never trigger a compatibility switch while a tab is hidden.
  private watch(){
    if(!this.unavailable||this.independent||this.precise?.active)return;
    this.waitingSince??=performance.now();
    if(this.stall!==undefined)return;
    const check=()=>{
      this.stall=undefined;
      if(!this.decoder||this.waitingSince===undefined||document.hidden||this.precise?.active)return;
      const left=1800-(performance.now()-this.waitingSince);
      if(left>0)this.stall=globalThis.setTimeout(check,Math.ceil(left));
      else this.failed();
    };
    this.stall=globalThis.setTimeout(check,1800);
  }
  private retryHdrAt={av1:0,h265:0};
  private coldRetry={av1:0,h265:0};
  private meter=new ScreenMeter();
  private lastId?: number;
  private startupUntil=0;
  private pending=new Map<number,number>();
  private decoded=0;
  private elapsed=0;
  measure(){
    return {decoded:this.decoded,elapsed:this.elapsed,queue:this.independent?this.independent.depth:this.precise?.active?this.precise.depth:this.decoder?.decodeQueueSize??0,
      screen:textureUploads.get(this.surface.canvas)};
  }
  private codec?: ScreenCodec;
  private width = 0;
  private height = 0;
  constructor(
    private present: (surface: DecodedScreen) => void,
    private recover: () => void,
    private buffered=false,
    private unavailable?:(codec:ScreenCodec,w:number,h:number)=>void
  ) {}
  private staged?:{decoder:VideoDecoder;frame:AccessUnit;codec:ScreenCodec;
    start:number;elapsed?:number;picture?:VideoFrame;timer:number};
  private discard(){
    const stage=this.staged;
    this.staged=undefined;
    if(!stage)return;
    clearTimeout(stage.timer);
    stage.picture?.close();
    if(stage.decoder.state!=='closed')stage.decoder.close();
  }
  reset() {
    this.discard();
    clearTimeout(this.retryKey);
    clearTimeout(this.stall);
    this.stall=undefined;
    this.waitingSince=undefined;
    this.independent?.close();
    this.independent=undefined;
    this.meter.reset();
    this.surface.sample=undefined;
    this.surface.hdrFrame?.close();
    this.surface.hdrFrame=undefined;
    this.surface.hdrInput=false;
    this.surface.nativeHdr=false;
    this.precise?.close();
    this.precise=undefined;
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.pending.clear();
    this.decoder = undefined;
    this.lastId = undefined;
  }
  private draw(picture:VideoFrame,ctx:CanvasRenderingContext2D) {
    this.waitingSince=undefined;
    this.blocked=0;
    try {
      if(this.buffered){
        const start=this.pending.get(picture.timestamp);
        if(start!==undefined){
          this.elapsed+=performance.now()-start;
          this.decoded++;
          this.pending.delete(picture.timestamp);
        }
      }
      if(this.startupUntil && (this.decoder?.decodeQueueSize??0)<=3)this.startupUntil=0;
      const c=this.surface.canvas;
      if(c.width!==picture.displayWidth || c.height!==picture.displayHeight){
        c.width=picture.displayWidth;
        c.height=picture.displayHeight;
      }
      this.surface.hdrInput=hdrSignal(picture.colorSpace?.transfer);
      ctx.drawImage(picture,0,0);
      this.surface.hdrFrame?.close();
      this.surface.hdrFrame=undefined;
      if(this.surface.hdrInput||this.surface.retainSdr){
        try{this.surface.hdrFrame=picture.clone()}catch{/* keep the conventional canvas */}
      }
      this.surface.nativeHdr=!!this.precise?.active||!!this.independent&&this.surface.hdrInput;
      if(this.surface.hdrInput && !this.independent && !this.precise && String(picture.format)!=='I420P10' &&
          String(picture.colorSpace.primaries)==='bt2020' && String(picture.colorSpace.matrix)==='bt2020-ncl' &&
          (this.codec==='av1'||this.codec==='h265') && this.width*this.height<=3686400 &&
          performance.now()>=this.retryHdrAt[this.codec] && routeFor(this.codec)?.native!==false && HdrDecode.available()){
        const native=this.precise=new HdrDecode();
        const codec=this.codec;
        let delivered=false;
        native.open(this.width,this.height,codec,frame=>{
          if(this.precise===native){delivered=true;this.draw(frame,ctx)}
          else frame.close();
        },unread=>{
          if(this.precise!==native)return;
          this.precise=undefined;
          // Replay a failed first key on WebCodecs while warming one replacement.
          // Persistent failures back off independently for each codec.
          const now=performance.now();
          if(!delivered&&unread[0]?.keyframe&&now>=this.coldRetry[codec]){
            this.coldRetry[codec]=now+30000;
            this.retryHdrAt[codec]=0;
          }else this.retryHdrAt[codec]=now+30000;
          if(!unread.length)return;
          this.reset();
          let index=unread.length-1;
          while(index>=0&&!unread[index].keyframe)index--;
          if(index<0){this.recover();return}
          try{for(const unit of unread.slice(index))this.push(codec,unit)}
          catch{this.reset();this.recover()}
        });
      }
      this.surface.timestampUs=picture.timestamp;
      this.surface.revision++;
      this.present(this.surface);
    }finally{picture.close()}
  }
  private create(codec:ScreenCodec,frame:AccessUnit){
    const ctx=this.surface.canvas.getContext('2d',{alpha:false});
    if(!ctx)throw Error('Canvas context unavailable');
    const decoder=new VideoDecoder({
      output:picture=>{
        const stage=this.staged;
        if(stage?.decoder===decoder && !stage.picture){
          stage.picture=picture;
          stage.elapsed=performance.now()-stage.start;
        }else if(this.decoder===decoder && !this.precise?.active)this.draw(picture,ctx);
        else picture.close();
      },
      error:()=>{
        if(this.precise?.active && this.decoder===decoder)return;
        if(this.staged?.decoder===decoder)this.discard();
        else if(this.decoder===decoder)this.failed()
      }
    });
    try{
      const ten=codec!=='h264'&&frame.keyframe&&sequenceDepth(codec,frame.bytes)===10;
      decoder.configure({...config(codec,frame.width,frame.height,ten),
        ...(this.routes.get(this.key(codec,frame.width,frame.height,ten))==='software'?{hardwareAcceleration:'prefer-software' as const}:{}),
        displayAspectWidth:frame.width,displayAspectHeight:frame.height});
    }catch(error){if(decoder.state!=='closed')decoder.close();throw error}
    return decoder;
  }
  // Use existing playout headroom. Only one authenticated keyframe may be
  // decoded ahead. The current decoder and visible canvas stay untouched.
  prime(codec:ScreenCodec,frame:AccessUnit,due:number){
    // Prime the very first key too. Warming only at its deadline can
    // collapse the first few canvas updates into one WebGL upload.
    if(this.independent||this.routes.get(this.key(codec,frame.width,frame.height,codec!=='h264'&&sequenceDepth(codec,frame.bytes)===10))==='independent')return;
    const unchanged=this.decoder && this.codec===codec && this.width===frame.width && this.height===frame.height;
    if(!this.buffered || !frame.keyframe || unchanged || this.staged || due-performance.now()<8)return;
    try{
      const decoder=this.create(codec,frame);
      this.staged={decoder,frame,codec,start:performance.now(),timer:window.setTimeout(()=>this.discard(),650)};
      decoder.decode(new EncodedVideoChunk({type:'key',timestamp:frame.timestampUs,data:frame.bytes}));
    }catch{this.discard()}
  }
  private measureInput(codec:ScreenCodec,frame:AccessUnit){
    this.meter.add(performance.now(),frame.bytes.byteLength,frame.width,frame.height,codec);
    this.surface.codec=codec;
    this.surface.sample=this.meter.sample;
  }
  push(codec: ScreenCodec, frame: AccessUnit) {
    const ten=frame.keyframe?codec!=='h264'&&sequenceDepth(codec,frame.bytes)===10:this.ten;
    const key=this.key(codec,frame.width,frame.height,ten);
    const path=this.routes.get(key)??(typeof VideoDecoder==='undefined'&&canTryD3d(codec,frame.width,frame.height)?'independent':'web');
    if(path==='failed')return;
    const stage=this.staged;
    if(stage && stage.frame===frame && stage.codec===codec){
      this.staged=undefined;
      clearTimeout(stage.timer);
      this.reset();
      this.measureInput(codec,frame);
      this.profileKey=key;this.ten=ten;this.path=path;
      this.decoder=stage.decoder;
      this.codec=codec;this.width=frame.width;this.height=frame.height;this.lastId=frame.frameId;
      this.startupUntil=performance.now()+500;
      if(stage.picture){
        this.elapsed+=stage.elapsed??0;
        this.decoded++;
        this.draw(stage.picture,this.surface.canvas.getContext('2d',{alpha:false})!);
      }else {this.pending.set(frame.timestampUs,stage.start);this.watch()}
      return;
    }
    const backlog=this.decoder?.decodeQueueSize??0;
    if (this.profileKey!==key||this.path!==path||
      (this.lastId!==undefined&&frame.frameId!==((this.lastId+1)>>>0))){
      this.blocked=0;
      this.reset();
    }else if(!this.precise?.active&&backlog>8&&(backlog>20||performance.now()>=this.startupUntil)){
      // One burst only asks for a fresh key. Repeated queue resets with no
      // pictures would otherwise continually cancel the stall timer.
      if(this.unavailable&&!document.hidden&&++this.blocked>=3){
        this.blocked=0;this.failed();return;
      }
      this.reset();
    }
    if (!this.decoder && !this.independent) {
      if (!frame.keyframe) {
        this.recover();
        return;
      }
      clearTimeout(this.retryKey);
      this.codec = codec;
      this.width = frame.width;
      this.height = frame.height;
      this.startupUntil=this.buffered?performance.now()+500:0;
      this.profileKey=key;this.ten=ten;this.path=path;
      if(path==='independent'&&codec!=='h264'){
        const worker=this.independent=new HdrDecode();
        const ctx=this.surface.canvas.getContext('2d',{alpha:false})!;
        worker.open(frame.width,frame.height,codec,picture=>{
          if(this.independent===worker)this.draw(picture,ctx);
          else picture.close();
        },()=>{if(this.independent===worker)this.failed(worker.retryMapped())},
          true,false,!ten,this.recover);
        if(this.independent!==worker)return;
      }else{
        try{this.decoder=this.create(codec,frame)}catch{this.failed();return}
      }
    }
    this.measureInput(codec,frame);
    if(this.buffered){
      if(this.pending.size>=64)this.pending.clear();
      this.pending.set(Math.trunc(frame.timestampUs),performance.now());
    }
    if(this.precise && frame.keyframe && !HdrDecode.available()){
      this.precise.close();
      this.precise=undefined;
    }
    this.lastId = frame.frameId;
    if(this.precise?.accept(frame))return;
    if(this.independent?.accept(frame))return;
    this.watch();
    try{this.decoder!.decode(
      new EncodedVideoChunk({
        type: frame.keyframe ? 'key' : 'delta',
        timestamp: frame.timestampUs,
        data: frame.bytes,
      })
    )}catch{this.failed()}
  }
}

// All integers are big endian. Authenticate the canonical header (fragment index zero)
// as AAD so metadata and compressed picture belong to the same encrypted frame.
export async function publishFrame(
  room: Room,
  stream: number,
  codec: ScreenCodec,
  frame: AccessUnit,
  key: CryptoKey | undefined,
  active: () => boolean,
  reliableRelay = false,
  recipients?: string[],
) {
  // LiveKit treats an empty list as broadcast.
  if (recipients?.length === 0) return;
  const router=pairMedia(room);
  const size = frame.bytes.length + (key ? 28 : 0);
  const count = Math.ceil(size / FRAGMENT);
  const header = new Uint8Array(HEADER);
  const h = new DataView(header.buffer);
  h.setUint16(0, MAGIC);
  h.setUint8(2, format[codec]);
  h.setUint8(3, Number(frame.keyframe) | (key ? 2 : 0));
  h.setUint32(4, frame.frameId);
  h.setUint16(10, count);
  h.setUint16(12, frame.width);
  h.setUint16(14, frame.height);
  h.setFloat64(16, router?.playout?.stamp(stream) ?? frame.timestampUs);
  h.setUint32(24, stream);
  let bytes = frame.bytes;
  if (key) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: header },
      key,
      bytes
    );
    bytes = new Uint8Array(size);
    bytes.set(iv);
    bytes.set(new Uint8Array(cipher), 12);
  }
  let batch:{packet:Uint8Array<ArrayBuffer>;destinations:string[]}[]|undefined;
  const wait=router?.rate?.pace(performance.now(),size);
  // Hidden WebView2 windows may clamp timers to hundreds of milliseconds.
  if(wait && (typeof document==='undefined'||!document.hidden)){
    await new Promise<void>(resolve=>setTimeout(resolve,wait));
    if(!active())return;
  }
  if(frame.keyframe)router?.rate?.keyframe(performance.now(),size);
  const draining=router?.rate?.compressed && router.rate.draining(performance.now());
  const leaves=key && router?.tree ? await router.tree.prepare(stream,frame.frameId,bytes,draining) : undefined;
  const history = key && router?.repairAudience.size ? router.history : undefined;
  const retained = history ? [] as Uint8Array<ArrayBuffer>[] : undefined;
  if(router?.rate && active())router.observeRate(size+HEADER*count,leaves);
  for (let i = 0; i < count && active(); i++) {
    const chunk = bytes.subarray(i * FRAGMENT, (i + 1) * FRAGMENT);
    h.setUint16(8, i);
    const packet = new Uint8Array(HEADER + chunk.length);
    packet.set(header);
    packet.set(chunk, HEADER);
    retained?.push(packet);
    const destinations = router ? router.sendFrame(packet,leaves) : recipients;
    if (!destinations || destinations.length) {
      // The lossy SDK queue can silently drop the tail of a keyframe burst.
      // A slow relay gets its own bounded whole-frame queue in sync mode.
      if(router?.relayQueue && destinations){
        (batch??=[]).push({packet,destinations});
      } else {
        await room.localParticipant.publishData(packet, {
          reliable: !router || reliableRelay,
          topic: VIDEO_TOPIC,
          destinationIdentities: destinations,
        });
      }
    }
  }
  if (history && retained && retained.length===count && active()) {
    history.remember(stream,frame.frameId,size+count*HEADER,retained,router!.repairAudience);
  }
  if(batch && router?.relayQueue) {
    const packets=batch;
    router.relayQueue.enqueue(frame.keyframe,size,async()=>{
      for(const {packet,destinations} of packets){
        if(!active())return;
        await room.localParticipant.publishData(packet,{reliable:true,topic:VIDEO_TOPIC,destinationIdentities:destinations});
      }
    },()=>router.onRouteReady?.());
  }
}
export function endStream(room: Room, stream: number) {
  const router=pairMedia(room);
  router?.history?.clear(stream);
  router?.playout?.stop(stream);
  router?.relayQueue?.clear();
  router?.tree?.stop(stream);
  const data = new Uint8Array(4);
  new DataView(data.buffer).setUint32(0, stream);
  return room.localParticipant.publishData(data, { reliable: true, topic: END_TOPIC }).catch(() => {});
}

interface Assembly {
  forwarded:boolean;
  header: Uint8Array<ArrayBuffer>;
  parts: Map<number, Uint8Array>;
  started: number;
}

export function receiveScreen(
  room: Room,
  passphrase: string,
  expectedSender: () => string | null,
  present: (surface: DecodedScreen | null) => void,
  notice: (message: string) => void,
  onAuthenticationFailure?:()=>void
) {
  let owner = '',
    stream = -1,
    generation = 0,
    lastPli = -Infinity,
    queued = 0;
  let queuedBytes = 0;
  let enabled = true;
  let tail = Promise.resolve();
  let lastCompleted = -1;
  let lastAnswer=-Infinity;
  let announced: string | null = null;
  const retired: number[] = [];
  const partial = new Map<number, Assembly>();
  const pair = pairMedia(room);
  const gaps = pair?.history && passphrase ? new ScreenGaps(
    bytes=>pair.askForRepair(owner,bytes),
    id=>{
      if (!enabled || id<=lastCompleted || owner!==expectedSender()) return;
      const frame=partial.get(id);
      if (!frame) return [];
      const count=new DataView(frame.header.buffer).getUint16(10);
      const missing:number[]=[];
      for (let i=0;i<count;i++) if (!frame.parts.has(i)) missing.push(i);
      return missing;
    },
  ) : undefined;
  const supported = new Map<ScreenCodec,string>();
  const retryAfter = new Map<ScreenCodec, number>();
  let authError = false;
  const request = () => {
    const now = performance.now();
    const destination = expectedSender();
    if (
      !enabled || !destination ||
      destination === room.localParticipant.identity ||
      now - lastPli < 250
    )
      return;
    if(pair?.requestDirectKey(destination)){lastPli=now;return}
    if(room.state!=='connected')return;
    lastPli = now;
    void room.localParticipant
      .publishData(new Uint8Array(0), {
        topic: PLI_TOPIC,
        reliable: true,
        destinationIdentities: [destination],
      })
      .catch(() => {});
  };
  let requestedAvc=false;
  let responseTimer:ReturnType<typeof setTimeout>|undefined;
  async function unavailable(codec:ScreenCodec,w:number,h:number){
    if(!enabled||!owner||owner!==expectedSender()||requestedAvc)return;
    const epoch=generation;
    requestedAvc=true;
    if(codec==='h264'||!await webDecoderSupported('h264',w,h)){
      if(epoch===generation)notice('本机无法解码当前投屏，请分享者切换普通 H.264 投屏。');
      return;
    }
    if(epoch!==generation||!enabled||owner!==expectedSender())return;
    const id=owner;
    const bytes=new Uint8Array(5);
    new DataView(bytes.buffer).setUint32(0,stream);
    bytes[4]=format[codec];
    let sent=pair?.requestAvc?.(id,stream,codec)??false;
    if(!sent&&room.state==='connected'){
      sent=await room.localParticipant.publishData(bytes,{topic:AVC_TOPIC,reliable:true,
        destinationIdentities:[id]}).then(()=>true,()=>false);
    }
    if(epoch===generation&&sent){
      responseTimer=setTimeout(()=>{
        if(epoch===generation&&!supported.has('h264'))notice('尚未收到兼容画面，请分享者检查版本或改用普通 H.264。');
      },5500);
    }
    if(epoch===generation)notice(sent?'当前编码无法解码，已请求分享者切换 H.264。':'请分享者切换至普通 H.264。');
  }
  const decoder = new ScreenDecoder(present, request,!!pair?.playout,(c,w,h)=>void unavailable(c,w,h));
  let received=0,lastArrival=-Infinity;
  const measure=()=>({...decoder.measure(),received,at:performance.now()});
  let last=measure();
  function feedback(){
    if(!pair?.playout||performance.now()-last.at<1000)return;
    const prev=last;
    last=measure();
    if(!owner||stream<0||document.hidden||last.at-lastArrival>250||last.screen===undefined||last.received-prev.received<2)return;
    const fps=(delta:number)=>Math.round(delta*10000/(last.at-prev.at))/10;
    const decoded=last.decoded-prev.decoded;
    pair.sendWatch(owner,stream,{
      received:fps(last.received-prev.received),decoded:fps(decoded),
      screen:fps(last.screen-(prev.screen??0)),queue:last.queue,
      decodeMs:decoded?Math.round((last.elapsed-prev.elapsed)*10/decoded)/10:0
    });
  }
  const frames=new FrameQueue();
  const recovery = new ScreenRecovery(request);
  let lastReceipt = -Infinity;
  let receivedId = -1;
  let reportedId = -1;
  function report() {
    const now = performance.now();
    if (reportedId >= receivedId || now - lastReceipt < 45 || !owner ||
        owner !== expectedSender() || room.state !== 'connected') return;
    lastReceipt = now;
    reportedId = receivedId;
    void room.localParticipant.publishData(receipt(stream, reportedId), {
      topic: RECEIPT_TOPIC, reliable: false, destinationIdentities: [owner],
    }).catch(() => {});
  }
  function reset() {
    generation++;
    last=measure();
    recovery.reset();
    lastReceipt = -Infinity;
    receivedId = reportedId = -1;
    gaps?.reset();
    frames.reset();
    pair?.playout?.reset();
    partial.clear();
    decoder.reset();
    announced = null;
    authError = false;
    retryAfter.clear();
    sessionState('rx','');
    supported.clear();
    requestedAvc=false;
    clearTimeout(responseTimer);
    decoder.clearRoutes();
    if (owner) present(null);
    owner = '';
    stream = -1;
    lastCompleted = -1;
    lastPli = -Infinity;
  }
  function expire() {
    if (!enabled) return;
    const sender = expectedSender();
    if (owner && owner !== sender) reset();
    feedback();
    if (sender !== announced && (room.state === 'connected' || (sender && pair?.hasDirect(sender)))) {
      announced = sender;
      request();
    }
    report();
    for (const [id, frame] of partial) {
      // At low uplink rates a large key can still be arriving at 150 ms.
      const largeKey=(frame.header[3]&1) && new DataView(frame.header.buffer).getUint16(10)>=4;
      if (performance.now() - frame.started > (pair && !largeKey ? 150 : 350)) {
        partial.delete(id);
        if (id > lastCompleted) request();
      }
    }
  }
  const interval = window.setInterval(expire, 150);
  function receive(
    packet: Uint8Array,
    participant?: Pick<RemoteParticipant,'identity'|'sid'>,
    _kind?: unknown,
    topic?: string
  ) {
    const forwarded=_kind===treeSource;
    const patch=topic===patchTopic;
    if (!participant || participant.identity !== expectedSender()) return;
    if(topic===hdrTopic){
      const query=parseHdr(packet,false);
      if(query&&performance.now()-lastAnswer>=500&&room.state==='connected'){
        lastAnswer=performance.now();
        const mask=Number(hdrAnswer(routeFor('h265')))+2*Number(hdrAnswer(routeFor('av1')));
        void room.localParticipant.publishData(hdrPacket(query.stream,true,mask),{
          topic:hdrTopic,reliable:true,destinationIdentities:[participant.identity]
        }).catch(()=>{});
      }
      return;
    }
    let session=participant.sid;
    if (topic===VIDEO_TOPIC && pair && !forwarded && _kind!==directSource && !pair.isRelay(participant)){
      const sid=pair.videoSession(participant);
      if(!sid || packet.length<HEADER || !pair.tree?.acceptsServer(sid,
          new DataView(packet.buffer,packet.byteOffset).getUint32(24)))return;
      session=sid;
    }
    const h = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    if (topic === END_TOPIC && packet.length === 4) {
      pair?.tree?.stopInput(participant.sid);
      retire(h.getUint32(0));
      if (h.getUint32(0) === stream) reset();
      return;
    }
    if (
      !enabled || (!patch && topic !== VIDEO_TOPIC) ||
      packet.length <= HEADER ||
      packet.length > HEADER + FRAGMENT ||
      h.getUint16(0) !== MAGIC
    )
      return;
    const type = h.getUint8(2),
      flags = h.getUint8(3),
      id = h.getUint32(4);
    const idx = h.getUint16(8),
      count = h.getUint16(10);
    const width = h.getUint16(12),
      height = h.getUint16(14),
      timestampUs = h.getFloat64(16);
    if (
      (type !== format.h265 && type !== format.av1 && type !== format.h264) ||
      flags > 3 ||
      Boolean(flags & 2) !== Boolean(passphrase) ||
      !width ||
      !height ||
      width > 3840 ||
      height > 3840 ||
      !Number.isSafeInteger(timestampUs) ||
      timestampUs < 0 ||
      idx >= count ||
      count > Math.ceil(MAX_BYTES / FRAGMENT) ||
      (idx + 1 !== count && packet.length !== HEADER + FRAGMENT)
    )
      return;
    const incoming = h.getUint32(24);
    if (retired.includes(incoming)) return;
    if (patch && (owner!==participant.identity || stream!==incoming ||
        room.remoteParticipants.get(owner)!==participant || !gaps?.accepts(id,idx))) return;
    if (owner !== participant.identity || stream !== incoming) {
      if (stream >= 0) retire(stream);
      reset();
      owner = participant.identity;
      stream = incoming;
    }
    if (id <= lastCompleted || (pair?.playout && frames.has(id))) return;
    gaps?.seen(incoming,id,patch,_kind===directSource);
    const header = packet.slice(0, HEADER);
    new DataView(header.buffer).setUint16(8, 0);
    let frame = partial.get(id);
    // A slow volunteer may have delivered just the first fragment when
    // the publisher resends a complete sealed frame. Replace, never splice,
    // that incomplete copy. Only the authenticated source can supersede it.
    if(frame?.forwarded && !patch && _kind===directSource && passphrase){
      partial.delete(id);
      frame=undefined;
    }
    if (!frame) {
      if (partial.size >= 6) {
        partial.delete(partial.keys().next().value!);
        request();
      }
      frame = { forwarded, header, parts: new Map(), started: performance.now() };
      partial.set(id, frame);
    } else {
      if (!patch && frame.forwarded!==forwarded) return;
      const canonical = frame.header;
      if (!header.every((byte, i) => byte === canonical[i])) return;
    }
    frame.parts.set(idx, packet.subarray(HEADER));
    if (frame.parts.size !== count) return;
    gaps?.done(id);
    partial.delete(id);
    const reserved = count * FRAGMENT;
    if (pair ? queued >= 6 : queued >= 20 || queuedBytes + reserved > 12 * 1024 * 1024) {
      request();
      return;
    }
    const assembled = new Uint8Array((count - 1) * FRAGMENT + frame.parts.get(count - 1)!.length);
    for (const [i, part] of frame.parts) assembled.set(part, i * FRAGMENT);
    const epoch = generation,
      codec = type === format.h265 ? 'h265' : type===format.h264 ? 'h264' : 'av1';
    queued++;
    queuedBytes += reserved;
    tail = tail
      .then(async () => {
        if (epoch !== generation || id<=lastCompleted || (pair?.playout && frames.has(id))) return;
        if (frame.forwarded && (!passphrase || !await pair?.tree?.verify(participant.sid,incoming,id,assembled))) {
          request();
          return;
        }
        let bytes = assembled;
        if (passphrase) {
          try {
            const key = await deriveRoomCryptoKey(passphrase);
            bytes = new Uint8Array(await crypto.subtle.decrypt(
              { name: 'AES-GCM', iv: assembled.subarray(0, 12), additionalData: header },
              key,
              assembled.subarray(12)
            ));
          } catch {
            if(epoch!==generation || owner!==expectedSender() || authError)return;
            authError=true;
            if(onAuthenticationFailure)return onAuthenticationFailure();
            notice('投屏帧认证失败，请确认双方的 E2EE 暗语一致。');
            return;
          }
        }
        // Check a sequence header only after authenticating/decrypting the frame.
        // On delta frames use the depth of the last supported key for this stream.
        const size=width+'x'+height;
        const ten=codec!=='h264'&&((flags&1)?sequenceDepth(codec,bytes)===10:supported.get(codec)===size+'-10');
        const dimensions=size+(ten?'-10':'');
        if (supported.get(codec)!==dimensions) {
          if ((retryAfter.get(codec) ?? 0) > performance.now()) return;
          if(!(flags&1)){request();return}
          const ok=await decoder.prepare(codec,width,height,ten);
          if(epoch!==generation)return;
          if (!ok) {
            retryAfter.set(codec, performance.now() + 10_000);
            void unavailable(codec,width,height);
            return;
          }
          sessionState('rx',ten?(codec==='av1'?'AV1':'HEVC')+' · 10 位码流':'');
          supported.set(codec,dimensions);
          if(codec==='h264')clearTimeout(responseTimer);
        }
        if (epoch === generation && owner === expectedSender() && id > lastCompleted) {
          received++;
          if(pair?.playout)lastArrival=performance.now();
          pair?.tree?.received(session,incoming,_kind===directSource);
          const frame={frameId:id,width,height,timestampUs,keyframe:Boolean(flags&1),bytes};
          const due=pair?.playout?.deadline(participant.identity,incoming,timestampUs);
          if (!pair) {
            receivedId = Math.max(receivedId, id);
            report();
            recovery.push(id, frame.keyframe, bytes.length, timestampUs, () => {
              if (epoch !== generation || owner !== expectedSender() || id <= lastCompleted) return;
              lastCompleted = id;
              try {
                decoder.push(codec, frame);
              } catch {
                decoder.reset();
                request();
              }
            });
          } else if(due===undefined){
            lastCompleted=id;
            decoder.push(codec,frame);
          }else {
            if(frame.keyframe)decoder.prime(codec,frame,due);
            frames.push(id,frame.keyframe,bytes.length,due,()=>{
              if(epoch!==generation||owner!==expectedSender())return;
              lastCompleted=id;
              gaps?.playing(incoming,id);
              try{decoder.push(codec,frame)}catch{decoder.reset();request()}
            },request);
          }
        }
      })
      .catch(() => {
        if (epoch !== generation) return;
        request();
      })
      .finally(() => {
        queued--;
        queuedBytes -= reserved;
      });
  }
  function retire(id: number) {
    retired.push(id);
    if (retired.length > 8) retired.shift();
  }
  function lostRelay(){if(!owner||!pair?.hasDirect(owner))reset()}
  function left(participant: RemoteParticipant) {
    if(pair?.hasDirect(participant.identity))return;
    pair?.tree?.stopInput(participant.sid);
    if (participant.identity === owner) reset();
  }
  const directSource=Symbol('direct'),treeSource=Symbol('tree');
  if (pair) pair.onFrame = (packet,peer,forwarded)=>receive(packet,peer,forwarded?treeSource:directSource,VIDEO_TOPIC);
  room
    .on(RoomEvent.DataReceived, receive)
    .on(RoomEvent.ParticipantDisconnected, left)
    .on(RoomEvent.Disconnected, lostRelay)
    .on(RoomEvent.Reconnecting, lostRelay);
  const dispose = () => {
    clearInterval(interval);
    if (pair) pair.onFrame = undefined;
    reset();
    room
      .off(RoomEvent.DataReceived, receive)
      .off(RoomEvent.ParticipantDisconnected, left)
      .off(RoomEvent.Disconnected, lostRelay)
      .off(RoomEvent.Reconnecting, lostRelay);
  };
  return Object.assign(dispose, {
    setWatching(next: boolean) {
      if (next === enabled) return;
      enabled = next;
      reset();
      if (enabled) expire();
    },
  });
}
