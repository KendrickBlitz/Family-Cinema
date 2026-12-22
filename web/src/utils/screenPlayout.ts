// Native screen only. Absolute times are compared after a four-timestamp
// exchange. No dependency on synchronized Windows wall clocks.
export const syncTopic='ss-playout-v1';
const base=4e15;
const clamp=(n:number,min:number,max:number)=>Math.min(max,Math.max(min,n));
const time=()=>performance.now();
const p95=(values:number[])=>values.length?
  [...values].sort((a,b)=>a-b)[Math.floor((values.length-1)*.95)]:0;

// The existing authenticated 64-bit timestamp has ample integer precision.
// Marked timestamps carry tenths of a millisecond and a common target delay.
// Old clients can still decode them as ordinary monotonically increasing PTS.
export function unpackStamp(stamp:number) {
  if(stamp<base||!Number.isSafeInteger(stamp))return;
  const delay=(stamp-base)%256;
  if(delay<60||delay>220)return;
  return {sent:Math.floor((stamp-base)/256)/10,delay};
}
type ClockSample={rtt:number;offset:number;at:number};
export class ScreenClock {
  samples:ClockSample[]=[];
  offset?:number;
  accept(t0:number,t1:number,t2:number,t3:number) {
    const rtt=t3-t0-(t2-t1);
    if(!Number.isFinite(rtt)||t2<t1||rtt<-.5||rtt>1200)return;
    const offset=(t1-t0+t2-t3)/2;
    this.samples=this.samples.filter(s=>t3-s.at<12000).slice(-19);
    this.samples.push({rtt,offset,at:t3});
    const best=this.samples.reduce((a,b)=>a.rtt<b.rtt?a:b);
    const prev=this.offset;
    this.offset=prev===undefined||Math.abs(prev-best.offset)>100?best.offset:
      prev+clamp(best.offset-prev,-2,2);
  }
}

// Hold compressed access units, not GPU surfaces. A single timer per stream
// allows reordering until the render deadline, never blocking the forwarder.
export class FrameQueue {
  private items=new Map<number,{due:number;bytes:number;key:boolean;grace?:number;deliver:()=>void}>();
  private timer?:ReturnType<typeof setTimeout>;
  private deadline=Infinity;
  private last=-1;
  private bytes=0;
  private recovering=false;
  has(id:number){return this.items.has(id)}
  reset(){
    clearTimeout(this.timer);
    this.timer=undefined;
    this.deadline=Infinity;
    this.items.clear();
    this.last=-1;
    this.bytes=0;
    this.recovering=false;
  }
  push(id:number,key:boolean,bytes:number,due:number,deliver:()=>void,recover:()=>void) {
    if(id<=this.last || this.items.has(id))return;
    // A large IDR can arrive just after smaller dependent frames. Clearing
    // those on a late key creates a fresh gap immediately after recovery.
    if(this.items.size>=20||this.bytes+bytes>6*1024*1024||time()-due>(key?320:160)) {
      this.reset();this.recovering=true;recover();
    }
    if(this.recovering&&!key)return;
    this.recovering=false;
    this.items.set(id,{due,bytes,key,deliver});
    this.bytes+=bytes;
    if(due<this.deadline)this.arm(due);
  }
  private arm(due:number) {
    clearTimeout(this.timer);
    this.deadline=due;
    this.timer=setTimeout(()=>this.drain(),Math.max(0,Math.ceil(due-time())));
  }
  private drain() {
    this.deadline=Infinity;
    while(this.items.size){
      let next=Infinity;
      for(const id of this.items.keys())if(id<next)next=id;
      const item=this.items.get(next)!;
      if(item.due>time()+.4){this.arm(item.due);return}
      // Fragments can complete out of order after a large key. When both
      // deadlines are already past, leave a small window for the missing
      // predecessor instead of invalidating the whole GOP. No delay on
      // contiguous frames or an independently decodable keyframe.
      if(!item.key && this.last>=0 && next>this.last+1){
        const now=time();
        item.grace??=now+12;
        if(now<item.grace){this.arm(item.grace);return}
      }
      this.items.delete(next);
      this.bytes-=item.bytes;
      this.last=next;
      item.deliver();
    }
  }
}

