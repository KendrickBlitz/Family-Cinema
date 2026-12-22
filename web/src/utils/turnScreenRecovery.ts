import type {Room} from 'livekit-client';
// The audio path, P2P senders and native data-channel codecs are independent.
// Never raise the configured cap or touch the capture shared with other viewers.
type Point = {
  time:number; input:number; encoded:number; ssrc:number; path:string;
  packets?:number; delay?:number; bytes?:number;
};
type Sample = {sourceFps:number; encodedFps:number; target:number; limited:boolean; delayMs?:number};
type VideoStats = RTCOutboundRtpStreamStats & {targetBitrate?:number; totalPacketSendDelay?:number};
export type TurnTelemetry = {targetBps?:number; encodedBps?:number; bweBps?:number; sendDelayMs?:number};

// totalPacketSendDelay accumulates the local delay of every sent packet.
// Never compare cumulative seconds directly with a latency threshold.
function interval(now:Point, before:Point | undefined, seconds:number){
  const packets=(now.packets??NaN)-(before?.packets??0);
  const delay=(now.delay??NaN)-(before?.delay??0);
  const bytes=(now.bytes??NaN)-(before?.bytes??0);
  return {
    sendDelayMs:packets>0 && delay>=0 && Number.isFinite(delay) ? Math.round(1000*delay/packets) : undefined,
    encodedBps:before && seconds>0 && bytes>=0 ? Math.round(8*bytes/seconds) : undefined,
  };
}

