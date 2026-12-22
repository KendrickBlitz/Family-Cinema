// Lab-only two-hop video distribution. No RTP track or microphone routing here.
export type TreeRole = 'off' | 'branch' | 'viewer' | 'auto';
type Role = Exclude<TreeRole, 'off'>;
type Cap = {role: Role; neighbors: string[]; modern?:boolean; relay?:boolean; videoServer?:boolean; warm?:boolean; wide?:boolean; watching?:boolean};
export interface TreePeer {
  sid: string;
  queued?:()=>number;
  note: (text: string) => boolean;
  forward: (packet: Uint8Array<ArrayBuffer>) => boolean;
}
type Route = {first?:number; source:string; stream:number; upstream:string; children:string[]; rev:number; server:boolean; dynamic:boolean};
const prefix = 'tree1:';
const validId = (x:unknown):x is string => typeof x==='string' && x.length>0 && x.length<=128;
const validNumber = (x:unknown):x is number => typeof x==='number' && x===(x>>>0);
function note(peer:TreePeer, data:unknown[]) {
  return peer.note(prefix+JSON.stringify(data));
}

// Only schedule explicit volunteers, and only when BOTH ends report the link.
// Everyone outside this fixed tree keeps the existing direct or SFU path.
export function fixedTree(ready:Map<string,Cap>) {
  const sorted=[...ready.keys()].sort();
  const branches=sorted.filter(id=>ready.get(id)!.role==='branch').slice(0,2);
  const parent=new Map<string,string>();
  const load=new Map(branches.map(id=>[id,0]));
  for (const id of sorted) {
    const viewer=ready.get(id)!;
    if (viewer.role!=='viewer' || viewer.watching===false) continue;
    const best=branches.filter(b=>load.get(b)!<2 && viewer.neighbors.includes(b) &&
      ready.get(b)!.neighbors.includes(id)).sort((a,b)=>load.get(a)!-load.get(b)!)[0];
    if (!best) continue;
    parent.set(id,best);
    load.set(best,load.get(best)!+1);
  }
  return parent;
}

// Each participant advertises only direct session IDs. A viewer never uploads.
// Normal plans allow two volunteers with two leaves each. Compressed
// sessions may instead choose a single capable volunteer with five leaves.
export type AutoHealth = {
  at:number;
  lag:number;
  budget:number;
  links:Map<string,{rtt:number; queue:number}>;
};
export type RoomPolicy = {
  // Usable source upload (bits/s), after reserving headroom. A LAN copy
  // consumes local bandwidth but does not use a WAN upload slot.
  upload:number;
  lowUplink?:boolean;
  local:ReadonlySet<string>;
  reachable:ReadonlySet<string>;
  serverActive:boolean;
  sharedExit?:boolean;
  unknownCapacity?:boolean;
  serverViewers?:number;
  serverRtt?:number;
  rtt:ReadonlyMap<string,number>;
  existing:ReadonlySet<string>;
};
type Distribution = {parents:Map<string,string>; server:Set<string>; copies:number};

export function chooseTree(caps:Map<string,Cap>, metrics:Map<string,AutoHealth>,
    current:Map<string,string>, source:string, bitrate:number, now:number, blocked:Map<string,number>) {
  return planDistribution(caps,metrics,current,source,bitrate,now,blocked).parents;
}