type Output={
  send:(id:string,msg:string)=>void;
  audio:(id:string,ms:number)=>void;
  receiver:(id:string)=>RTCRtpReceiver|undefined;
};
type Sink={
  source:string;stream:number;clock:ScreenClock;lastPing:number;probe?:number;
  startup?:{sent:number;due:number};
  arrivals:number[];delay:number;audio:number;lastStats:number;lastAudio:number;
  old?:{receiver:RTCRtpReceiver;count:number;delay:number};
};
export class ScreenPlayout {
  private out:Output;
  private input?:Sink;
  private stream?:number;
  private target=105;
  private desired=105;
  private lastStep=0;
  private lastPoll=0;
  private reports=new Map<string,{at:number;need:number}>();
  constructor(out:Output){this.out=out}
  stamp(stream:number) {
    const now=time();
    if(this.stream!==stream){
      this.stream=stream;
      this.target=this.desired=105;
      this.lastPoll=this.lastStep=now;
      this.reports.clear();
    }
    if(now-this.lastPoll>=500){
      this.lastPoll=now;
      let need=85;
      for(const [id,r] of this.reports){
        if(now-r.at>4000)this.reports.delete(id);
        else need=Math.max(need,r.need);
      }
      if(Math.abs(need-this.desired)>=6)this.desired=clamp(need,85,200);
    }
    // Grow faster than we shrink. Do not introduce a timestamp jump on a cut.
    const delta=Math.min(40,now-this.lastStep);
    this.target+=clamp(this.desired-this.target,-delta*.007,delta*.038);
    this.lastStep=now;
    return base+Math.floor(now*10)*256+Math.round(this.target);
  }
  stop(stream:number){
    if(stream===this.stream){this.stream=undefined;this.reports.clear()}
  }
  forget(id:string){this.reports.delete(id);if(this.input?.source===id)this.reset()}
  reset() {
    if(this.input)this.out.audio(this.input.source,0);
    this.input=undefined;
  }
  message(from:string,text:string){
    if(text.length>220)return;
    const now=time();
    let data;
    try{data=JSON.parse(text)}catch{return}
    if(!Array.isArray(data)||!data.every(Number.isFinite))return;
    const [kind,stream,t0,t1,t2]=data;
    if(kind===0 && this.stream!==undefined && stream===this.stream && data.length===4){
      const previous=this.reports.get(from);
      if(previous && now-previous.at<100)return;
      this.reports.set(from,{at:now,need:clamp(t1,0,200)});
      this.out.send(from,JSON.stringify([1,stream,t0,now,time()]));
    }else if(kind===1 && data.length===5){
      const s=this.input;
      if(s && stream===s.stream && from===s.source && t0===s.probe){
        s.probe=undefined;
        s.clock.accept(t0,t1,t2,now);
      }
    }
  }
  deadline(source:string,stream:number,stamp:number) {
    const meta=unpackStamp(stamp);
    if(!meta)return;
    const now=time();
    if(!this.input||this.input.source!==source||this.input.stream!==stream){
      this.reset();
      this.input={source,stream,clock:new ScreenClock(),lastPing:-Infinity,arrivals:[],
        delay:meta.delay,audio:this.out.receiver(source)?84:0,lastStats:-Infinity,lastAudio:-Infinity};
    }
    const s=this.input;
    const offset=s.clock.offset;
    const age=offset===undefined?0:now+offset-meta.sent;
    if(offset!==undefined && age>=-20 && age<1000){
      s.arrivals.push(Math.max(0,age));
      if(s.arrivals.length>90)s.arrivals.shift();
    }
    s.delay=meta.delay;
    if(now-s.lastPing>=(s.clock.samples.length<4?180:800)){
      s.lastPing=s.probe=now;
      const need=Math.ceil(Math.max(s.audio+10,p95(s.arrivals)+24));
      this.out.send(source,JSON.stringify([0,stream,now,need]));
    }
    if(now-s.lastStats>=850){
      s.lastStats=now;
      const receiver=this.out.receiver(source);
      if(receiver){if(!s.audio)s.audio=84;void this.sampleAudio(s,receiver)}
      else s.audio=0;
    }
    if(now-s.lastAudio>=180){
      s.lastAudio=now;
      this.out.audio(source,s.audio?clamp(meta.delay-s.audio,0,170):0);
    }
    let due=now+clamp(meta.delay-age-3,-300,210);
    // Before clock lock the large first IDR can have a later deadline
    // than the short deltas behind it. Catch up gradually for the first
    // samples only. Never wait longer than the original startup buffer.
    if(s.clock.samples.length<2){
      const prev=s.startup;
      if(!prev || meta.sent>prev.sent){
        if(prev && meta.sent-prev.sent<80 && due>=now-30){
          due=Math.min(now+meta.delay,Math.max(due,prev.due+Math.min(8,meta.sent-prev.sent)));
        }
        s.startup={sent:meta.sent,due};
      }
    }
    return due;
  }
  private async sampleAudio(s:Sink,receiver:RTCRtpReceiver){
    try{
      const stats=await receiver.getStats();
      if(this.input!==s||this.out.receiver(s.source)!==receiver)return;
      let rtt=0,jitter=20;
      stats.forEach(r=>{
        if(r.type==='candidate-pair'&&r.nominated&&r.currentRoundTripTime>=0)
          rtt=r.currentRoundTripTime*1000;
        if(r.type==='inbound-rtp'&&r.kind==='audio'&&r.jitterBufferEmittedCount>0){
          const old=s.old?.receiver===receiver?s.old:undefined;
          const count=r.jitterBufferEmittedCount-(old?.count??0);
          if(count>0)jitter=(r.jitterBufferDelay-(old?.delay??0))*1000/count;
          s.old={receiver,count:r.jitterBufferEmittedCount,delay:r.jitterBufferDelay};
        }
      });
      // Packetization, Web Audio and the local playback pipeline are estimates.
      // Timed PCM pulses through the desktop worklet, mixer and Opus chain
      // measured ~62 ms before the variable receiver jitter buffer.
      const estimate=clamp(62+jitter+rtt/2,55,210);
      if(Number.isFinite(estimate))s.audio=s.audio*.65+estimate*.35;
    }catch{ /* An audio track can be replaced during an ICE transition. */ }
  }
}

