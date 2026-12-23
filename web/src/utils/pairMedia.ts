import { Room, RoomEvent, Track, type RemoteTrackPublication, type Participant, type RemoteParticipant, type TrackPublishOptions } from 'livekit-client';
import type { Endpoint, RoomSignal } from './mediaRecovery';
import { decryptJsonPayload, encryptJsonPayload } from './e2eeCrypto';

import {chooseSmart,codecs,encodeTimes,validTimings,validWatch,type EncodeReport,type WatchSample,type AudiencePerf} from './smartCodec';
import { ScreenHistory, nackTopic, patchTopic } from './screenRepair';
import type { ScreenRate } from './screenRate';
import { ScreenPlayout, RelayQueue, SendPressure, syncTopic } from './screenPlayout';
import { VideoTree, type TreeRole } from './videoTree';

type LinkPath = 'checking' | 'direct' | 'relay';
export type MemberPaths = Record<string,LinkPath>;
export type MediaPath = 'waiting' | 'mixed' | LinkPath;
const topic = 'syncstage.mesh.v2';
const sources = [Track.Source.Microphone, Track.Source.ScreenShare, Track.Source.ScreenShareAudio];
const routers = new WeakMap<Room, PairMedia>();
export const pairMedia = (room: Room) => routers.get(room);

type Signal = { from:string; to:string; type:'watchStats'|'capabilities'|'hello'|'offer'|'answer'|'relay'|'probe'|'wake'|'restart'|'resumed'; sdp?:string; recover?:boolean; repair?:boolean; avc?:number; efficient?:number; timing?:number[]; round?:number };
type Output = {
  gatherMs?:()=>number;
  avcTier?:number;
  efficient?:number;
  timing?:number[];
  syncPlayout?:boolean;
  delayScreen?:(id:string,ms:number)=>void;
  treeRole?:TreeRole;
  treeBudget?:number;
  treeStatus?:(value:string)=>void;
  path:(value:MediaPath,members:MemberPaths)=>void;
  receive:(id:string,source:Track.Source,track:MediaStreamTrack|null)=>void;
  speakers:(ids:string[])=>void;
  localSpeaking:()=>boolean;
  allowScreen:(id:string)=>boolean;
  error:(text:string)=>void;
};
type Input = {track:MediaStreamTrack; options:TrackPublishOptions; relayed:boolean};

// LiveKit stays connected for authenticated discovery, signaling and hot standby.
// Share the original capture across all direct senders and the optional relay.
export async function publishMedia(room:Room,track:MediaStreamTrack,options:TrackPublishOptions) {
  const pair = routers.get(room);
  if (pair) return pair.publish(track,options);
  const publication = await room.localParticipant.publishTrack(track,options);
  return () => publication.track?.sender;
}
export async function unpublishMedia(room:Room,track:MediaStreamTrack,stop:boolean) {
  const pair = routers.get(room);
  if (pair) return pair.unpublish(track,stop);
  await room.localParticipant.unpublishTrack(track,stop);
}

// A room has one shared capture per source, one optional SFU publication per
// capture and one independent WebRTC connection per reachable remote member.
export class PairMedia {
  private readonly links = new Map<string,PeerLink>();
  setAvcTier(tier:number){this.out.avcTier=tier}
  setEfficientMask(mask:number){
    this.out.efficient=mask;
    for(const link of this.links.values())link.announceCapabilities();
  }
  compressionCodec(height:number,expected:readonly string[],hardware:{av1:boolean;h265:boolean;h264:boolean}){
    if(!this.enabled || !this.tree || !this.playout || this.disposed ||
      !this.links.size || expected.some(id=>!this.links.has(id)))return;
    let mask=15;
    for(const link of this.links.values()){
      if(link.path==='checking')return;
      mask&=link.efficient;
    }
    const tier=height>1080?4:1;
    if(hardware.av1 && (mask&tier))return 'av1';
    if(hardware.h265 && (mask&(tier*2)))return 'h265';
    if(hardware.h264 && this.canSendAvc(height,expected))return 'h264';
  }
  setDecodeTimings(timing:number[]){
    if(!validTimings(timing)||this.disposed||this.out.timing===timing)return;
    this.out.timing=timing;
    for(const link of this.links.values())link.announceCapabilities();
  }
  private conditions?:{at:number;local:boolean;budget?:number;rtt?:number;loss?:number};
  smartPlan(expected:readonly string[],report:EncodeReport,opts:{height:number;fps:number;motion:boolean;preferQuality:boolean;limit:number},current?:import('./smartCodec').NativeCodec){
    if(!this.enabled || !this.tree || !this.playout || this.disposed || !this.links.size ||
      expected.some(id=>!this.links.has(id)))return;
    const viewers={} as Record<typeof codecs[number],AudiencePerf>;
    const tier=opts.height>1080;
    for(const [index,codec] of codecs.entries()){
      let decodeMs=0,overloaded=false;
      const available=[...this.links.values()].every(link=>{
        const supported=codec==='h264'?link.avcTier>=(tier?51:42):!!(link.efficient & ((tier?4:1)*(codec==='av1'?1:2)));
        const ms=link.timing?.[index+(tier?3:0)];
        if(!supported || link.path==='checking'||!ms || ms<0)return false;
        const real=link.recentDecode.get(codec);
        decodeMs=Math.max(decodeMs,ms);
        if(real && real.codec===codec && real.height===opts.height && performance.now()-real.at<60000){
          // Pipeline latency is not the per-frame processing cost. Penalize
          // only sustained decoder pressure, never a low-refresh display.
          if(real.strikes>=2)overloaded=true;
        }
        return true;
      });
      viewers[codec]={available,decodeMs,overloaded};
    }
    const net=this.conditions && performance.now()-this.conditions.at<6500 ? this.conditions:undefined;
    if(current && !net)return;
    return chooseSmart({...opts,viewers,encoders:encodeTimes(report),local:net?.local??false,
      budget:net?.budget,rtt:net?.rtt,loss:net?.loss,estimate:rate=>this.tree!.preview(rate)},current);
  }
  sendWatch(id:string,stream:number,sample:WatchSample){
    if(this.disposed||!this.playout||!this.out.allowScreen(id))return;
    this.links.get(id)?.sendWatch(stream,sample);
  }
  watchSummary(){
    const stream=this.tree?.currentStream;
    if(stream===undefined)return;
    const now=performance.now();
    const result:Record<string,WatchSample>={};
    for(const [id,link] of this.links){
      const s=link.watch;
      if(s && stream===s.stream && now-s.at<3500 && !this.mutedVideo.has(link.sid))result[id]=s.value;
    }
    return result;
  }
  // Treat missing capability or a missing media session as legacy. A room
  // identity can be reused on reconnect, so read only the current link.
  canSendAvc(height:number,expected:Iterable<string>=[]){
    if(!this.tree || !this.enabled || this.disposed)return false;
    for(const id of expected)if(!this.links.has(id))return false;
    for(const link of this.links.values()){
      if(link.path==='checking' || link.avcTier<(height>1080?51:42))return false;
    }
    return true;
  }
  private readonly inputs = new Map<number,Input>();
  private relayIds:string[] = [];
  private videoRelayIds: string[] = [];
  private readonly mutedVideo = new Set<string>();
  private readonly mutedAudio = new Set<string>();
  private localMask = 7;