// Evaluate each feasible two-hop assignment alongside the direct and one-copy
// SFU alternatives. The control plane invokes this, never the fragment loop.
export function planDistribution(caps:Map<string,Cap>, metrics:Map<string,AutoHealth>,
    current:Map<string,string>, source:string, bitrate:number, now:number, blocked:Map<string,number>,
    policy?:RoomPolicy):Distribution {
  const members=[...caps.keys()].sort();
  const eligible=members.filter(id=>caps.get(id)!.role==='auto' && caps.get(id)?.relay!==false && (blocked.get(id)??0)<=now);
  const single=!!(policy?.lowUplink && !policy.unknownCapacity);
  const candidates=eligible.flatMap(id=>{
    // A local helper uploading to outsiders uses the same WAN budget.
    if(policy?.local.has(id))return [];
    const h=metrics.get(id);
    const incoming=h?.links.get(source);
    if(!h || !incoming || now-h.at>3200 || incoming.rtt>210 || h.lag>180) return [];
    const slots=Math.min(2,Math.floor(h.budget/(1.3*bitrate)));
    if(!slots)return [];
    return [{id,h,slots,cost:incoming.rtt+Math.min(h.lag,100)}];
  });
  const cost=(b:typeof candidates[number],id:string)=>{
    const link=b.h.links.get(id);
    if(!link || !caps.get(b.id)!.neighbors.includes(id) || !caps.get(id)!.neighbors.includes(b.id) ||
       !caps.get(id)!.modern || caps.get(id)!.role==='branch' || link.rtt>210 ||
       link.queue>192*1024) return Infinity;
    // Retain a healthy path when another candidate is only marginally faster.
    return b.cost+link.rtt+link.queue*8000/bitrate-(current.get(id)===b.id?90:0);
  };
  const slots=policy ? Math.floor(policy.upload/(1.3*bitrate)) : Infinity;
  const demand=members.filter(id=>caps.get(id)!.watching!==false && !policy?.local.has(id));
  // When the SFU shares the uplink, moving N direct peers to it still
  // costs N external copies. Keep it available for real connectivity faults.
  const canOffload=policy?.sharedExit ? [] : demand.filter(id=>policy?.reachable.has(id) && caps.get(id)?.modern &&
    caps.get(id)?.role!=='branch').sort((a,b)=>{
      const priority=(id:string)=>(policy?.rtt.get(id)??0)+(policy?.existing.has(id)?90:0);
      return priority(b)-priority(a);
    });
  let best:Distribution={parents:new Map(),server:new Set(),copies:Infinity},score=Infinity;
  const consider=(parents:Map<string,string>,latency:number)=>{
    if(!Number.isFinite(latency))return;
    const roots=new Set(parents.values());
    const active=policy?.sharedExit ? policy.serverViewers??Number(!!policy.serverActive) : Number(!!policy?.serverActive);
    const wan=demand.length-parents.size+[...roots].filter(id=>caps.get(id)?.watching===false && !policy?.local.has(id)).length;
    const direct=wan+active;
    const server=new Set<string>();
    // Without upload evidence keep the voluntary tree's legacy ranking.
    if(!policy){
      if(parents.size>best.parents.size || (parents.size===best.parents.size && latency<score)){
        best={parents,server,copies:direct};score=latency;
      }
      return;
    }
    // Prefer direct paths when all copies fit. Avoid sending a root through
    // the SFU, as it needs the original direct feed to forward ciphertext.
    const evaluate=(copies:number)=>{
      const excess=Math.max(0,copies-slots);
      const cost=excess*1e6 + server.size*(450+Math.min(500,policy.serverRtt??80)) +
        (server.size && !active ? 200:0) + parents.size*110 + latency;
      if(cost<score){best={parents,server:new Set(server),copies};score=cost}
    };
    evaluate(direct);
    if(direct<=slots)return;
    for(const id of canOffload){
      if(roots.has(id)||parents.has(id))continue;
      server.add(id);
      const copies=wan-server.size+1;
      evaluate(copies);
      if(copies<=slots)break;
    }
  };
  consider(new Map(),0);
  if(policy && best.copies<=slots && !best.server.size)return best;
  // A single independent volunteer can take up to five children. Require
  // mutual connectivity, a fresh budget for every copy and explicit new
  // receiver support. The normal two-by-two planner remains the fallback.
  if(single && slots<demand.length && demand.length<=6){
    for(const b of candidates){
      if(!caps.get(b.id)?.wide || (!demand.includes(b.id) && ![...current.values()].includes(b.id)))continue;
      const leaves=demand.filter(id=>id!==b.id);
      if(leaves.length>5 || leaves.length*1.3*bitrate>b.h.budget)continue;
      consider(new Map(leaves.map(id=>[id,b.id])),leaves.reduce((sum,id)=>sum+cost(b,id),0));
    }
  }
  for(let i=0;i<candidates.length;i++) for(let j=i;j<candidates.length;j++){
    const roots=i===j?[candidates[i]]:[candidates[i],candidates[j]];
    const leaves=demand.filter(id=>!roots.some(b=>b.id===id));
    // Keep the cheapest assignment for each occupancy of the two branches.
    let states=new Map([[0,{v:0,plan:new Map<string,string>()}]]);
    for(const leaf of leaves){
      const next=new Map(states);
      for(const [mask,s] of states) for(let k=0;k<roots.length;k++){
        const b=roots[k],load=k?Math.floor(mask/3):mask%3;
        if(load>=b.slots)continue;
        const key=mask+(k?3:1);
        const v=s.v+cost(b,leaf)+(load?12:0);
        if(v<(next.get(key)?.v??Infinity))next.set(key,{v,plan:new Map(s.plan).set(leaf,b.id)});
      }
      states=next;
    }
    for(const {v,plan} of states.values())if(plan.size)consider(plan,v);
  }
  return best;
}

type Progress={ pulseAt:number; since:number; last:number; received:number; sent:number; bad:number; failed:boolean };
const progress=(now:number):Progress=>({pulseAt:now,since:now,last:now,received:0,sent:0,bad:0,failed:false});

async function digest(data:Uint8Array<ArrayBuffer>) {
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256',data))));
}