export function selectedTls443(stats:RTCStatsReport, video:VideoStats) {
  const transport=video.transportId && stats.get(video.transportId);
  const pair=transport && stats.get(transport.selectedCandidatePairId);
  const local=pair && stats.get(pair.localCandidateId);
  return pair?.state==='succeeded' && local?.candidateType==='relay' &&
    local.relayProtocol==='tls' && /^turns:[^/?#]+:443(?:[?]|$)/i.test(local.url??'');
}

export class TurnScreenRecovery {
  private previous?:Point;
  private scale=1;
  private stable=0;
  private busy=false;
  private owner?:RTCRtpSender;
  private disabled=false;
  private readonly fullBudget:number;
  private pressure=0;
  telemetry?:TurnTelemetry;

  constructor(maxBitrate:number){
    this.fullBudget=Math.min(2_400_000,maxBitrate*.8);
  }

  private next(sample:Sample){
    const {sourceFps,encodedFps,target,limited,delayMs}=sample;
    if(sourceFps<12){this.stable=this.pressure=0;return this.scale}
    // Don't change resolution for one large keyframe. If packets are repeatedly
    // backing up while bandwidth limited, act before the encoder fully stalls.
    this.pressure=limited && (delayMs??0)>=110 ? this.pressure+1 : 0;
    if(this.pressure>=2 && target<2_400_000 && encodedFps<sourceFps*.7){
      this.stable=this.pressure=0;
      return Math.max(this.scale,target<650_000?3:2);
    }
    // Low frame rate alone is normal for a still desktop. Require fresh input,
    // an actual sender bottleneck and a low video budget at the same time.
    if(limited && target<1_400_000 && encodedFps<Math.min(18,sourceFps*.45)){
      this.stable=0;
      // Only trade another step of detail if 360p itself is still crawling.
      if(this.scale===3 && target<300_000 && encodedFps<9)return 4;
      return Math.max(this.scale,target<650_000?3:2);
    }
    if(this.scale===1)return 1;
    const enough=target>=this.fullBudget || (this.scale>=3 && target>=950_000) ||
      (this.scale===4 && target>=500_000);
    this.stable=enough && (delayMs??0)<80 && encodedFps>=Math.min(16,sourceFps*.6)?this.stable+1:0;
    if(this.stable<2)return this.scale;
    this.stable=0;
    if(target>=this.fullBudget)return 1;
    return target>=950_000?2:3;
  }

  async observe(sender:RTCRtpSender, stats:RTCStatsReport, video:VideoStats) {
    if(this.busy)return;
    this.telemetry=undefined;
    if(this.owner!==sender){
      this.owner=sender;
      this.scale=1;
      this.previous=undefined;
      this.stable=this.pressure=0;
      this.disabled=false;
    }
    if(this.disabled || !sender.track?.enabled || sender.track.readyState!=='live')return;
    let desired=1;
    if(selectedTls443(stats,video)){
      const source=video.mediaSourceId && stats.get(video.mediaSourceId);
      if(typeof source?.frames!=='number'||typeof video.framesEncoded!=='number')return;
      const path=stats.get(video.transportId!)!.selectedCandidatePairId;
      const pair=stats.get(path);
      const bwe=pair?.availableOutgoingBitrate;
      const now={time:video.timestamp,input:source.frames,encoded:video.framesEncoded,ssrc:video.ssrc,path,
        packets:video.packetsSent,delay:video.totalPacketSendDelay,bytes:video.bytesSent};
      const before=this.previous;
      const target=video.targetBitrate;
      if(typeof target!=='number'||!Number.isFinite(target)||target<0){
        this.previous=undefined;
        this.stable=this.pressure=0;
        return;
      }
      this.previous=now;
      const fresh=!before||before.ssrc!==now.ssrc||before.path!==path;
      const seconds=fresh?0:(now.time-before.time)/1000;
      if(!fresh && (seconds<.5||seconds>5||now.input<before.input||now.encoded<before.encoded)){
        this.stable=this.pressure=0;
        return;
      }
      this.telemetry={targetBps:target,bweBps:Number.isFinite(bwe)?bwe:undefined,
        ...interval(now,fresh?undefined:before,seconds)};
      if(fresh){
        this.stable=this.pressure=0;
        // Only act on a cold, visibly moving source with severe starvation.
        if(before || this.scale!==1 || now.input<24 || !(source.framesPerSecond>=20) ||
           now.encoded>Math.min(8,now.input*.16) || target>=650_000 || video.qualityLimitationReason!=='bandwidth')return;
        desired=3;
      }else{
        desired=this.next({delayMs:this.telemetry.sendDelayMs,sourceFps:(now.input-before.input)/seconds,
          encodedFps:(now.encoded-before.encoded)/seconds,target,
          limited:video.qualityLimitationReason==='bandwidth'||
            (now.encoded===before.encoded && video.qualityLimitationReason!=='cpu')});
      }
    }else{
      this.previous=undefined;
      this.stable=this.pressure=0;
    }
    if(desired===this.scale)return;
    const params=sender.getParameters();
    const enc=params.encodings[0];
    if(params.encodings.length!==1||!enc||enc.active===false)return;
    // Do not override a quality change made by another controller.
    if((enc.scaleResolutionDownBy??1)!==this.scale){this.disabled=true;return}
    this.busy=true;
    enc.scaleResolutionDownBy=desired;
    try{
      await sender.setParameters(params);
      this.scale=desired;

    }catch{
      // A retired sender, renegotiation or unsupported runtime must not stop a share.
      if(this.scale===1)this.disabled=true;
    }finally{this.busy=false}
  }
}

type Manager = NonNullable<Room['engine']['pcManager']>;
const sections = (s:string) => s.split(/(?=^m=)/m);
const mid = (s:string) => /^a=mid:([^\s]+)$/m.exec(s)?.[1];
const hint = /(?:[;\s])x-google-start-bitrate=(\d+)/i;

// LiveKit JS 2.26.2 hints only the first H.264 payload in the offer. The
// SFU may accept a different H.264 profile. Never change the negotiated codec,
// minimum/maximum rates, transport, or anything sent to the server.
export function screenStartAnswer(offer:string, answer:string, cap:number) {
  if(!Number.isFinite(cap) || cap<3_000_000 || hint.test(answer))return;
  const sending=sections(offer).filter(s=>/^m=video [1-9]/.test(s) && /^a=sendonly$/m.test(s));
  if(sending.length!==1)return;
  const id=mid(sending[0]);
  const seed=Number(hint.exec(sending[0])?.[1]);
  if(!id || !seed)return;
  const parts=sections(answer);
  const recv=parts.find(s=>/^m=video [1-9]/.test(s) && mid(s)===id && /^a=recvonly$/m.test(s));
  if(!recv)return;
  const h264=(s:string)=>new Set(Array.from(s.matchAll(/^a=rtpmap:(\d+) H264\/90000$/gmi),m=>m[1]));
  const accepted=h264(recv);
  const preferred=recv.split(/\r?\n/,1)[0].split(/\s+/)[3];
  if(!accepted.has(preferred) || !h264(sending[0]).has(preferred))return;
  const kbps=Math.min(seed,1500,Math.floor(cap/2000));
  // BUNDLE requires the same fmtp for identical payloads on receive
  // placeholders. Only append the startup hint to existing H.264 fmtp.
  const result=parts.map(s=>{
    if(!s.startsWith('m=video '))return s;
    const codecs=h264(s);
    return s.replace(/^a=fmtp:(\d+) .+$/gm,(line,pt)=>
      accepted.has(pt)&&codecs.has(pt)?line+';x-google-start-bitrate='+kbps:line);
  });
  const updated=result[parts.indexOf(recv)];
  if(hint.test(updated))return result.join('');
}

function coldVoice(report:RTCStatsReport){
  let ready=false,blocked=false;
  report.forEach(v=>{
    if(v.type!=='outbound-rtp')return;
    if(v.kind==='video' && v.packetsSent>0)blocked=true;
    if(v.kind!=='audio' || !(v.packetsSent>0) || !selectedTls443(report,v))return;
    const pair=report.get(report.get(v.transportId).selectedCandidatePairId);
    const loss=report.get(v.remoteId)?.fractionLost;
    ready=pair.currentRoundTripTime<.2 && (loss??0)<.03 &&
      (pair.availableOutgoingBitrate??300_000)<=650_000;
  });
  return ready && !blocked;
}

// Scope the compatibility shim to one publish on one SDK instance. An SDK
// upgrade, missing stats or unsupported SDP must leave normal publishing intact.
export async function withTurnScreenStart<T>(manager:Manager|undefined, track:MediaStreamTrack,
    cap:number, publish:()=>Promise<T>):Promise<T>{
  if(!manager || typeof manager.setPublisherAnswer!=='function' || cap<3_000_000)return publish();
  const pc=manager.publisher;
  const original=manager.setPublisherAnswer;
  let cold=false,used=false;
  try{
    void pc.getStats()?.then(report=>{cold=coldVoice(report)}).catch(()=>{});
  }catch{return publish()}
  const apply:Manager['setPublisherAnswer']=async (sd,n)=>{
    let modified:string|undefined;
    try{
      if(cold && !used && pc===manager.publisher && sd.type==='answer' && sd.sdp &&
        (!n || n===pc.latestOfferId) && pc.getSenders().some(s=>s.track===track)){
        modified=screenStartAnswer(pc.getLocalDescription()?.sdp??'',sd.sdp,cap);
      }
    }catch{ /* fall through to the unmodified SDK */ }
    if(!modified)return original.call(manager,sd,n);
    used=true;
    try{
      return await original.call(manager,{type:sd.type,sdp:modified},n);
    }catch(error){
      if(pc.getSignallingState()!=='have-local-offer' || (n && n!==pc.latestOfferId))throw error;
      return original.call(manager,sd,n);
    }
  };
  try{manager.setPublisherAnswer=apply}catch{return publish()}
  try{return await publish()}
  finally{if(manager.setPublisherAnswer===apply)manager.setPublisherAnswer=original}
}