  private healthTimer?:number;
  private channel?:RoomSignal;
  useSignal(channel:RoomSignal){
    this.channel=channel;
    this.refresh();
  }
  inbound=(peer:Endpoint,data:Uint8Array)=>this.links.get(peer.identity)?.signal(data,peer);
  onDirect?:(viewers:Map<string,boolean>)=>void;
  hasDirect(id?:string){
    if(id)return this.links.get(id)?.path==='direct';
    for(const link of this.links.values())if(link.path==='direct')return true;
    return false;
  }
  directIds(){return [...this.links].filter(([,l])=>l.path==='direct').map(([id])=>id)}
  requestAvc(id:string,stream:number,codec:'av1'|'h265'){
    const link=this.links.get(id);
    return !!(link?.path==='direct'&&link.note('avcFallback:'+stream+':'+codec));
  }
  requestDirectKey(id:string){
    const link=this.links.get(id);
    return !!(link?.path==='direct' && link.independent && link.note('keyframe'));
  }
  private audience(){
    if(!this.onDirect)return;
    const viewers=new Map<string,boolean>();
    for(const [id,link] of this.links)if(link.independent && link.path==='direct')
      viewers.set(id,!this.mutedVideo.has(link.sid));
    this.onDirect(viewers);
  }
  setInterest(remote: Endpoint, video: boolean, audio: boolean) {
    const peer=this.links.get(remote.identity)?.member;
    if (!peer || (peer!==remote && this.room.remoteParticipants.get(remote.identity)!==remote)) return;
    if (this.mutedVideo.has(peer.sid) === !video && this.mutedAudio.has(peer.sid) === !audio) return;
    if(!video)this.links.get(remote.identity)!.watch=undefined;
    if (video) this.mutedVideo.delete(peer.sid);
    else this.mutedVideo.add(peer.sid);
    if (audio) this.mutedAudio.delete(peer.sid);
    else this.mutedAudio.add(peer.sid);
    this.tree?.setWatching(peer.sid, video);
    this.audience();
    this.refreshVideoRelays();
    if (this.inputs.has(1) || this.inputs.has(2)) this.queueRoute(true);
    if (video) this.onRouteReady?.();
  }

  recovery(){
    const entries=[...this.links].flatMap(([id,link])=>link.status ? [[id,link.status] as const] : []);
    return Object.fromEntries(entries);
  }
  observeRoutes(sample:Record<string,{rtt?:number;loss?:number;kind?:string}>,serverRtt?:number){
    for(const [id,link] of this.links){
      const healthy=link.observe(sample[id],serverRtt);
      this.tree?.tryDirect(link.sid,performance.now(),healthy);
    }
  }
  // Mesh signalling and LiveKit assign different session IDs. Map only an
  // authenticated current participant, never a stale or user-supplied SID.
  videoSession(peer:Endpoint) {
    if(this.room.remoteParticipants.get(peer.identity)!==peer)return undefined;
    const link=this.links.get(peer.identity);
    return link?.path==='direct'?link.sid:undefined;
  }
  private availableVideoRelays(){
    const ready=new Set<string>();
    if(this.room.state==='connected')for(const [id,link] of this.links){
      if(link.path==='direct' && this.room.remoteParticipants.has(id))ready.add(link.sid);
    }
    return ready;
  }
  updateDistribution(mbps:number|undefined, routes:Record<string,{kind?:string;rtt?:number}>,serverRtt?:number,sharedExit?:boolean,loss?:number,rttMs?:number){
    if(!this.tree)return;
    this.conditions={at:performance.now(),budget:mbps===undefined?undefined:mbps*1e6,loss,rtt:rttMs,
      local:this.links.size>0 && [...this.links.keys()].every(id=>routes[id]?.kind==='lan'||routes[id]?.kind==='local')};
    if(mbps===undefined && !sharedExit){this.tree.setDistribution(undefined,sharedExit);return}
    const local=new Set<string>(),rtt=new Map<string,number>();
    for(const [id,link] of this.links){
      const route=routes[id];
      if(route?.kind==='lan'||route?.kind==='local')local.add(link.sid);
      if(route?.rtt!==undefined)rtt.set(link.sid,route.rtt);
    }
    this.tree.setDistribution({upload:(mbps??0)*1e6,unknownCapacity:mbps===undefined,
      local,rtt,serverRtt,sharedExit,serverViewers:this.videoRelayIds.length,
      reachable:this.availableVideoRelays(),serverActive:!!this.videoRelayIds.length});
  }
  topology(){
    const ids=new Map(Array.from(this.links,([id,peer])=>[peer.sid,id] as const));
    return this.tree?.topology(sid=>ids.get(sid));
  }
  async connectionStats() {
    const results = new Map<string,RTCStatsReport>();
    const collect = async (name:string,read:()=>Promise<RTCStatsReport>|undefined)=>{
      try { const report=await read(); if(report) results.set(name,report); } catch { /* link retired */ }
    };
    const tasks=[...this.links].filter(([,link])=>link.path==='direct')
      .map(([id,link])=>collect('direct:'+id,()=>link.stats()));
    const pcs=this.room.engine?.pcManager;
    if(pcs) tasks.push(collect('publish',()=>pcs.publisher?.getStats()),collect('subscribe',()=>pcs.subscriber?.getStats()));
    await Promise.all(tasks);
    return results;
  }
  setLocalPolicy(video: boolean, audio: boolean, volunteer: boolean) {
    this.tree?.setLocalPolicy(video, volunteer);
    const mask = 1 | (video ? 2 : 0) | (audio ? 4 : 0);
    if (this.localMask === mask) return;
    this.localMask = mask;
    for (const link of this.links.values()) link.setLocalMask(mask);
  }

  private needsPacket(sid: string) {
    return !this.mutedVideo.has(sid) || this.tree?.feedsChildren(sid);
  }
  // Refresh once per membership/interest change, never once per fragment.
  readonly history?:ScreenHistory;
  repairAudience:ReadonlySet<string>=new Set();
  private refreshVideoRelays() {
    if(this.history){
      this.repairAudience=new Set([...this.links.values()]
        .filter(link=>link.repair && !this.mutedVideo.has(link.sid)).map(link=>link.sid));
    }
    this.videoRelayIds = !this.mutedVideo.size ? this.relayIds : this.relayIds.filter(id => {
      const link = this.links.get(id);
      return link && !this.mutedVideo.has(link.sid);
    });
    this.tree?.setServerState(this.availableVideoRelays(),!!this.videoRelayIds.length,this.videoRelayIds.length);
  }
  private sending = Promise.resolve();
  private disposed = false;
  private relaySpeakers:string[] = [];
  private lastSpeakers = '';
  path:MediaPath = 'waiting';
  activeMode?:{codec:string;height:number};
  rate?:ScreenRate;
  readonly playout?:ScreenPlayout;
  observeRate(size:number,leaves?:ReadonlyMap<string,string>){
    this.rate?.observe(performance.now(),size,()=>{
      const paths=new Map<string,number>();
      let relay=!!this.videoRelayIds.length;
      for(const link of this.links.values()){
        if(link.path!=='direct'||leaves?.has(link.sid)||!this.needsPacket(link.sid))continue;
        if(this.tree?.usesServer(link.sid))relay=true;
        else paths.set(link.sid,link.queued());
      }
      if(relay)paths.set('sfu',this.relayQueue?.backlog??0);
      return paths;
    },this.tree?.sharedRate);
  }
  readonly relayQueue?:RelayQueue;
  readonly tree?: VideoTree;
  onFrame?: (packet:Uint8Array, peer:Endpoint, forwarded:boolean)=>void;
  onAvcFallback?:(id:string,stream:number,codec:string)=>void;
  onRouteReady?: ()=>void;