export class VideoTree {
  private peers=new Map<string,TreePeer>();
  private caps=new Map<string,Cap>();
  private parent=new Map<string,string>();
  private incoming?:Route;
  private proofs=new Map<number,string>();
  private pending=new Map<number,(hash:string)=>void>();
  private lastPlan=0;
  private stream?:number;
  private failure=false;
  private suspended=new Set<string>();
  private report='';
  private readonly role:Role;
  private readonly status:(text:string)=>void;
  private readonly changed:()=>void;
  private budget:number;
  setBudget(mbps:number) {
    if (this.role==='auto' && Number.isFinite(mbps)) this.budget=Math.round(Math.max(0,Math.min(100,mbps))*1e6);
  }
  private self='';
  private timer?:ReturnType<typeof setInterval>;
  private lastTick=0;
  private probes=new Map<string,number>();
  private samples=new Map<string,{at:number;rtt:number}>();
  private metrics=new Map<string,AutoHealth>();
  private blocked=new Map<string,number>();
  private videoRelay=new Set<string>();
  private policy?:Omit<RoomPolicy,'existing'>;
  private planned=new Set<string>();
  private unavailableUntil=new Map<string,number>();
  // Aggregate ceiling is only used by the opt-in adaptive hardware encoder.
  sharedRate?:number;
  private growth=0;
  private pendingUpload=0;
  // Extra direct copies are allowed only during a confirmed increase in
  // capacity. Never prolong a bad route for departures or congestion.
  private warm?:{pending:Set<string>;until:number;left:number;bytes:number;token:number};
  private warmToken=0;
  private receipt?:{token:number;rev:number};
  private lastProof=0;
  private liveProofs=0;
  private steady=0;
  private proofDebt=0;
  rescue?:(stream:number,peer:TreePeer)=>void;
  private spacing=17;
  warming(sid:string){return this.warm?.pending.has(sid)??false}
  private finishWarm(){
    this.warm=undefined;
    this.replan();
  }

  // Only the publisher spends this budget. Failovers take effect immediately,
  // but demand three healthy samples before buying more direct copies.
  setDistribution(policy?:Omit<RoomPolicy,'existing'>,knownExit?:boolean){
    if(!policy){
      this.growth=0;
      // A data-only path may stop reporting BWE after offload. Never interpret
      // that as new capacity. Membership updates still revoke unavailable paths.
      if(this.stream!==undefined && (knownExit===undefined || !this.policy?.sharedExit))return;
    }else{
      const old=this.policy?.unknownCapacity?undefined:this.policy?.upload;
      if(old!==undefined && policy.upload>old && this.stream!==undefined){
        this.pendingUpload=this.growth?Math.min(this.pendingUpload,policy.upload):policy.upload;
        policy={...policy,upload:++this.growth>=3?this.pendingUpload:old};
        if(this.growth>=3)this.growth=0;
      }else this.growth=0;
    }
    const growing=!!(policy && this.policy && policy.upload>this.policy.upload);
    this.policy=policy;
    if(this.stream!==undefined)this.replan(growing);
  }

  // Membership and SFU availability change independently of diagnostics.
  setServerState(reachable:Set<string>,serverActive:boolean,serverViewers=Number(serverActive)){
    if(!this.policy)return;
    this.policy={...this.policy,reachable,serverActive,serverViewers};
    if(this.stream!==undefined)this.replan();
  }

  private cooldown=new Map<string,{until:number;strikes:number;good:number;restored:number}>();
  private backoff(sid:string){
    const prior=this.cooldown.get(sid),now=performance.now();
    const strikes=prior && (!prior.restored||now-prior.restored<45000)?Math.min(4,prior.strikes+1):0;
    this.cooldown.set(sid,{until:now+Math.min(120000,12000*2**strikes),strikes,good:0,restored:0});
  }
  tryDirect(sid:string,now:number,healthy=true){
    const state=this.cooldown.get(sid);
    if(!state||now<state.until||state.restored||this.stream===undefined)return;
    if(!healthy){state.good=0;return}
    if(++state.good<3)return;
    state.restored=now;
    this.suspended.delete(sid);
    const changed=this.videoRelay.delete(sid);
    this.lastPlan=0;
    this.replan();
    if(changed)this.changed();
  }
  private seq=0;
  private lastPulse=0;
  private bitrate=8e6;
  private automatic=false;
  private revision=0;
  private progress=progress(0);
  private rateWindow=0;
  private rateBytes=0;
  private notWatching = new Set<string>();
  private watching = true;
  private volunteer = true;
  private roots = new Set<string>();
  private retireTimer?: ReturnType<typeof setTimeout>;

  // The publisher only needs to feed a paused peer while a route depends on it.
  feedsChildren(sid: string) { return this.roots.has(sid); }

  setWatching(sid: string, watching: boolean) {
    if (this.notWatching.has(sid) === !watching) return;
    if (watching) this.notWatching.delete(sid);
    else this.notWatching.add(sid);
    this.replan();
  }

  setLocalPolicy(watching: boolean, volunteer: boolean) {
    if (this.watching !== watching) {
      this.watching = watching;
      this.progress = progress(performance.now());
      this.describeInput();
    }
    if (this.role === 'viewer' || volunteer === this.volunteer) return;
    this.volunteer = volunteer;
    for (const peer of this.peers.values()) note(peer, this.ready());
    this.checkRetirement();
  }

  private checkRetirement() {
    const r = this.incoming;
    if (this.volunteer || !r?.children.length) {
      clearTimeout(this.retireTimer);
      this.retireTimer = undefined;
      return;
    }
    // Keep the old path alive until a replacement route arrives. Older sources
    // understand 'drop' but do not understand the new capability flag.
    if (this.retireTimer !== undefined) return;
    this.retireTimer = setTimeout(() => {
      this.retireTimer = undefined;
      const active = this.incoming;
      if (this.volunteer || !active?.children.length) return;
      const peer = this.peers.get(active.source);
      if (peer) note(peer,['drop',active.stream]);
      active.children = [];
      this.describeInput();
    }, 1200);
  }

