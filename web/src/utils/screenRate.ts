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
  constructor(limit:number,apply:(bps:number)=>void){
    this.current=this.limit=limit;
    this.floor=Math.min(limit,1_200_000);
    this.apply=apply;
  }
  get target(){return this.current}
  // Called before the first fragment. Each path carries one copy of the
  // encrypted frame. Count the SFU once regardless of subscriber count.
  observe(now:number,bytes:number,read:()=>Map<string,number>){
    const sent=this.sent;
    this.sent+=bytes;
    if(now-this.last<26)return;
    const queues=read();
    const routes=JSON.stringify([...queues.keys()]);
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
    while(this.samples.length && now-this.samples[0].t>155)this.samples.shift();
    const first=this.samples[0];
    const prior=this.samples.at(-1);
    this.samples.push({t:now,sent,queued});
    if(ms<15)this.pressure=undefined;
    if(ms>=26)this.pressure??=now;
    if(ms>=16)this.stable=undefined;
    else this.stable??=now;
    if(!first||!prior||now-first.t<60)return;
    // Estimate actual drain from submitted bytes minus growth of the queue.
    // Samples from before the bottleneck would inflate its capacity.
    const start=this.pressure===undefined?first:
      this.samples.find(s=>s.t>=this.pressure! && s.t<now)??first;
    const moved=sent-start.sent-(queued-start.queued);
    const drain=Math.max(0,moved*8000/(now-start.t));
    if(this.pressure!==undefined && now-this.pressure>=28 && ms>=38 &&
       queued>prior.queued && queued>first.queued+this.current*.0015 &&
       now-this.changed>=(this.lastProbe===this.changed?90:340)){
      const next=Math.max(this.floor,Math.round(Math.min(this.current*.78,drain*.72)/50000)*50000);
      if(next<this.current){
        this.failures=now-this.lastProbe<1900?Math.min(3,this.failures+1):0;
        this.retryAfter=now+1500*2**this.failures;
        this.holdUntil=now+1200;
        this.change(now,next);
      }
    }else if(this.current<this.limit && this.stable!==undefined && now-this.stable>=700 &&
      now>=this.retryAfter && now-this.changed>=850 && drain>=this.current*.55){
      // Probe only while sending real motion. An idle desktop says nothing
      // about spare capacity.
      this.lastProbe=now;
      this.change(now,Math.min(this.limit,Math.round(this.current*1.25/50000)*50000));
    }
  }
  private change(now:number,next:number){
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