// A real-time sender cannot let one slow SFU publication stall direct peers.
// Bound retained bytes/time and resume only at an independently decodable frame.
export class RelayQueue {
  private queue:{start:number;bytes:number;run:()=>Promise<void>}[]=[];
  get backlog(){return this.bytes}
  private busy=false;
  private bytes=0;
  private epoch=0;
  private waiting=false;
  clear(){
    this.epoch++;
    this.bytes=0;
    this.queue=[];
    this.waiting=false;
  }
  enqueue(key:boolean,bytes:number,run:()=>Promise<void>,request:()=>void){
    const now=time();
    if(this.bytes+bytes>4*1024*1024||this.queue.length>=10||
        (this.queue.length&&now-this.queue[0].start>135)){
      this.clear();this.waiting=true;request();
    }
    if(this.waiting&&!key)return;
    this.waiting=false;
    this.bytes+=bytes;
    this.queue.push({start:now,bytes,run});
    if(!this.busy)void this.flush(request);
  }
  private async flush(request:()=>void) {
    this.busy=true;
    while(this.queue.length){
      const entry=this.queue.shift()!;
      const epoch=this.epoch;
      this.bytes-=entry.bytes;
      try{await entry.run()}catch{
        if(this.epoch===epoch){
          this.clear();this.waiting=true;request();
        }
      }
    }
    this.busy=false;
  }
}


// Compare buffered bytes with the recent encoded rate. A single IDR burst
// should drain without changing topology. Persistent backlog is different.
export class SendPressure {
  private last=0;
  private since=0;
  private bytes=0;
  private from=-1;
  private rate=1000; // bytes per millisecond, warm up at 8 Mbps
  update(queued:number,bytes:number,now:number) {
    if(now-this.last>1000 || !this.last){
      this.from=-1;this.bytes=0;this.since=now;this.rate=1000;
    }
    this.last=now;
    this.bytes+=bytes;
    const elapsed=now-this.since;
    if(elapsed>=450){
      this.rate=clamp(this.rate*.45+.55*this.bytes/elapsed,190,6000);
      this.since=now;this.bytes=0;
    }
    const ms=queued/this.rate;
    if(ms<45)this.from=-1;
    if(ms>95&&this.from<0)this.from=now;
    return queued>512*1024 || (this.from>=0 && now-this.from>=130 && ms>75);
  }
}