  private readonly room:Room;
  private readonly key:string;
  private readonly host:string;
  private readonly out:Output;
  private readonly enabled:boolean;
  // Only react to an interface change or return online. Effective speed
  // estimates fluctuate even while the underlying network stays the same.
  private readonly network=(window.navigator as (Navigator & {connection?:EventTarget & {type?:string}}) | undefined)?.connection;
  private networkType=this.network?.type;
  private networkChanged=()=>{
    const next=this.network?.type;
    if(!next || next===this.networkType)return;
    this.networkType=next;
    if(next!=='none')this.online();
  };
  private online=()=>{
    this.conditions=undefined;
    for(const link of this.links.values())link.recheck();
  };
  constructor(room:Room,key:string,host:string,out:Output,enabled=true) {
    this.room=room;
    this.key=key;
    this.host=host;
    this.out=out;
    this.enabled=enabled;
    if (enabled && out.treeRole && out.treeRole!=='off') {
      this.tree=new VideoTree(out.treeRole,text=>out.treeStatus?.(text),()=>this.onRouteReady?.(),out.treeBudget);
    }
    if(out.syncPlayout){
      if(enabled)this.history=new ScreenHistory();
      if(this.tree && this.history)this.tree.rescue=(stream,peer)=>{
        if(this.repairAudience.has(peer.sid))this.history?.rescue(stream,peer.sid,p=>peer.forward(p));
      };
      this.relayQueue=new RelayQueue();
      this.playout=new ScreenPlayout({
        send:(id,msg)=>{
          const peer=this.links.get(id);
          if(!peer||this.disposed)return;
          if(peer.path==='direct'&&peer.note('clock:'+msg))return;
          void room.localParticipant.publishData(new TextEncoder().encode(msg),
            {reliable:true,topic:syncTopic,destinationIdentities:[id]}).catch(()=>{});
        },
        receiver:id=>{
          const l=this.links.get(id);
          if(l?.path==='direct')return l.audioReceiver();
          return room.remoteParticipants.get(id)?.getTrackPublication(Track.Source.ScreenShareAudio)?.track?.receiver;
        },
        audio:(id,ms)=>out.delayScreen?.(id,ms)
      });
    }
    if(enabled){
      window.addEventListener?.('online',this.online);
      this.network?.addEventListener('change',this.networkChanged);
    }
    // Check publication presence, never audio volume (silence and PTT are normal).
    // No frame reads, bandwidth probes or extra tracks on the healthy path.
    this.healthTimer=window.setInterval(()=>{
      if(this.disposed || !this.relayIds.length || room.state!=='connected')return;
      for(const [index,input] of this.inputs){
        if(input.track.readyState!=='live')continue;
        const published=room.localParticipant.getTrackPublication?.(sources[index])?.track;
        if(published?.mediaStreamTrack===input.track){input.relayed=true;continue}
        if(published)continue;
        if(input.relayed)input.relayed=false;
        this.queueRoute();
        break;
      }
    },5000);
    routers.set(room,this);
    room.on(RoomEvent.DataReceived,this.signal)
      .on(RoomEvent.ParticipantConnected,this.refresh)
      .on(RoomEvent.ParticipantDisconnected,this.refresh)
      .on(RoomEvent.Connected,this.refresh)
      .on(RoomEvent.Reconnected,this.refresh)
      .on(RoomEvent.TrackPublished,this.publication)
      .on(RoomEvent.ActiveSpeakersChanged,this.speakers)
      .on(RoomEvent.Disconnected,this.offline);
    out.path('waiting',{});
  }

  private enqueue(task:()=>Promise<void>) {
    const next = this.sending.then(async()=>{ if (!this.disposed) await task(); });
    this.sending = next.catch(()=>{});
    return next;
  }
  private queueRoute(screenOnly = false) {
    void this.enqueue(async()=>{
      for (const [index,input] of this.inputs) {
        if (screenOnly && index === 0) continue;
        try { await this.route(index,input); }
        catch { if (!this.disposed) this.out.error(index===0?'语音切换失败，请重新开麦':'投屏切换失败，请重新投屏'); }
      }
    });
  }
  async publish(track:MediaStreamTrack,options:TrackPublishOptions) {
    const i = sources.indexOf(options.source!);
    if (i<0) throw Error('Unsupported media source');
    const input = {track,options,relayed:false};
    await this.enqueue(async()=>{
      this.inputs.set(i,input);
      try { await this.route(i,input); }
      catch(e) {
        this.inputs.delete(i);
        await Promise.all([...this.links.values()].map(link=>link.detach(i,track)));
        throw e;
      }
    });
    return () => {
      for (const link of this.links.values()) {
        const sender=link.sender(i);
        if (sender?.track===track) return sender;
      }
      return this.room.localParticipant.getTrackPublication(sources[i])?.track?.sender;
    };
  }
  unpublish(track:MediaStreamTrack, stop:boolean) {
    return this.enqueue(async()=>{
      for (const [index,input] of this.inputs) {
        if (input.track!==track) continue;
        this.inputs.delete(index);
        await Promise.all([...this.links.values()].map(link=>link.detach(index,track)));
        if (input.relayed) await this.room.localParticipant.unpublishTrack(track,false);
      }
      if (stop) track.stop();
    });
  }
  private async route(index:number,input:Input) {
    const {track,options}=input;
    if (this.disposed || track.readyState==='ended') return;
    await Promise.all([...this.links.values()].map(link=>{
      const disabled = (index === 1 && this.mutedVideo.has(link.sid)) ||
        (index === 2 && this.mutedAudio.has(link.sid));
      return disabled ? link.detach(index,track) : link.attach(index,track,options);
    }));
    if (this.disposed || input.track.readyState==='ended') return;
    const local=this.room.localParticipant;
    if (this.room.state!=='connected') return;
    if (!this.relayIds.length && input.relayed) {
      await local.unpublishTrack(track,false);
      input.relayed=false;
    } else if (this.relayIds.length && !input.relayed) {
      try {
        await local.publishTrack(track,options);
        input.relayed=true;
      } catch (error) {
        // Do not tear down a healthy P2P stream if the backup publisher failed.
        if (![...this.links.values()].some(link=>link.sender(index)?.track===track)) throw error;
        this.out.error('部分成员的中继发布失败，其他直连仍在继续');
      }
    }
  }