  private describeInput() {
    const r = this.incoming;
    if (!r) return;
    if (!this.watching && !r.children.length) return this.show('');
    this.show(r.server ? '投屏 · 服务器中继' : r.upstream ? '好友转发 · 第 2 跳' :
      r.children.length ? (this.watching ? '直收 · ' : '仅转发 · ') + '协助转发给 ' + r.children.length + ' 人' : '投屏直收');
  }

  private ready() {
    return ['ready',this.role,[...this.peers.keys()],2,this.volunteer,true,true,this.role==='auto'];
  }
  private monitor() {
    const needed=this.peers.size>0 && (this.role==='auto'||[...this.caps.values()].some(c=>c.role==='auto'));
    if(!needed && this.timer!==undefined){clearInterval(this.timer);this.timer=undefined}
    if(needed && this.timer===undefined){
      this.lastTick=performance.now();
      this.timer=setInterval(()=>this.sample(),800);
      this.sample();
    }
  }
  private sample() {
    const now=performance.now();
    const lag=Math.max(0,now-this.lastTick-800);
    this.lastTick=now;
    for(const [key,until] of this.blocked)if(until<=now)this.blocked.delete(key);
    if(this.role==='auto'){
      const links=[];
      for(const [sid,p] of this.peers){
        if(!this.caps.get(sid)?.modern)continue;
        const previous=this.samples.get(sid);
        if(previous && now-previous.at<2200)
          links.push([sid,Math.round(previous.rtt),p.queued?.()??0]);
        this.probes.set(sid,now);
        note(p,['ping',now]);
      }
      if(links.length) {
        const report=prefix+JSON.stringify(['quality',links,Math.round(lag),this.budget]);
        for(const [sid,p] of this.peers)if(this.caps.get(sid)?.modern)p.note(report);
      }
    }
    if(this.stream!==undefined)this.replan();
  }
  private health(from:string,op:string,a:unknown,b:unknown,c:unknown) {
    if(!this.caps.get(from)?.modern)return;
    if(op==='ping' && typeof a==='number' && Number.isFinite(a))note(this.peers.get(from)!,['pong',a]);
    if(op==='pong' && typeof a==='number' && this.probes.get(from)===a){
      this.probes.delete(from);
      const now=performance.now(),delta=now-a;
      const old=this.samples.get(from);
      this.samples.set(from,{at:now,rtt:old?old.rtt*0.5+delta*0.5:delta});
    }
    if(op!=='quality' || this.caps.get(from)?.role!=='auto' || !Array.isArray(a) || a.length>24 ||
       !validNumber(b) || !validNumber(c) || c>100e6)return;
    const links:AutoHealth['links']=new Map();
    for(const row of a){
      if(!Array.isArray(row) || !validId(row[0]) || !validNumber(row[1]) || !validNumber(row[2]))return;
      links.set(row[0],{rtt:row[1],queue:row[2]});
    }
    const previous=this.metrics.get(from);
    this.metrics.set(from,{at:performance.now(),links,lag:b,budget:c});
    // React to an actual capacity cut without waiting for another sample.
    if(this.stream!==undefined && previous && this.roots.has(from) && c<previous.budget)this.replan();
  }
  get warmingActive(){return !!this.warm}
  get currentStream(){return this.stream}
  private lowUplink=false;
  start(stream:number,bitrate:number,lowUplink=false) {
    if(this.stream===stream)return;
    if(this.stream!==undefined)this.stop(this.stream);
    this.stream=stream;
    this.seq=0;
    this.lowUplink=lowUplink;
    this.bitrate=bitrate;
    this.lastPlan=this.lastPulse=0;
    this.replan();
  }
  // Snapshot only on the diagnostic timer, never while forwarding fragments.
  topology(identity:(sid:string)=>string|undefined){
    const r=this.incoming;
    const ids=(sids:Iterable<string>)=>Array.from(sids,identity).filter((id):id is string=>!!id);
    const parents:[string,string][]=[];
    if(this.stream!==undefined)for(const [child,parent] of this.parent){
      const to=identity(child),via=identity(parent);
      if(to&&via)parents.push([to,via]);
    }
    return {from:r && identity(r.source),via:r?.upstream ? identity(r.upstream):undefined,
      children:ids(r?.children||[]),parents,relayed:ids(r?.server?[r.source]:new Set([...this.videoRelay,...this.planned]))};
  }
  usesServer(sid:string) { return this.videoRelay.has(sid)||this.planned.has(sid); }
  acceptsServer(sid:string,stream:number) {
    return this.incoming?.source===sid && this.incoming.stream===stream && this.incoming.server;
  }
  relayVideo(sid:string) {
    if(!this.caps.get(sid)?.modern || this.stream===undefined)return false;
    // Two ordinary viewers can also switch just the screen to the SFU.
    // This does not volunteer either viewer or override a fixed test tree.
    if(!this.automatic){
      if(this.role!=='viewer' || [...this.caps.values()].some(c=>c.role==='branch'))return false;
      this.automatic=true;
    }
    if(!this.videoRelay.has(sid)){
      this.videoRelay.add(sid);
      this.backoff(sid);
      this.lastPlan=0;
      this.replan();
      this.changed();
    }
    return true;
  }
  received(source:string,stream:number,direct=false) {
    if(this.incoming?.source!==source || this.incoming.stream!==stream)return;
    const now=performance.now(),gap=now-this.progress.last;
    if(this.incoming.upstream){
      this.proofDebt=Math.max(-1,this.proofDebt-1);
      if(gap>0 && gap<65){
        this.spacing=.85*this.spacing+.15*gap;
        this.steady=Math.min(30,this.steady+1);
      }else if(gap>140)this.steady=0;
    }
    this.liveProofs=0;
    if(direct && this.receipt && this.receipt.rev===this.incoming.rev){
      const peer=this.peers.get(source);
      if(peer && note(peer,['warmOK',stream,this.receipt.token,this.receipt.rev]))this.receipt=undefined;
    }
    this.progress.last=now;
    this.progress.received++;
  }
  // Count actual encrypted access units instead of assuming sequential frame IDs.
  // Pulses are emitted only during video delivery. A paused source is not a failure.
  private pulse(r:Route,seq:number) {
    const p=this.progress,now=performance.now();
    if(p.failed)return;
    const pause=now-p.pulseAt>600;
    p.pulseAt=now;
    if(!p.sent || pause || now-p.since>2200){
      p.sent=seq;p.since=p.last=now;p.received=p.bad=0;return;
    }
    if(r.server){
      // Only the source's live pulses can establish a silent server path.
      // A paused desktop or a voluntary audio-only viewer cannot trip this.
      if(now-p.last>=1350 && seq-p.sent>=8)
        p.failed=note(this.peers.get(r.source)!,['serverFault',r.stream,'',r.rev]);
      return;
    }
    const sent=seq-p.sent;
    if(now-p.since>=450 && sent>=8){
      p.bad=sent-p.received>=Math.max(3,sent*0.12)?p.bad+1:0;
      p.sent=seq;p.received=0;p.since=now;
    }
    if(now-p.last<650 && p.bad<2)return;
    p.failed=note(this.peers.get(r.source)!,['fault',r.stream,r.upstream,r.rev]);
  }
  private avoidBranch(branch:string) {
    // One volunteer's uplink is shared by its children. Swapping a healthy
    // viewer onto a suspected bad uplink can cascade a single stall.
    this.blocked.set(branch,performance.now()+20000);
    this.replan();
  }

