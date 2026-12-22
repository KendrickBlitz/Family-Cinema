// One hardware encoder feeds every path. Only a common bottleneck justifies
// reducing picture quality for the room. A bad branch is rerouted separately.
export class ScreenRate {
  private limit:number;
  private floor:number;
  private apply:(bps:number)=>void;
  private last=-Infinity;
  private stable?:number;
  private changed=-Infinity;
  private pressure?:number;
  private samples:{t:number;sent:number;queued:number}[]=[];
  private routes='';
  private sent=0;
  private holdUntil=0;
  private retryAfter=0;
  private lastProbe=-Infinity;
  private failures=0;
  private current:number;
  private pendingCeiling?:number;
  private ceilingSince=0;
  private nextPacket=0;
  private paced=false;
  private opening?:number;
  private lastBurst=-Infinity;
  // A large recovery frame may temporarily put hash proofs several frames
  // ahead of media. Bound and debounce the grace period, even on PLI storms.
  keyframe(now:number,size:number){
    const duration=8000*size/this.current;
    if(!this.paced || duration<38 || now-this.lastBurst<600)return;
    this.lastBurst=now;
    this.holdUntil=Math.max(this.holdUntil,now+Math.min(320,duration+75));
  }
  constructor(limit:number,apply:(bps:number)=>void){
    this.current=this.limit=limit;
    this.floor=Math.min(limit,1_200_000);
    this.apply=apply;
  }
  get compressed(){return this.paced}
  get target(){return this.current}
  startCompressed(cap?:number){
    this.paced=true;
    this.current=Math.max(this.floor,Math.min(this.limit,cap??this.limit));
    return this.current;
  }
  // Keep one frame of credit. Spread bursts, but never build a second
  // unbounded transport queue or intentionally wait more than 10 ms.
  pace(now:number,bytes:number){
    if(!this.paced)return 0;
    const delay=Math.min(10,Math.max(0,this.nextPacket-now-17));
    this.nextPacket=Math.min(now+45,Math.max(now,this.nextPacket)+bytes*8000/(this.current*1.15));
    return delay>=2 ? Math.floor(delay) : 0;
  }
  // Called before the first fragment. Each path carries one copy of the
  // encrypted frame. Count the SFU once regardless of subscriber count.
  observe(now:number,bytes:number,read:()=>Map<string,number>,sharedRate?:number){
    const sent=this.sent;
    this.sent+=bytes;
    if(now-this.last<26)return;
    const ceiling=sharedRate===undefined?this.limit:Math.max(this.floor,Math.min(this.limit,sharedRate));
    if(this.pendingCeiling!==ceiling){
      this.pendingCeiling=ceiling;
      this.ceilingSince=now;
    }
    const queues=read();
    const routes=JSON.stringify([...queues.keys()]);
    // An observed capacity cut on the same single feed must beat the
    // receiver's branch-failure detector. Keep debounce on fan-out changes.
    const cut=this.paced && queues.size===1 && routes===this.routes &&
      now-this.last<400 && ceiling<this.current*.75;
    if(this.current>ceiling && (cut || (now-this.ceilingSince>=450 && now-this.changed>=340))){
      this.change(now,ceiling);
      if(cut)this.holdUntil=now+400;
      this.retryAfter=now+1200;
    }
    if(routes!==this.routes||now-this.last>400){
      this.samples=[];
      this.pressure=this.stable=undefined;
      this.routes=routes;
      this.holdUntil=0;
    }
    this.last=now;
    if(!queues.size)return;
    const queued=Math.min(...queues.values());
    const ms=8000*queued/this.current;
    // Real media queued on every route explains a short lead of control
    // messages. The viewer still enforces its bounded silence watchdog.
    if(this.paced && ms>=28 && queued<512*1024)this.holdUntil=Math.max(this.holdUntil,now+120);
    while(this.samples.length && now-this.samples[0].t>155)this.samples.shift();
    const first=this.samples[0];
    const prior=this.samples.at(-1);
    this.samples.push({t:now,sent,queued});
    if(ms<15)this.pressure=undefined;
    if(ms>=26)this.pressure??=now;
    if(ms>=16)this.stable=undefined;
    else this.stable??=now;
    if(!first||!prior||now-first.t<60)return;
    // A short initial IDR burst on a known budget is not evidence that
    // the link cannot sustain the predicted target. Severe backlog wins.
    if(this.paced && sharedRate!==undefined && ms<140 && now-(this.opening??=first.t)<150)return;
    // Estimate actual drain from submitted bytes minus growth of the queue.
    // Samples from before the bottleneck would inflate its capacity.
    const start=this.pressure===undefined?first:
      this.samples.find(s=>s.t>=this.pressure! && s.t<now)??first;
    const moved=sent-start.sent-(queued-start.queued);
    const drain=Math.max(0,moved*8000/(now-start.t));
    // A high-complexity frame can create a short queue on a healthy link.
    // Use the measured drain and the independent path budget to distinguish
    // encoder bursts from real congestion. Never suppress an explicit cut.
    const burst=this.paced && sharedRate!==undefined && ceiling>=this.current &&
      ms<110 && (drain>=this.current*.93 || now-this.lastBurst<115);
    if(!burst && this.pressure!==undefined && now-this.pressure>=28 && ms>=38 &&
       queued>prior.queued && queued>first.queued+this.current*.0015 &&
       now-this.changed>=(this.lastProbe===this.changed?90:340)){
      const next=Math.max(this.floor,Math.round(Math.min(this.current*.78,drain*.72)/50000)*50000);
      if(next<this.current){
        this.failures=now-this.lastProbe<1900?Math.min(3,this.failures+1):0;
        this.retryAfter=now+1500*2**this.failures;
        this.holdUntil=now+1200;
        this.change(now,next);
      }
    }else if(this.current<ceiling && this.stable!==undefined && now-this.stable>=700 &&
      now>=this.retryAfter && now-this.changed>=850 && drain>=this.current*.55){
      // Probe only while sending real motion. An idle desktop says nothing
      // about spare capacity.
      this.lastProbe=now;
      this.change(now,Math.min(ceiling,Math.round(this.current*1.25/50000)*50000));
    }
  }
  private change(now:number,next:number){
    this.nextPacket=0;
    this.current=next;
    this.changed=now;
    this.samples=[];
    this.pressure=this.stable=undefined;
    this.apply(next);
  }
  // Allow one adaptation interval to drain a shared backlog before moving
  // individual links. The hard byte limit always wins.
  draining(now:number){return now<this.holdUntil}
}