  askForRepair(id:string,packet:Uint8Array<ArrayBuffer>){
    const link=this.links.get(id);
    if(!link?.repair || !this.history || this.disposed || !(this.localMask&2) ||
       this.room.state!=='connected'|| !this.out.allowScreen(id))return;
    void this.room.localParticipant.publishData(packet,{
      topic:nackTopic,reliable:true,destinationIdentities:[id],
    }).catch(()=>{});
  }
  isRelay(peer:Endpoint) {
    const link=this.links.get(peer.identity);
    return this.room.remoteParticipants.get(peer.identity)===peer && link?.path==='relay';
  }
  private publication = (pub:RemoteTrackPublication,peer:RemoteParticipant) => {
    const want=this.isRelay(peer);
    if (pub.isDesired!==want) pub.setSubscribed(want);
  };
  private signal = (bytes:Uint8Array,who?:RemoteParticipant,_kind?:unknown,name?:string) => {
    if(!who || bytes.length>15000)return;
    if(name===syncTopic && bytes.length<=220 && this.room.remoteParticipants.get(who.identity)===who)
      return this.playout?.message(who.identity,new TextDecoder().decode(bytes));
    if(name===nackTopic){
      const link=this.links.get(who.identity);
      if(!link || this.room.remoteParticipants.get(who.identity)!==who || !link.repair ||
         this.mutedVideo.has(link.sid) || this.room.state!=='connected' ||
         (this.relayQueue?.backlog??0)>256*1024)return;
      const repair=this.history?.select(link.sid,bytes);
      if(!repair)return;
      // The original unreliable route may already be gone. Address the
      // repair to one viewer over the authenticated, reliable SFU channel.
      for(const packet of repair.packets){
        void this.room.localParticipant.publishData(packet,{
          topic:patchTopic,reliable:true,destinationIdentities:[who.identity],
        }).catch(()=>{});
      }
      if(repair.sustained && link.path==='direct')this.tree?.relayVideo(link.sid);
      return;
    }
    if(name!==topic)return;
    const link=this.links.get(who.identity);
    if (link?.member===who) link.signal(bytes,who);
  };
  private offline=()=>{
    for(const input of this.inputs.values())input.relayed=false;
    this.relaySpeakers=[];
    this.relayQueue?.clear();
    if(!this.channel && !this.inputs.size)return this.clear();
    this.refresh(true);
  };
  refresh = (offline:unknown=false) => {
    if (this.disposed) return;
    const peers=new Map<string,Endpoint>();
    if(offline!==true && this.room.state==='connected'){
      for(const [id,p] of this.room.remoteParticipants)peers.set(id,p);
    } else if(!this.channel && offline!==true)return;
    for(const [id,p] of this.channel?.peers??[])peers.set(id,p);
    for (const [id,link] of this.links) {
      const current=peers.get(id);
      if (current===link.member && current.sid===link.sid) continue;
      this.playout?.forget(id);
      this.mutedVideo.delete(link.sid);
      this.mutedAudio.delete(link.sid);
      this.history?.forget(link.sid);
      this.links.delete(id);
      link.dispose();
    }
    for (const peer of peers.values()) {
      if (this.links.has(peer.identity)) continue;
      const channel=this.channel?.peers.get(peer.identity)===peer ? this.channel : undefined;
      const link=new PeerLink(this.room,this.key,this.host,peer,this.out,{
        mode:()=>this.activeMode,stream:()=>this.mutedVideo.has(peer.sid)?undefined:this.tree?.currentStream,
        changed:this.reconcile,
        prepare:async()=>{
          // Warm the same capture, without mounting a second playback pipeline.
          for(const [index,input] of this.inputs){
            if(index===1&&this.mutedVideo.has(peer.sid) || index===2&&this.mutedAudio.has(peer.sid))continue;
            await link.attach(index,input.track,input.options,true);
          }
        },
        speaking:this.updateSpeakers,
        control:text=>{
          if(text.startsWith('avcFallback:')){
            const m=/^avcFallback:(\d{1,10}):(h265|av1)$/.exec(text);
            if(m&&this.links.get(peer.identity)===link&&link.path==='direct'&&!this.mutedVideo.has(link.sid))
              this.onAvcFallback?.(peer.identity,Number(m[1]),m[2]);
            return;
          }
          if(text.startsWith('screenStat:')){
            if(this.links.get(peer.identity)===link)link.readWatch(text.slice(11));
            return;
          }
          if(channel && text==='keyframe')return this.onRouteReady?.();
          if(channel && /^watch:[0-7]$/.test(text)){
            const mask=Number(text.slice(6));
            return this.setInterest(peer,!!(mask&2),!!(mask&4));
          }
          if(text.startsWith('clock:'))this.playout?.message(peer.identity,text.slice(6));
          else this.tree?.control(peer.sid,text,this.out.allowScreen(peer.identity));
        },
        video:(packet,member)=>{
          if (this.out.allowScreen(member.identity)) {
            this.tree?.forward(member.sid,packet);
            if (this.localMask & 2) this.onFrame?.(packet,member,false);
          } else {
            if (!(this.localMask & 2)) return;
            const sid=this.tree?.origin(member.sid,packet);
            if (!sid) return;
            for (const source of this.links.values()) {
              if (source.sid===sid && source.path==='direct' && this.out.allowScreen(source.member.identity))
                this.onFrame?.(packet,source.member,true);
            }
          }
        }
      },channel);
      link.setLocalMask(this.localMask);
      this.links.set(peer.identity,link);
      link.start(this.enabled);
    }
    this.reconcile();
  };
  private reconcile = () => {
    if (this.disposed) return;
    const paths:MemberPaths={};
    const relay:string[]=[];
    let direct=0,checking=0;
    for (const [id,link] of this.links) {
      paths[id]=link.path;
      if (link.path==='relay' && (this.room.state!=='connected'||!this.room.remoteParticipants.has(id))){
        paths[id]='checking'; checking++;
      } else if (link.path==='relay') relay.push(id);
      else if (link.path==='direct') direct++;
      else checking++;
    }
    this.path=direct && relay.length ? 'mixed' : checking ? 'checking' :
      direct ? 'direct' : relay.length ? 'relay' : 'waiting';
    this.relayIds=relay;
    this.audience();
    this.refreshVideoRelays();
    this.tree?.sync([...this.links.values()].filter(link=>link.path==='direct'),this.channel?.self?.sid??this.room.localParticipant.sid,this.mutedVideo);
    this.out.path(this.path,paths);
    // Both ends enforce the route. No duplicate RTP subscription for a
    // direct peer even when someone else subscribes to this publication.
    if (this.room.state==='connected') {
      this.room.localParticipant.setTrackSubscriptionPermissions(false,
        relay.map(participantIdentity=>({participantIdentity,allowAll:true})));
      for (const link of this.links.values()) {
        const remote=this.room.remoteParticipants.get(link.member.identity);
        if(remote)for (const pub of remote.trackPublications.values()) this.publication(pub,remote);
      }
    }
    this.updateSpeakers();
    this.queueRoute();
    this.onRouteReady?.();
  };
  private speakers = (participants:Participant[])=>{
    this.relaySpeakers=participants.map(p=>p.identity);
    this.updateSpeakers();
  };
  private updateSpeakers = () => {
    const active=this.relaySpeakers.filter(id=>this.links.get(id)?.path==='relay');
    for (const [id,link] of this.links) {
      if (link.path==='direct' && link.talking) active.push(id);
    }
    if (this.out.localSpeaking()) active.push(this.channel?.self?.identity??this.room.localParticipant.identity);
    const signature=active.sort().join(',');
    if (signature!==this.lastSpeakers) {
      this.lastSpeakers=signature;
      this.out.speakers(active);
    }
  };
  // Replicate the encrypted frame locally. LiveKit gets one copy addressed
  // only to the members that need relay, never an empty (broadcast) list.
  sendFrame(packet:Uint8Array<ArrayBuffer>,leaves?:ReadonlyMap<string,string>) {
    let extra:string[]|undefined;
    for (const [id,link] of this.links) {
      if(link.path!=='direct'||!this.needsPacket(link.sid))continue;
      if(this.tree?.warming(link.sid) && link.queued()<96*1024)link.forward(packet);
      if(leaves?.has(link.sid))continue;
      if(this.room.state==='connected' && this.room.remoteParticipants.has(id) && this.tree && (this.tree.usesServer(link.sid) ||
          (link.congested(packet) && (link.queued()>512*1024 || !this.rate?.draining(performance.now())) && this.tree.relayVideo(link.sid)))) {
        (extra??=[]).push(id);
      } else link.sendFrame(packet);
    }
    const relay = this.videoRelayIds;
    return extra ? relay.concat(extra) : relay;
  }
  private clear = () => {
    this.rate=undefined;
    this.history?.clear();
    this.relayQueue?.clear();
    this.playout?.reset();
    for (const link of this.links.values()) link.dispose();
    this.links.clear();
    this.mutedVideo.clear();
    this.mutedAudio.clear();
    this.relayIds=[];
    this.videoRelayIds=[];
    this.relaySpeakers=[];
    if (!this.disposed) this.reconcile();
  };
  dispose() {
    this.disposed=true;
    clearInterval(this.healthTimer);
    this.channel?.dispose();
    this.tree?.sync([]);
    this.clear();
    this.inputs.clear();
    this.room.off(RoomEvent.DataReceived,this.signal)
      .off(RoomEvent.ParticipantConnected,this.refresh)
      .off(RoomEvent.ParticipantDisconnected,this.refresh)
      .off(RoomEvent.Connected,this.refresh)
      .off(RoomEvent.Reconnected,this.refresh)
      .off(RoomEvent.TrackPublished,this.publication)
      .off(RoomEvent.ActiveSpeakersChanged,this.speakers)
      .off(RoomEvent.Disconnected,this.offline);
    window.removeEventListener?.('online',this.online);
    this.network?.removeEventListener('change',this.networkChanged);
    routers.delete(this.room);
  }
}