  constructor(role:Role,status:(text:string)=>void,changed:()=>void,budget=24) {
    this.budget=Math.round(Math.max(0,Math.min(100,budget))*1e6);
    this.role=role;
    this.status=status;
    this.changed=changed;
  }
  private show(text:string) {
    if (this.report===text) return;
    this.status(this.report=text);
  }
  sync(links:TreePeer[],self='',mutedVideo?:ReadonlySet<string>) {
    this.self=self;
    this.peers=new Map(links.map(p=>[p.sid,p]));
    for (const sid of this.caps.keys()) if (!this.peers.has(sid)) this.caps.delete(sid);
    const r=this.incoming;
    if (r && (!this.peers.has(r.source) || (r.upstream && !this.peers.has(r.upstream)))) this.clearInput();
    for(const map of [this.probes,this.samples,this.metrics,this.videoRelay,this.unavailableUntil,this.notWatching,this.cooldown,this.suspended])
      for(const sid of map.keys())if(!this.peers.has(sid))map.delete(sid);
    // A watch message can arrive before ICE has promoted the peer to direct.
    if (mutedVideo) this.notWatching = new Set(mutedVideo);
    for (const p of links) note(p,this.ready());
    this.monitor();
    this.replan();
  }
  preview(rate:number){
    const result=this.replan(false,rate);
    return result??{copies:this.peers.size,viaServer:false};
  }
  private replan(growing=false,preview?:number) {
    if(preview===undefined)this.warm=undefined;
    const caps = new Map<string,Cap>();
    for (const [id, cap] of this.caps) {
      if (this.suspended.has(id) || this.videoRelay.has(id) || cap.relay === false) continue;
      // Keep a healthy volunteer on an existing branch, never elect an idle leaf.
      if (this.notWatching.has(id) && !this.roots.has(id)) continue;
      caps.set(id, this.notWatching.has(id) ? {...cap, watching:false} : cap);
    }
    const policy=(this.stream!==undefined || preview!==undefined) && this.policy;
    const demand=preview??this.bitrate;
    const compressed=preview!==undefined||this.lowUplink;
    const automaticRoom=this.role!=='branch' && ![...this.caps.values()].some(c=>c.role==='branch');
    const auto=(this.automatic && this.stream!==undefined) || this.role==='auto'||[...this.caps.values()].some(c=>c.role==='auto') ||
      (!!policy && automaticRoom);
    if(preview===undefined && this.automatic!==auto){this.lastPlan=0;this.automatic=auto}
    let constraints:RoomPolicy|undefined;
    let reserved=0;
    if(policy && automaticRoom){
      const reachable=new Set<string>();
      let serverActive=policy.serverActive,serverViewers=policy.serverViewers??Number(serverActive);
      for(const sid of this.peers.keys()){
        if(this.videoRelay.has(sid) && !this.notWatching.has(sid)){
          serverActive=true;
          if(!policy.local.has(sid))serverViewers++;
        }
        else if(!caps.has(sid) && !this.notWatching.has(sid) && !policy.local.has(sid))reserved++;
        if(policy.reachable.has(sid) && caps.get(sid)?.videoServer &&
           (this.unavailableUntil.get(sid)??0)<=performance.now())reachable.add(sid);
      }
      constraints={...policy,lowUplink:compressed,serverActive,serverViewers,reachable,existing:this.planned,
        upload:Math.max(0,policy.upload-reserved*demand*1.3)};
    }
    const planRate=compressed && constraints && !constraints.unknownCapacity
      ? Math.min(demand,Math.max(1.2e6,Math.ceil(constraints.upload/1.15))) : demand;
    const {parents:next,server,copies}=auto
      ? planDistribution(caps,this.metrics,this.parent,this.self,planRate,performance.now(),this.blocked,constraints)
      : {parents:fixedTree(caps),server:new Set<string>(),copies:0};
    const total=copies+reserved;
    if(preview!==undefined)return {copies:total,viaServer:!!server.size || !!constraints?.serverActive};
    this.sharedRate=policy && constraints && (constraints.sharedExit || this.lowUplink) && !constraints.unknownCapacity && total>0
      ? Math.floor(policy.upload/((this.lowUplink?1.15:1.3)*total)/50000)*50000 : undefined;
    if (next.size===this.parent.size && [...next].every(([id,b])=>this.parent.get(id)===b) &&
        server.size===this.planned.size && [...server].every(id=>this.planned.has(id)))return;
    // Keep the old tree/SFU running until a complete authenticated direct
    // picture arrives. Only try this for a healthy, already running stream.
    if(growing && this.seq && constraints && this.stream!==undefined && this.automatic){
      const pending=new Set<string>();
      for(const sid of [...this.parent.keys(),...this.planned]){
        if(!next.has(sid) && !server.has(sid) && caps.get(sid)?.warm && !this.notWatching.has(sid) &&
           (this.peers.get(sid)?.queued?.()??0)<32768)pending.add(sid);
      }
      const oldCopies=[...caps].filter(([id,c])=>!constraints!.local.has(id) && !this.parent.has(id) &&
        !this.planned.has(id) && (c.watching!==false||this.roots.has(id))).length +
        Number(this.planned.size>0||constraints.serverActive);
      if(pending.size && (oldCopies+pending.size)*this.bitrate<=constraints.upload){
        const token=++this.warmToken;
        for(const sid of pending)if(!note(this.peers.get(sid)!,['warm',this.stream,token,this.revision]))pending.delete(sid);
        if(pending.size){
          this.warm={pending,until:performance.now()+110,left:5,bytes:384*1024,token};
          return;
        }
      }
    }
    if(this.rescue && this.stream!==undefined && this.automatic &&
       (!constraints || constraints.upload>=this.bitrate*2.6)){
      for(const [sid,old] of this.parent){
        const link=this.peers.get(sid);
        if(link && caps.get(sid)?.warm && !this.notWatching.has(sid) && !server.has(sid) &&
           next.get(sid)!==old && (this.blocked.has(old)||!this.peers.has(old)) &&
           (link.queued?.()??0)<16384)this.rescue(this.stream,link);
      }
    }
    this.planned=server;
    this.parent=next;
    this.roots=new Set(next.values());
    this.revision++;
    this.lastPlan=0;
    if (this.stream!==undefined) {
      this.changed();
      // Empty audiences stop publishing immediately, so no next prepare() may
      // be available to tell the last volunteer that its children have gone.
      if (!next.size) {
        for (const [sid,cap] of this.caps) {
          const peer=this.peers.get(sid);
          if (peer) note(peer,['route',this.stream,[],this.automatic && cap.modern ? 'root':'',this.revision,this.usesServer(sid)]);
        }
      }
    }
  }
  control(from:string,text:string,authorized:boolean) {
    if (!text.startsWith(prefix) || text.length>4096 || !this.peers.has(from)) return;
    let m;
    try {m=JSON.parse(text.slice(prefix.length))} catch {return}
    if (!Array.isArray(m)) return;
    const [op,a,b,c,rev,server,extension]=m;
    if(op==='ping'||op==='pong'||op==='quality')return this.health(from,op,a,b,c);
    if (op==='ready' && (a==='branch'||a==='viewer'||(a==='auto'&&c===2)) && Array.isArray(b) && b.length<=24 && b.every(validId)) {
      const first=!this.caps.has(from);
      this.caps.set(from,{role:a,neighbors:b,modern:c===2,relay:rev!==false,videoServer:server===true,warm:extension===true,wide:m[7]===true});
      // A peer's hello can arrive just before local connection activation.
      if (first) note(this.peers.get(from)!,this.ready());
      this.monitor();
      this.replan();
      return;
    }
    if(this.automatic && this.stream!==undefined && this.stream===a && validNumber(c)){
      if(op==='warmOK' && this.warm && this.revision===c && this.warm.token===b){
        this.warm.pending.delete(from);
        return;
      }
      if(op==='serverFault' && this.planned.has(from) && c===this.revision){
        this.unavailableUntil.set(from,performance.now()+20000);
        this.replan();
        return;
      }
      if(op==='fault' && this.caps.get(from)?.modern){
        if(b && this.parent.get(from)===b && c===this.revision)this.avoidBranch(b);
        else if(b==='' && !this.parent.has(from) && c===this.revision)this.relayVideo(from);
        return;
      }
      if(op==='blocked' && this.parent.get(b)===from && c===this.revision){
        this.avoidBranch(from);
        return;
      }
    }
    if (op==='drop' && this.stream!==undefined && this.stream===a) {
      // Do not downgrade voice or break the peer connection on video congestion.
      this.suspended.add(from);
      this.backoff(from);
      this.replan();
      return;
    }
    if (!authorized || !validNumber(a)) return;
    if(op==='warm' && this.watching && this.incoming?.source===from && this.incoming.stream===a &&
       this.incoming.rev===c && validNumber(b) && (this.incoming.upstream||this.incoming.server)){
      this.receipt={token:b,rev:c};
      return;
    }
    if (op==='route' && Array.isArray(b) && b.length<=(this.role==='auto' && c==='root' && validNumber(rev)?5:2) && b.every(validId)) {
      const dynamic=(c==='leaf'||c==='root') && validNumber(rev);
      const leaf=dynamic ? c==='leaf' : this.role==='viewer';
      if(!dynamic && this.role==='auto')return;
      if(!leaf && b.length && this.role!==(dynamic?'auto':'branch'))return;
      const upstream=leaf ? b[0] || '' : '';
      if (b.includes(from) || new Set(b).size!==b.length ||
          (leaf && b.length>1) || b.some(id=>!this.peers.has(id))) return;
      const prev=this.incoming;
      if(dynamic && prev?.source===from && prev.stream===a && prev.rev>Number(rev))return;
      if (!this.volunteer && !leaf && b.length &&
          (prev?.source!==from || prev.stream!==a || b.some(id=>!prev.children.includes(id)))) {
        note(this.peers.get(from)!,['drop',a]);
        return;
      }
      if (!prev || prev.source!==from || prev.stream!==a || prev.upstream!==upstream) this.clearInput();
      if (!b.length) this.failure=false;
      const viaServer=dynamic && server===true;
      if(!prev || prev.source!==from || prev.stream!==a || prev.upstream!==upstream || prev.server!==viaServer){
        this.progress=progress(performance.now());
        this.proofDebt=this.steady=this.liveProofs=this.lastProof=0;
        this.spacing=17;
        this.receipt=undefined;
        this.rateWindow=this.rateBytes=0;
      }
      if(prev?.rev!==rev)this.progress.failed=false;
      const first=prev?.stream===a && prev.source===from && prev.rev===rev ? prev.first :
        dynamic && validNumber(extension) ? extension : undefined;
      this.incoming={first,source:from,stream:a,upstream,children:leaf?[]:b,rev:dynamic?rev:0,server:viaServer,dynamic};
      this.checkRetirement();
      this.describeInput();
    }
    if(this.watching && op==='pulse' && this.incoming?.source===from && this.incoming.stream===a &&
       this.incoming.dynamic && this.incoming.rev===c && validNumber(b))this.pulse(this.incoming,b);
    if (op==='hash' && this.incoming?.source===from && this.incoming.stream===a && this.incoming.upstream &&
        validNumber(b) && typeof c==='string' && c.length===44) {
      // The source already sends per-picture integrity proofs directly.
      // Continuous proofs with no completed frames imply a stalled branch.
      // Avoid false alarms on pauses, startup, low cadence and jitter.
      if(this.incoming.dynamic && this.watching && !this.progress.failed){
        const now=performance.now();
        if(now-this.lastProof>60)this.proofDebt=this.liveProofs=0;
        // Count actual proofs, not frame-ID deltas. Slow trickle can keep
        // the silence timer alive while the playout buffer runs dry.
        this.proofDebt=this.steady>=12 ? this.proofDebt*.96+1 : 0;
        this.lastProof=now;
        this.liveProofs++;
        // A source-side rate cut temporarily puts the reliable control
        // channel ahead of every forwarded frame. Keep a bounded watchdog.
        const draining=rev===true;
        if(this.steady>=12 && ((this.liveProofs>=4 &&
           now-this.progress.last>=Math.max(draining?160:58,this.spacing*3.5)) ||
           (this.spacing<30 && this.proofDebt>=(draining?10:4.6)))){
          this.progress.failed=note(this.peers.get(from)!,['fault',a,this.incoming.upstream,this.incoming.rev]);
        }
      }
      const waiter=this.pending.get(b);
      if (waiter) waiter(c);
      else {
        if (this.proofs.size>=32) this.proofs.delete(this.proofs.keys().next().value!);
        this.proofs.set(b,c);
      }
    }
  }
  private clearInput() {
    this.incoming=undefined;
    this.receipt=undefined;
    this.checkRetirement();
    this.failure=false;
    this.proofs.clear();
    for (const resolve of this.pending.values()) resolve('');
    this.pending.clear();
    this.show('');
  }
  stopInput(source:string) {
    if (this.incoming?.source===source) this.clearInput();
  }
  stop(stream:number) {
    if (this.stream===stream) {
      this.stream=undefined;
      this.warm=undefined;
      this.suspended.clear();
      this.cooldown.clear();
      this.videoRelay.clear();
      this.planned.clear();
      this.unavailableUntil.clear();
      this.growth=0;
      this.blocked.clear();
      this.replan();
      this.show('');
    }
  }
  // The source authenticates the ciphertext directly to each leaf over the
  // existing DTLS control path. The room key alone cannot identify a sender.
  async prepare(stream:number,id:number,ciphertext:Uint8Array<ArrayBuffer>,draining=false) {
    if (this.stream!==stream)this.start(stream,8e6);
    if(this.warm){
      const w=this.warm;
      w.bytes-=ciphertext.byteLength*w.pending.size;
      if(!w.pending.size || performance.now()>=w.until || w.left--<=0 || w.bytes<0)this.finishWarm();
    }
    this.seq++;
    const plan=this.parent;
    const hash=plan.size ? await digest(ciphertext) : '';
    if (this.stream!==stream || plan!==this.parent) return;
    const now=performance.now();
    if (!this.lastPlan || now-this.lastPlan>1000) {
      this.lastPlan=now;
      for (const [sid,cap] of this.caps) {
        const targets=plan.has(sid)?[plan.get(sid)!]:[...plan].filter(([,p])=>p===sid).map(([v])=>v);
        const mode=this.automatic && cap.modern ? (plan.has(sid)?'leaf':'root') : '';
        const route=['route',stream,targets,mode,this.revision,this.usesServer(sid)];
        if(mode==='root' && targets.length && cap.warm)route.push(id);
        if (!note(this.peers.get(sid)!,route)) {
          this.caps.delete(sid);
          this.replan();
          return;
        }
      }
      this.show(plan.size?'投屏分发 · '+plan.size+' 人经好友转发':'');
    }
    if(this.automatic && (!this.lastPulse || now-this.lastPulse>=225)){
      this.lastPulse=now;
      for(const [sid,cap] of this.caps)if(cap.modern && !this.notWatching.has(sid) && !this.videoRelay.has(sid))
        note(this.peers.get(sid)!,['pulse',stream,this.seq,this.revision]);
    }
    for (const leaf of plan.keys()) {
      if (!note(this.peers.get(leaf)!,draining?['hash',stream,id,hash,true]:['hash',stream,id,hash])) {
        this.caps.delete(leaf);
        this.replan();
      }
    }
    return plan;
  }
  // Only original, authorized source packets reach this method. Relayed
  // packets are never forwarded again, even while routes are changing.
  forward(source:string,packet:Uint8Array<ArrayBuffer>) {
    const r=this.incoming;
    if (!r || r.source!==source || !r.children.length || this.failure ||
        packet.length<=28 || new DataView(packet.buffer,packet.byteOffset).getUint32(24)!==r.stream) return;
    // A promoted viewer may still receive source repair packets for its
    // previous role. Never fan them out as new, unannounced branch frames.
    if(r.first!==undefined && new DataView(packet.buffer,packet.byteOffset).getUint32(4)<r.first)return;
    if(r.dynamic) {
      const now=performance.now();
      if(!this.rateWindow || now-this.rateWindow>=1000){this.rateWindow=now;this.rateBytes=0}
      this.rateBytes+=packet.byteLength*r.children.length;
      if(this.rateBytes*8>this.budget) {
        this.failure=note(this.peers.get(source)!,['drop',r.stream]);
        return;
      }
    }
    for (const sid of r.children) {
      // Wait for the peer's direct consent announcement, which may trail
      // the source's first route message during parallel joins.
      if (!this.caps.has(sid) && this.peers.has(sid)) continue;
      const cap=this.caps.get(sid);
      const accepted=r.dynamic ? cap?.modern && cap.role!=='branch' : cap?.role==='viewer';
      if (!accepted || !this.peers.get(sid)?.forward(packet)) {
        if(r.dynamic){
          if(note(this.peers.get(source)!,['blocked',r.stream,sid,r.rev]))r.children=r.children.filter(id=>id!==sid);
          this.describeInput();
          continue;
        }
        this.failure=true;
        note(this.peers.get(source)!,['drop',r.stream]);
        break;
      }
    }
  }
  origin(from:string,packet:Uint8Array) {
    const r=this.incoming;
    if (r?.upstream===from && this.caps.get(from)?.role===(r.dynamic?'auto':'branch') && packet.length>28 &&
        new DataView(packet.buffer,packet.byteOffset).getUint32(24)===r.stream) return r.source;
  }
  async verify(source:string,stream:number,id:number,data:Uint8Array<ArrayBuffer>) {
    const r=this.incoming;
    if (!r?.upstream || r.source!==source || r.stream!==stream) return false;
    const expected=this.proofs.get(id) ?? new Promise<string>(resolve=>{
      const timer=setTimeout(()=>{this.pending.delete(id);resolve('')},150);
      this.pending.set(id,hash=>{clearTimeout(timer);this.pending.delete(id);resolve(hash)});
    });
    this.proofs.delete(id);
    const [hash,check]=await Promise.all([expected,digest(data)]);
    return hash===check && this.incoming?.source===source && this.incoming.stream===stream &&
      this.incoming.upstream===r.upstream;
  }
}
