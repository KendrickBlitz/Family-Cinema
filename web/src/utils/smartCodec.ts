// Estimates stay local. Wire values contain only coarse per-tier decoder timings.
export type NativeCodec='h264'|'h265'|'av1';
export const codecs:NativeCodec[]=['h264','h265','av1'];
export type EncodeReport={adapter?:string;cached?:boolean;hevc?:string|null;h264?:string|null;av1?:string|null;
  encodeMs?:Partial<Record<'h264'|'hevc'|'av1',number>>};
export type AudiencePerf={available:boolean;decodeMs?:number;overloaded?:boolean};
export type WatchSample={received:number;decoded:number;screen:number;decodeMs:number;queue:number};
export type SmartInput={
  fps:number;height:number;motion:boolean;preferQuality:boolean;limit:number;
  local:boolean;budget?:number;loss?:number;rtt?:number;
  encoders:Partial<Record<NativeCodec,number>>;
  viewers:Record<NativeCodec,AudiencePerf>;
  estimate:(rate:number)=>{copies:number;viaServer:boolean};
};
export function encodeTimes(report?:EncodeReport|null){
  const encoders:Partial<Record<NativeCodec,number>>={};
  for(const codec of codecs){
    const key=codec==='h265'?'hevc':codec;
    const ms=report?.encodeMs?.[key];
    if(report?.[key] && ms && ms>0 && Number.isFinite(ms))encoders[codec]=ms;
  }
  return encoders;
}

// Each entry is a measured median in milliseconds. Zero is untested and -1 failed.
export function validTimings(v:unknown):v is number[]{
  return Array.isArray(v) && v.length===6 && v.every(n=>Number.isFinite(n) && (n===-1 || (n>=0 && n<=1000)));
}
export function validWatch(v:unknown):v is WatchSample{
  if(!v||typeof v!=='object')return false;
  const s=v as WatchSample;
  return [s.received,s.decoded,s.screen,s.decodeMs,s.queue].every(n=>Number.isFinite(n)&&n>=0&&n<=1000);
}
export function chooseSmart(input:SmartInput,current?:NativeCodec){
  const {fps,height,limit,budget,local,motion,preferQuality}=input;
  const frame=1000/fps;
  const weak=(input.loss??0)>3 || (input.rtt??0)>180;
  // Reserve enough forwarding capacity for the user ceiling even if a more
  // efficient codec can meet the quality target with fewer bits.
  const route=input.estimate(limit);
  const candidates=codecs.flatMap(codec=>{
    const encode=input.encoders[codec],receiver=input.viewers[codec];
    if(!encode || !receiver.available || !receiver.decodeMs ||
       encode>frame*.75 || receiver.decodeMs>frame*.75)return [];
    // A bandwidth target for comparing topologies, never a quality guarantee.
    const demand=Math.min(limit,(codec==='av1'?5.5:codec==='h265'?7:8)*1e6*
      (height/1080)**1.5*Math.sqrt(fps/60));
    const available=local || !route.copies?Infinity:budget===undefined?undefined:budget/(route.copies*1.15);
    const shortage=available===undefined?(local?0:.4):Math.max(0,1-Math.min(limit,available)/demand);
    const cost=(encode+receiver.decodeMs)*(motion?1.25:.7)
      + shortage*20 + (route.viaServer?1:0)
      + (receiver.overloaded?8:0);
    const constrained=preferQuality||weak||(!local && (budget===undefined || (available??0)<10e6 || limit<8e6));
    const quality=codec==='av1'? (constrained?5:motion?0:2) : codec==='h265'?(constrained?2:0):0;
    return [{codec,score:cost-quality,constrained,copies:route.copies}];
  });
  const best=candidates.sort((a,b)=>a.score-b.score)[0];
  if(!best)return;
  const active=candidates.find(c=>c.codec===current);
  return {...best,gain:active?active.score-best.score:Infinity};
}

// Reject stale samples, avoid adding independent PeerConnection estimates,
// and react faster to a falling estimate than to a brief upward spike.
export class UploadWindow {
  private last?:number;
  private at=-Infinity;
  private scope='';
  sample(now:number,rate:number|undefined,scope:string){
    if(this.scope!==scope || now-this.at>6500)this.last=undefined;
    this.scope=scope;
    if(rate!==undefined && Number.isFinite(rate) && rate>=0){
      this.last=this.last===undefined||rate<this.last?rate:Math.min(rate,this.last*1.25+0.25);
      this.at=now;
    }
    return this.last;
  }
}

// MFT telemetry arrives once per second. No probing or timers on the frame path.
export type LivePlan=ReturnType<typeof chooseSmart>;
export class CodecHandover {
  private last=-Infinity;
  private pending?:NativeCodec;
  private since=0;
  private count=0;
  private wanted?:NativeCodec;
  private until=0;
  private previous=0;

  committed(now:number){
    this.pending=this.wanted=undefined;
    this.count=0;
    this.until=now+8000;
  }
  consider(now:number,current:NativeCodec,plan:LivePlan,blocked=false){
    if(this.pending){
      if(now-this.since<4000)return;
      this.committed(now);
      this.until=now+30000;
      return;
    }
    if(blocked || !plan || plan.codec===current || plan.gain<.35 || now<this.until){
      this.count=0;
      return;
    }
    if(this.wanted!==plan.codec || now-this.last>2200 || !this.count){
      this.wanted=plan.codec;
      this.count=0;
      this.previous=now;
    }
    if(now-this.last<700)return;
    this.last=now;
    if(++this.count<3 || now-this.previous<1800)return;
    this.pending=plan.codec;
    this.since=now;
    return plan.codec;
  }
}