type Callbacks={
  mode:()=>{codec:string;height:number}|undefined;
  stream:()=>number|undefined;
  changed:()=>void;
  prepare:()=>Promise<void>;
  speaking:()=>void;
  control:(text:string)=>void;
  video:(packet:Uint8Array<ArrayBuffer>,peer:Endpoint)=>void;
};

class PeerLink {
  private room: Room;
  private key: string;
  private stun: string;
  private out: Output;
  private peer?: Endpoint;
  private pc?: RTCPeerConnection;
  stats(){return this.pc?.getStats()}
  private control?: RTCDataChannel;
  private frames?: RTCDataChannel;
  private slots: RTCRtpTransceiver[] = [];
  private receiving = Promise.resolve();
  private deadline?: number;
  private monitor?: number;
  private lastSeen = 0;
  private remoteMask = 0;
  private mounted = 0;
  private disposed = false;
  private offered = false;
  private ticks = 0;
  private lastVideo = 0;
  private lastReceived = 0;
  private lastDecoded = 0;
  private lastDropped = 0;
  private receivedHello = false;
  private enabled=false;
  repair=false;
  avcTier=0;
  efficient=0;
  timing?:number[];
  watch?:{at:number;stream:number;value:WatchSample};
  // A healthy fallback must not erase the failed codec's recent history.
  readonly recentDecode=new Map<string,{at:number;codec:string;height:number;strikes:number;stream:number}>();
  sendWatch(stream:number,sample:WatchSample){
    if(!this.timing)return;
    const text=JSON.stringify([stream,sample]);
    if(this.path==='direct' && this.note('screenStat:'+text))return;
    if(this.path==='relay')void this.send('watchStats',text);
  }
  readWatch(text:string,current=this.callbacks.stream()){
    if(current===undefined||!this.timing||text.length>240)return;
    try{
      const [stream,value]=JSON.parse(text);
      const now=performance.now();
      if(stream!==current||!validWatch(value)|| (this.watch && this.watch.stream===stream && now-this.watch.at<600))return;
      this.watch={stream,value,at:now};
      const mode=this.callbacks.mode();
      if(mode && value.received>10){
        const last=this.recentDecode.get(mode.codec);
        const prev=last && last.stream===stream && now-last.at<3000 ? last.strikes:0;
        const behind=value.decoded<value.received*.85 && value.screen<value.received*.85;
        const pressure=value.queue>=3 || value.decodeMs>1000/value.received || value.decoded===0;
        const strikes=behind && pressure?Math.min(4,prev+1):Math.max(0,prev-1);
        this.recentDecode.set(mode.codec,{at:now,...mode,stream,strikes});
      }
    }catch{/* invalid control frame */}
  }
  announceCapabilities(){void this.send('capabilities')}
  private compatible=false;
  private round=0;
  private retryTimer?:number;
  private failures=0;
  private stableSince=0;
  private degraded=0;
  private lastCheck=-Infinity;
  private lastRestart=-Infinity;
  private localPath=false;
  private refreshTimer?:number;
  private probing=false;
  private verifying=0;
  private ping=0;
  private remoteReady=false;
  private prepared=false;
  private preparing=false;
  private probeAt=-Infinity;
  get status(){
    if(this.path==='relay' && this.enabled && this.compatible)
      return this.probing?'检测直连中':'等待重试';
    if(this.path==='direct' && this.degraded>0)return '链路波动';
    return '';
  }
  // Reuse the panel's two-second transport samples. A single spike should
  // never rebuild a media connection, nor should a similarly slow SFU win.
  observe(sample?:{rtt?:number;loss?:number;kind?:string},serverRtt=0){
    if(this.path!=='direct'||!sample){this.degraded=0;return false}
    this.localPath=sample.kind==='lan'||sample.kind==='local';
    const delay=sample.rtt,loss=sample.loss??0;
    if(this.channel && (this.room.state!=='connected' || !this.room.remoteParticipants.has(this.member.identity))){
      this.degraded=0;
      return false;
    }
    if((delay!==undefined && delay>Math.max(280,serverRtt+130))||loss>12){
      if(++this.degraded>=3)this.fallback();
      return false;
    }
    this.degraded=0;
    return delay!==undefined && delay<165 && loss<3 && this.queued()<65536;
  }
  path:LinkPath='checking';
  talking=false;
  readonly member:Endpoint;
  private readonly channel?:RoomSignal;
  get independent(){return !!this.channel}
  private get me(){return this.channel?.self??this.room.localParticipant}
  private get online(){return this.channel ? this.channel.online : this.room.state==='connected'}
  readonly sid:string;
  private readonly callbacks:Callbacks;
  constructor(room:Room,key:string,host:string,peer:Endpoint,out:Output,callbacks:Callbacks,channel?:RoomSignal) {
    this.channel=channel;
    this.room=room;
    this.key=key;
    this.stun='stun:'+host+':13478';
    this.out=out;
    this.member=this.peer=peer;
    this.sid=peer.sid;
    this.callbacks=callbacks;
  }
  start(enabled:boolean) {
    this.enabled=enabled;
    if (!enabled) return this.fallback();
    this.deadline=window.setTimeout(this.fallback,5500);
    this.monitor=window.setInterval(this.tick,500);
    void this.send('hello');
  }
  sender(index:number) {
    return this.path==='direct' ? this.slots[index]?.sender : undefined;
  }
  async detach(index:number,track:MediaStreamTrack) {
    const sender=this.slots[index]?.sender;
    if (sender?.track!==track) return;
    await sender.replaceTrack(null).catch(this.fallback);
    this.notify();
  }
  async attach(index:number,track:MediaStreamTrack,options:TrackPublishOptions,warm=false) {
    if (this.sender(index)?.track===track) return;
    if (this.path==='direct'||(warm && this.probing && this.pc)) {
      const pc = this.pc;
      try {
        const sender = this.slots[index].sender;
        await sender.replaceTrack(track);
        const params = sender.getParameters();
        if (params.encodings.length) {
          if (index===1) {
            Object.assign(params.encodings[0],options.screenShareEncoding);
            params.degradationPreference = options.degradationPreference;
          } else {
            params.encodings[0].maxBitrate = index===2 ? 160000 : 64000;
          }
          await sender.setParameters(params);
        }
        if (pc===this.pc) this.notify();
      } catch {
        if (pc===this.pc) this.fallback();
      }
    }
  }
  // A new interface can expose a LAN route. For an active Internet peer
  // refresh ICE in place, leaving the existing DTLS and media tracks intact.
  recheck(){
    if(this.disposed||!this.compatible||!this.enabled||this.probing||this.path==='checking'||
       !this.online||performance.now()-this.lastCheck<30000)return;
    if(this.path==='direct' && this.localPath)return;
    this.lastCheck=performance.now();
    if(this.me.identity>this.member.identity)return void this.send('wake');
    if(this.path==='relay'){
      clearTimeout(this.retryTimer);
      this.retryTimer=undefined;
      this.scheduleRetry(4000);
      return;
    }
    const pc=this.pc;
    if(!pc||pc.signalingState!=='stable')return;
    this.refreshTimer=window.setTimeout(()=>this.cancelRefresh(pc),8000);
    void pc.createOffer({iceRestart:true}).then(offer=>{
      if(pc===this.pc && this.refreshTimer!==undefined)return this.describe(pc,offer,'restart');
    }).catch(()=>this.cancelRefresh(pc));
  }
  private cancelRefresh(pc:RTCPeerConnection){
    if(this.pc!==pc)return;
    clearTimeout(this.refreshTimer);
    this.refreshTimer=undefined;
    if(pc.signalingState==='have-local-offer')void pc.setLocalDescription({type:'rollback'}).catch(()=>{});
    if(pc.signalingState==='have-remote-offer')void pc.setRemoteDescription({type:'rollback'}).catch(()=>{});
  }
  private async send(type:Signal['type'], sdp?:string) {
    const peer = this.peer;
    if (!peer) return;
    const round=this.round;
    const me = this.me;
    try {
      // Bind the encrypted DTLS fingerprints to both current signaling sessions.
      const data = await encryptJsonPayload(this.key,{from:me.sid,to:peer.sid,type,sdp,recover:this.enabled,repair:this.enabled && !!this.out.syncPlayout,avc:this.out.avcTier,efficient:this.out.efficient,timing:this.out.timing,round});
      if (peer!==this.peer || round!==this.round || this.disposed || (this.path==='relay'&&!this.probing&&type!=='relay'&&type!=='wake'&&type!=='capabilities'&&type!=='watchStats')) return;
      if(this.channel)return this.channel.send(peer,data);
      const bytes = new TextEncoder().encode(data);
      if (bytes.length>15000) throw Error('SDP too large');
      await this.room.localParticipant.publishData(bytes,{reliable:true,topic,destinationIdentities:[peer.identity]});
    } catch {
      if(type==='watchStats'||type==='capabilities'||type==='wake'||type==='restart'||type==='resumed')return;
      if (type!=='relay' && peer===this.peer && round===this.round) this.fallback();
    }
  }
  signal(bytes:Uint8Array,who:Endpoint) {
    if (this.disposed || who!==this.peer) return;
    this.receiving = this.receiving.then(async()=>{
      const msg = await decryptJsonPayload<Signal>(this.key,new TextDecoder().decode(bytes));
      const me = this.me;
      if (who!==this.peer || !msg || msg.to!==me.sid || msg.from!==who.sid) return;
      const first = me.identity < who.identity;
      const round=msg.round??0;
      if(!Number.isSafeInteger(round)||round<0||!this.enabled)return;
      if(msg.type==='probe'){
        if(first || !msg.recover || !this.compatible || this.path!=='relay' ||
          this.probing || round<=this.round || !msg.sdp || performance.now()-this.probeAt<3500)return;
        this.beginProbe(round);
        await this.answer(msg.sdp);
        return;
      }
      if(round!==this.round)return;
      if(msg.type==='watchStats'){
        if(typeof msg.sdp==='string')this.readWatch(msg.sdp,this.callbacks.stream());
        return;
      }
      if(validTimings(msg.timing))this.timing=msg.timing;
      if(msg.avc===42 || msg.avc===51)this.avcTier=msg.avc;
      if(msg.efficient!==undefined && Number.isInteger(msg.efficient) && msg.efficient>=0 && msg.efficient<=15)this.efficient=msg.efficient;
      if(msg.type==='capabilities')return;
      if(msg.repair===true)this.repair=true;
      if(msg.recover===true)this.compatible=true;
      if(msg.type==='relay'){
        if(msg.recover===false)this.compatible=false;
        if(this.path==='relay'&&!this.probing)return this.scheduleRetry();
        return this.fallback();
      }
      if(msg.type==='wake' && first)return this.recheck();
      if(this.path==='relay' && !this.probing)return this.scheduleRetry();
      if(this.path==='direct'){
        const pc=this.pc;
        if(!pc||!msg.sdp||!this.compatible)return;
        try{
          if(!first && msg.type==='restart' && pc.signalingState==='stable' && performance.now()-this.lastRestart>=25000){
            this.lastRestart=performance.now();
            await pc.setRemoteDescription({type:'offer',sdp:msg.sdp});
            if(pc===this.pc)await this.describe(pc,await pc.createAnswer(),'resumed');
          }else if(first && msg.type==='resumed' && this.refreshTimer!==undefined && pc.signalingState==='have-local-offer'){
            await pc.setRemoteDescription({type:'answer',sdp:msg.sdp});
            this.cancelRefresh(pc);
          }
        }catch{this.cancelRefresh(pc)}
        return;
      }
      if (msg.type==='hello') {
        if (this.receivedHello) return;
        this.receivedHello = true;
        void this.send('hello');
        if (first && !this.offered) {
          this.offered = true;
          const pc = this.createConnection();
          await this.describe(pc,await pc.createOffer());
        }
      } else if (!first && msg.type==='offer' && msg.sdp && !this.pc) {
        await this.answer(msg.sdp);
      } else if (first && msg.type==='answer' && msg.sdp && this.pc?.signalingState==='have-local-offer') {
        await this.pc.setRemoteDescription({type:'answer',sdp:msg.sdp});
      }
    }).catch(()=>{ if (who===this.peer) this.fallback(); });
  };

