// A repair is an exact copy of an already sealed fragment, never a second
// encoding or a second decoder. Only smart rooms with buffered playout use it.
export const nackTopic = 'ss-screen-nack-v1';
export const patchTopic = 'ss-screen-patch-v1';
const maxParts = 6;
const maxAge = 240;
const budget = 128 * 1024;
type Packet = Uint8Array<ArrayBuffer>;
type History = {
  at: number;
  size: number;
  packets: Packet[];
  audience: ReadonlySet<string>;
  served?: Set<string>;
};
type Usage = { at: number; bytes: number; hits: number[]; lastId:number; consecutive:number };

export class ScreenHistory {
  private stream = -1;
  private bytes = 0;
  private frames = new Map<number,History>();
  private usage = new Map<string,Usage>();

  clear(stream = this.stream) {
    if (stream !== this.stream) return;
    this.frames.clear();
    this.usage.clear();
    this.rescued.clear();
    this.bytes = 0;
    this.stream = -1;
  }
  forget(sid:string) { this.usage.delete(sid);this.rescued.delete(sid); }

  remember(stream:number, id:number, size:number, packets:Packet[], audience:ReadonlySet<string>) {
    if (this.stream !== stream) {
      this.clear();
      this.stream = stream;
    }
    const at = performance.now();
    if (!packets.length || !audience.size || this.frames.has(id)) return;
    for (const [old,frame] of this.frames) {
      if (at-frame.at <= maxAge && this.frames.size < 20 && this.bytes+size <= 3*1024*1024) break;
      this.frames.delete(old);
      this.bytes -= frame.size;
    }
    this.frames.set(id,{at,size,packets,audience});
    this.bytes += size;
  }

  // One bounded rescue burst on a failed branch, using the very same sealed
  // fragments and audience snapshot as normal NACK repair. No new frame cache.
  private rescued=new Map<string,number>();
  rescue(stream:number,sid:string,send:(packet:Packet)=>boolean){
    const now=performance.now();
    if(stream!==this.stream || now-(this.rescued.get(sid)??-Infinity)<1200)return;
    const tail:History[]=[];
    let bytes=0;
    for(const frame of [...this.frames.values()].reverse()){
      if(tail.length===5 || now-frame.at>100 || !frame.audience.has(sid) ||
        (bytes+=frame.size)>100*1024)break;
      tail.push(frame);
    }
    if(!tail.length)return;
    this.rescued.set(sid,now);
    for(const frame of tail.reverse())for(const packet of frame.packets)if(!send(packet))return;
  }

  // The first 8 bytes identify the stream and picture. Each remaining byte
  // selects one fragment. An empty list requests a small missing picture.
  select(sid:string, request:Uint8Array) {
    if (request.length < 8 || request.length > 8+maxParts) return;
    const view = new DataView(request.buffer,request.byteOffset,request.byteLength);
    if (view.getUint32(0) !== this.stream) return;
    const id = view.getUint32(4);
    const frame = this.frames.get(id);
    const now = performance.now();
    if (!frame || now-frame.at > maxAge || !frame.audience.has(sid) || frame.served?.has(sid)) return;
    let packets = frame.packets;
    if (request.length > 8) {
      const indices = request.subarray(8);
      if (new Set(indices).size !== indices.length || indices.some(i=>i>=packets.length)) return;
      packets = Array.from(indices,i=>frame.packets[i]);
    }
    if (packets.length > maxParts) return;
    const usage = this.usage.get(sid) ?? {at:now,bytes:0,hits:[],lastId:-1,consecutive:0};
    if (now-usage.at >= 1000) { usage.at=now; usage.bytes=0; usage.hits=[]; usage.consecutive=0; }
    const bytes = packets.reduce((sum,p)=>sum+p.byteLength,0);
    if (usage.bytes+bytes > budget || usage.hits.length >= 16) return;
    usage.bytes += bytes;
    usage.consecutive=id===usage.lastId+1 ? usage.consecutive+1 : 1;
    usage.lastId=id;
    usage.hits.push(now);
    this.usage.set(sid,usage);
    (frame.served ??= new Set()).add(sid);
    const n = usage.hits.length;
    // A burst of three consecutive missing pictures needs an earlier
    // handover than intermittent loss. Do not wait for a future picture.
    const burst=usage.consecutive>=3 && now-usage.hits[n-3]<100;
    return {packets, sustained:burst || (n>=4 && now-usage.hits[n-4]<400)};
  }
}

// Wait for the start of the next frame, then leave a little time for SCTP
// reordering. The normal in-order path does not start a timer or send a probe.
export class ScreenGaps {
  private highest = -1;
  private complete = false;
  private lastArrival = -Infinity;
  private cadence = 0;
  private ahead = 0;
  private pending = new Map<number,{timer?:ReturnType<typeof setTimeout>; until:number; parts?:number[]}>();
  private send:(request:Packet)=>void;
  private missing:(id:number)=>number[] | undefined;
  constructor(send:(request:Packet)=>void, missing:(id:number)=>number[] | undefined) {
    this.send=send;
    this.missing=missing;
  }
  reset() {
    for (const item of this.pending.values()) clearTimeout(item.timer);
    this.pending.clear();
    this.highest=-1;
    this.lastArrival=-Infinity;
    this.cadence=this.ahead=0;
    this.complete=false;
  }
  // A silent video channel has no next frame to expose a hole. Reuse the
  // existing playout clock to catch a draining buffer, without polling.
  playing(stream:number,id:number) {
    if (this.cadence<4 || this.ahead>=4 || this.highest-id>4 ||
        performance.now()-this.lastArrival<46) return;
    const next=this.highest+(this.complete?1:0);
    for (let n=0;n<2 && this.ahead<4;n++) {
      let lost=next;
      while(this.pending.has(lost))lost++;
      this.schedule(stream,lost,0);
      this.ahead++;
    }
  }
  seen(stream:number,id:number,patch=false,direct=true) {
    if (id<=this.highest) return;
    if (!patch) {
      const now=performance.now();
      this.cadence=direct && now-this.lastArrival<35 ? this.cadence+1 : 0;
      this.lastArrival=now;
      this.ahead=0;
    }
    const first=this.highest+(this.complete?1:0);
    if (this.highest>=0 && id-first<=3) {
      for (let lost=first;lost<id;lost++) this.schedule(stream,lost);
    }
    this.highest=id;
    this.complete=false;
  }
  done(id:number) {
    if (id===this.highest) this.complete=true;
    if (this.pending.size) {
      clearTimeout(this.pending.get(id)?.timer);
      this.pending.delete(id);
    }
  }
  accepts(id:number,index:number) {
    const item=this.pending.get(id);
    return !!item?.parts && performance.now()<=item.until &&
      (!item.parts.length || item.parts.includes(index));
  }
  private schedule(stream:number,id:number,delay=7) {
    if(this.pending.has(id) || id>0xffffffff)return;
    const now=performance.now();
    for (const [old,item] of this.pending) if (item.until<now) this.done(old);
    if (this.pending.size>=6) return;
    const until=now+140;
    const timer=setTimeout(()=>{
      const item=this.pending.get(id);
      if (!item || performance.now()>until) return;
      const parts=this.missing(id);
      if (!parts || parts.length>maxParts) return;
      const request=new Uint8Array(8+parts.length);
      const view=new DataView(request.buffer);
      view.setUint32(0,stream);
      view.setUint32(4,id);
      request.set(parts,8);
      item.parts=parts;
      this.send(request);
    },delay);
    this.pending.set(id,{timer,until});
  }
}