  private async answer(sdp:string){
    const pc = this.createConnection(false);
    await pc.setRemoteDescription({type:'offer',sdp});
    if (pc!==this.pc || pc.connectionState==='closed') return;
    // Answer using the offer's three m-lines. Pre-adding transceivers on
    // both ends creates unassociated senders and one-way media in Chromium.
    this.slots = pc.getTransceivers();
    if (this.slots.map(t=>t.receiver.track.kind).join()!=='audio,video,audio') return this.fallback();
    for (const slot of this.slots) slot.direction='sendrecv';
    await this.describe(pc,await pc.createAnswer());
  }

  private async describe(pc:RTCPeerConnection,description:RTCSessionDescriptionInit,refresh?:'restart'|'resumed') {
    await pc.setLocalDescription(description);
    // A single authenticated SDP message includes host and server-reflexive ICE candidates.
    if (pc.iceGatheringState!=='complete') await new Promise<void>(resolve=>{
      const finish = () => { clearTimeout(timer); pc.onicegatheringstatechange=null; resolve(); };
      // Preserve the overall fallback deadline. Let ICE test host, IPv6 and
      // reflected candidates together instead of guessing from an IP prefix.
      const timer = window.setTimeout(finish,this.out.gatherMs?.() ?? 1150);
      pc.onicegatheringstatechange=()=>{ if (pc.iceGatheringState==='complete') finish(); };
    });
    if (pc!==this.pc || !pc.localDescription) return;
    // Negotiate stereo for the system audio slot only, leaving microphone mono.
    const lines = pc.localDescription.sdp.split('m=');
    const audio = lines.map((s,i)=>s.startsWith('audio ')?i:-1).filter(i=>i>0);
    const system = audio[1];
    if (system) {
      const opus = lines[system].match(/a=rtpmap:(\d+) opus\//i)?.[1];
      if (opus) lines[system] = lines[system].replace(new RegExp('a=fmtp:'+opus+' [^\\r\\n]+'), '$&;stereo=1;sprop-stereo=1');
    }
    await this.send(refresh ?? (this.probing && description.type==='offer'?'probe':description.type as 'offer'|'answer'),lines.join('m='));
  }

  private createConnection(offerer=true) {
    const pc = new RTCPeerConnection({iceServers:[{urls:this.stun}],bundlePolicy:'max-bundle'});
    this.pc = pc;
    if (offerer) this.slots = ['audio','video','audio'].map(kind=>pc.addTransceiver(kind,{direction:'sendrecv'}));
    const codecs = RTCRtpReceiver.getCapabilities('video')?.codecs || [];
    const preferred = codecs.filter(c=>/video\/(H264|VP8|rtx|red|ulpfec)$/i.test(c.mimeType));
    if (offerer && preferred.length && typeof this.slots[1].setCodecPreferences === "function") {
      preferred.sort((a,b)=>Number(/h264/i.test(b.mimeType))-Number(/h264/i.test(a.mimeType)));
      this.slots[1].setCodecPreferences(preferred);
    }
    const control = pc.createDataChannel('ss-control',{negotiated:true,id:0});
    const frames = pc.createDataChannel('ss-video',{negotiated:true,id:1,ordered:false,maxRetransmits:0});
    this.control = control;
    this.frames = frames;
    frames.binaryType = 'arraybuffer';
    frames.onmessage = e=>{
      const peer = this.peer;
      if (this.pc===pc && this.path==='direct' && peer &&
          e.data instanceof ArrayBuffer && e.data.byteLength<=12288) this.callbacks.video(new Uint8Array(e.data),peer);
    };
    const fail = ()=>{ if (pc===this.pc) this.fallback(); };
    control.onclose = frames.onclose = fail;
    control.onerror = frames.onerror = fail;
    pc.onconnectionstatechange = ()=>{
      if (pc.connectionState==='failed' || pc.connectionState==='closed') fail();
    };
    // A participant may join while a native video is already being sent.
    // The control channel can open first. Don't route frames to a half-open link.
    const ready = () => control.readyState==='open' && frames.readyState==='open';
    const activate = () => {
      if (pc!==this.pc || !ready() || !this.lastSeen) return;
      if(this.probing && (!this.prepared || !this.remoteReady || this.verifying<3))return;
      if (this.path==='checking'||this.probing) {
        // Chromium can deliver SCTP heartbeats while setRemoteDescription(answer)
        // is still committing the RTP directions. Wait for stable signaling or
        // the existing deadline rather than downgrading an already healthy pair.
        if (pc.signalingState!=='stable' || this.slots.some(t=>t.currentDirection==null)) return;
        if (this.slots.length!==3 || this.slots.some(t=>t.currentDirection!=='sendrecv')) return fail();
        clearTimeout(this.deadline);
        this.probing=false;
        this.stableSince=performance.now();
        this.path='direct';
        if(this.channel)this.note('watch:'+this.localMask);
        // Replace any SFU input before an asynchronous unsubscribe arrives.
        this.mount();
        this.callbacks.changed();
      }
      this.mount();
    };
    pc.onsignalingstatechange = activate;
    control.onopen = frames.onopen = ()=>{
      if (pc!==this.pc || !ready()) return;
      this.notify();
      activate();
    };
    control.onmessage = e=>{
      if (pc!==this.pc || typeof e.data!=='string') return;
      if(e.data.startsWith('route:')){
        if(!this.round)return;
        if(e.data==='route:ready'){
          this.remoteReady=true;
          activate();
        }else if(/^route:ping:[0-9.]{1,24}$/.test(e.data)){
          try { control.send('route:pong:'+e.data.slice(11)); } catch {fail()}
        }else if(this.probing && this.ping && e.data==='route:pong:'+this.ping){
          this.verifying=performance.now()-this.ping<175 ? this.verifying+1 : 0;
          this.ping=0;
          if(this.verifying>=3 && !this.preparing && pc.signalingState==='stable' &&
             this.slots.length===3 && this.slots.every(t=>t.currentDirection==='sendrecv')){
            this.preparing=true;
            void this.callbacks.prepare().then(()=>{
              if(this.pc!==pc || !this.probing)return;
              this.prepared=true;
              control.send('route:ready');
              activate();
            }).catch(fail);
          }
        }
        return;
      }
      if (!/^[0-7]$/.test(e.data)) {
        if (this.path==='direct') this.callbacks.control(e.data);
        return;
      }
      this.lastSeen = performance.now();
      this.remoteMask = Number(e.data);
      activate();
    };
    return pc;
  }
  private notify() {
    if (this.control?.readyState!=='open') return;
    const mask = this.slots.reduce((bits,t,i)=>t.sender.track ? bits | (1<<i) : bits,0);
    try { this.control.send(String(mask)); } catch { this.fallback(); }
  }
  private localMask = 7;
  setLocalMask(mask: number) {
    this.localMask = mask;
    if (this.path === 'direct') {
      if(this.channel)this.note('watch:'+mask);
      this.mount();
    }
  }
  private mount() {
    if (!this.peer) return;
    const id = this.peer.identity;
    const mask = this.remoteMask & (this.out.allowScreen(id) ? this.localMask : 1);
    for (let i=0;i<3;i++) {
      if (!((this.mounted ^ mask) & (1<<i))) continue;
      this.out.receive(id,sources[i],mask & (1<<i) ? this.slots[i].receiver.track : null);
      if (i===1) { this.lastReceived=0; this.lastDecoded=0; this.lastDropped=0; this.lastVideo=performance.now(); }
    }
    this.mounted = mask;
  }
  private tick = () => {
    this.ticks++;
    if (this.path==='checking') {
      if (!this.receivedHello) void this.send('hello');
      else if (this.frames?.readyState==='open') this.notify();
    }
    if(this.probing && this.frames?.readyState==='open' && this.control?.readyState==='open'){
      if(this.ping)this.verifying=0;
      this.ping=performance.now();
      try {this.control.send('route:ping:'+this.ping)} catch {return this.fallback()}
      this.notify();
    }
    if (this.path!=='direct' || !this.peer) return;
    if (performance.now()-this.lastSeen>4000 || this.pc?.connectionState==='closed') return this.fallback();
    this.notify();
    if (!this.peer) return;
    this.mount();
    const mic = this.slots[0];
    const talking = (this.mounted & 1) && mic.receiver.getSynchronizationSources?.().some(s=>
      performance.now()-s.timestamp<550 && (s.audioLevel || 0)>0.01);
    this.talking=Boolean(talking);
    this.callbacks.speaking();
    // Audio DTX/mute legitimately pauses RTP packets; rely on control heartbeat and ICE connection state.
    if (this.pc?.connectionState==='failed') return this.fallback();
    // Detect the case where ICE is still up and frames arrive (or drop) without decoding.
    // Static screen content pauses both framesReceived and framesDecoded and must not tear down P2P.
    if ((this.mounted & 2) && !(this.ticks%2)) {
      const video = this.slots[1];
      void video.receiver.getStats().then(stats=>{
        if (this.slots[1]!==video || !(this.mounted & 2)) return;
        let sawFrames = false;
        let received = this.lastReceived;
        let decoded = this.lastDecoded;
        let dropped = this.lastDropped;
        stats.forEach(r=>{
          if (r.type==='inbound-rtp') {
            sawFrames = true;
            if (typeof r.framesReceived==='number') received = r.framesReceived;
            if (typeof r.framesDecoded==='number') decoded = r.framesDecoded;
            if (typeof r.framesDropped==='number') dropped = r.framesDropped;
          }
        });
        if (!sawFrames) return;
        const decodedAdvanced = decoded > this.lastDecoded;
        const receivedAdvanced = received > this.lastReceived;
        const droppedAdvanced = dropped > this.lastDropped;
        this.lastReceived = Math.max(this.lastReceived, received);
        this.lastDecoded = Math.max(this.lastDecoded, decoded);
        this.lastDropped = Math.max(this.lastDropped, dropped);
        const now = performance.now();
        if (decodedAdvanced || (!receivedAdvanced && !droppedAdvanced)) {
          this.lastVideo = now;
        } else if (now - this.lastVideo > 6500) {
          this.fallback();
        }
      }).catch(()=>{});
    }
  };

  note(text:string) {
    if (this.path!=='direct' || this.control?.readyState!=='open' || this.control.bufferedAmount>65536) return false;
    try {this.control.send(text);return true} catch {return false}
  }
  audioReceiver(){return this.mounted&4 ? this.slots[2]?.receiver : undefined}
  private pressure?:SendPressure;
  congested(packet:Uint8Array) {
    if(!this.out.syncPlayout)return this.queued()>512*1024;
    return (this.pressure??=new SendPressure()).update(this.queued(),packet.byteLength,performance.now());
  }
  queued() { return this.frames?.bufferedAmount??0; }
  forward(packet:Uint8Array<ArrayBuffer>) {
    if (this.path!=='direct' || this.frames?.readyState!=='open' || this.congested(packet)) return false;
    try {this.frames.send(packet);return true} catch {return false}
  }
  // Already-encrypted native H.265/AV1 fragments keep their original frame format.
  sendFrame(packet:Uint8Array<ArrayBuffer>) {
    if (this.path!=='direct') return;
    if (this.frames?.readyState==='open' && this.frames.bufferedAmount<2*1024*1024) {
      try { this.frames.send(packet); return; } catch { /* fail over below */ }
    }
    this.fallback();
  }
  // Only one side builds a replacement link. Keep routing to the SFU until
  // both endpoints confirm a warm replacement; never swap a live capture.
  private scheduleRetry(early?:number){
    if(this.disposed || !this.enabled || !this.compatible || this.retryTimer!==undefined ||
       this.path!=='relay' || this.probing || this.me.identity>=this.member.identity)return;
    const delay=early??Math.min(120000,9000*2**Math.min(4,this.failures));
    this.retryTimer=window.setTimeout(()=>{
      this.retryTimer=undefined;
      if(this.disposed || this.path!=='relay'|| !this.enabled || !this.compatible)return;
      if(!this.online)return this.scheduleRetry();
      this.beginProbe(this.round+1);
      try{
        const pc=this.createConnection();
        void pc.createOffer().then(offer=>{
          if(pc===this.pc)return this.describe(pc,offer);
        }).catch(()=>{if(pc===this.pc)this.fallback()});
      }catch{this.fallback()}
    },delay);
  }
  private beginProbe(round:number){
    this.probing=true;
    this.probeAt=performance.now();
    this.round=round;
    this.deadline=window.setTimeout(this.fallback,8500);
    this.monitor=window.setInterval(this.tick,500);
  }
  fallback = () => {
    if (this.disposed || (this.path==='relay'&&!this.probing)) return;
    const alreadyRelayed=this.path==='relay';
    if(this.probing || (this.round>0 && performance.now()-this.stableSince<30000))this.failures++;
    else this.failures=0;
    void this.send('relay');
    this.closePeer();
    this.path='relay';
    if(!alreadyRelayed)this.callbacks.changed();
    this.scheduleRetry();
  };
  private closePeer = () => {
    clearTimeout(this.deadline);
    clearInterval(this.monitor);
    clearTimeout(this.refreshTimer);
    this.refreshTimer=undefined;
    this.localPath=false;
    this.remoteMask = 0;
    if(this.mounted)this.mount();
    this.talking=false;
    const pc = this.pc;
    this.pc = undefined;
    this.probing=this.prepared=this.preparing=this.remoteReady=false;
    this.degraded=this.verifying=this.ping=this.lastSeen=0;
    this.pressure=undefined;
    this.control = undefined;
    this.frames = undefined;
    this.slots = [];
    this.receivedHello = this.offered = false;
    pc?.close();
  };
  dispose() {
    this.disposed=true;
    clearTimeout(this.retryTimer);
    this.closePeer();
    this.peer=undefined;
  }
}
