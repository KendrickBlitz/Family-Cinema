import { Room, RoomEvent, Track, type RemoteTrackPublication, type Participant, type RemoteParticipant, type TrackPublishOptions } from 'livekit-client';
import { decryptJsonPayload, encryptJsonPayload } from './e2eeCrypto';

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

type Signal = { from:string; to:string; type:'hello'|'offer'|'answer'|'relay'; sdp?:string };
type Output = {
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
  private readonly inputs = new Map<number,Input>();
  private relayIds:string[] = [];
  private videoRelayIds: string[] = [];
  private readonly mutedVideo = new Set<string>();
  private readonly mutedAudio = new Set<string>();
  private localMask = 7;

  setInterest(peer: RemoteParticipant, video: boolean, audio: boolean) {
    if (this.links.get(peer.identity)?.member !== peer) return;
    if (this.mutedVideo.has(peer.sid) === !video && this.mutedAudio.has(peer.sid) === !audio) return;
    if (video) this.mutedVideo.delete(peer.sid);
    else this.mutedVideo.add(peer.sid);
    if (audio) this.mutedAudio.delete(peer.sid);
    else this.mutedAudio.add(peer.sid);
    this.tree?.setWatching(peer.sid, video);
    this.refreshVideoRelays();
    if (this.inputs.has(1) || this.inputs.has(2)) this.queueRoute(true);
    if (video) this.onRouteReady?.();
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
  private refreshVideoRelays() {
    this.videoRelayIds = !this.mutedVideo.size ? this.relayIds : this.relayIds.filter(id => {
      const link = this.links.get(id);
      return link && !this.mutedVideo.has(link.sid);
    });
  }
  private sending = Promise.resolve();
  private disposed = false;
  private relaySpeakers:string[] = [];
  private lastSpeakers = '';
  path:MediaPath = 'waiting';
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
    });
  }
  readonly relayQueue?:RelayQueue;
  readonly tree?: VideoTree;
  onFrame?: (packet:Uint8Array, peer:RemoteParticipant, forwarded:boolean)=>void;
  onRouteReady?: ()=>void;

  private readonly room:Room;
  private readonly key:string;
  private readonly host:string;
  private readonly out:Output;
  private readonly enabled:boolean;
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
          return l?.member.getTrackPublication(Track.Source.ScreenShareAudio)?.track?.receiver;
        },
        audio:(id,ms)=>out.delayScreen?.(id,ms)
      });
    }
    routers.set(room,this);
    room.on(RoomEvent.DataReceived,this.signal)
      .on(RoomEvent.ParticipantConnected,this.refresh)
      .on(RoomEvent.ParticipantDisconnected,this.refresh)
      .on(RoomEvent.Connected,this.refresh)
      .on(RoomEvent.Reconnected,this.refresh)
      .on(RoomEvent.TrackPublished,this.publication)
      .on(RoomEvent.ActiveSpeakersChanged,this.speakers)
      .on(RoomEvent.Disconnected,this.clear);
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

  isRelay(peer:RemoteParticipant) {
    const link=this.links.get(peer.identity);
    return link?.member===peer && link.path==='relay';
  }
  private publication = (pub:RemoteTrackPublication,peer:RemoteParticipant) => {
    const want=this.isRelay(peer);
    if (pub.isDesired!==want) pub.setSubscribed(want);
  };
  private signal = (bytes:Uint8Array,who?:RemoteParticipant,_kind?:unknown,name?:string) => {
    if(!who || bytes.length>15000)return;
    if(name===syncTopic && bytes.length<=220 && this.links.get(who.identity)?.member===who)
      return this.playout?.message(who.identity,new TextDecoder().decode(bytes));
    if(name!==topic)return;
    const link=this.links.get(who.identity);
    if (link?.member===who) link.signal(bytes,who);
  };
  private refresh = () => {
    if (this.disposed || this.room.state!=='connected') return;
    const peers=this.room.remoteParticipants;
    for (const [id,link] of this.links) {
      const current=peers.get(id);
      if (current===link.member && current.sid===link.sid) continue;
      this.playout?.forget(id);
      this.mutedVideo.delete(link.sid);
      this.mutedAudio.delete(link.sid);
      this.links.delete(id);
      link.dispose();
    }
    for (const peer of peers.values()) {
      if (this.links.has(peer.identity)) continue;
      const link=new PeerLink(this.room,this.key,this.host,peer,this.out,{
        changed:this.reconcile,
        speaking:this.updateSpeakers,
        control:text=>text.startsWith('clock:')?this.playout?.message(peer.identity,text.slice(6)):this.tree?.control(peer.sid,text,this.out.allowScreen(peer.identity)),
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
      });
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
      if (link.path==='relay') relay.push(id);
      else if (link.path==='direct') direct++;
      else checking++;
    }
    this.path=direct && relay.length ? 'mixed' : checking ? 'checking' :
      direct ? 'direct' : relay.length ? 'relay' : 'waiting';
    this.relayIds=relay;
    this.refreshVideoRelays();
    this.tree?.sync([...this.links.values()].filter(link=>link.path==='direct'),this.room.localParticipant.sid,this.mutedVideo);
    this.out.path(this.path,paths);
    // Both ends enforce the route. No duplicate RTP subscription for a
    // direct peer even when someone else subscribes to this publication.
    if (this.room.state==='connected') {
      this.room.localParticipant.setTrackSubscriptionPermissions(false,
        relay.map(participantIdentity=>({participantIdentity,allowAll:true})));
      for (const link of this.links.values()) {
        for (const pub of link.member.trackPublications.values()) this.publication(pub,link.member);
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
    if (this.out.localSpeaking()) active.push(this.room.localParticipant.identity);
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
      if(link.path!=='direct'||leaves?.has(link.sid)||!this.needsPacket(link.sid))continue;
      if(this.tree && (this.tree.usesServer(link.sid) ||
          (link.congested(packet) && (link.queued()>512*1024 || !this.rate?.draining(performance.now())) && this.tree.relayVideo(link.sid)))) {
        (extra??=[]).push(id);
      } else link.sendFrame(packet);
    }
    const relay = this.videoRelayIds;
    return extra ? relay.concat(extra) : relay;
  }
  private clear = () => {
    this.rate=undefined;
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
      .off(RoomEvent.Disconnected,this.clear);
    routers.delete(this.room);
  }
}

type Callbacks={
  changed:()=>void;
  speaking:()=>void;
  control:(text:string)=>void;
  video:(packet:Uint8Array<ArrayBuffer>,peer:RemoteParticipant)=>void;
};

class PeerLink {
  private room: Room;
  private key: string;
  private stun: string;
  private out: Output;
  private peer?: RemoteParticipant;
  private pc?: RTCPeerConnection;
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
  private lastAudio = 0;
  private lastPackets = 0;
  private lastVideo = 0;
  private lastDecoded = 0;
  private receivedHello = false;
  path:LinkPath='checking';
  talking=false;
  readonly member:RemoteParticipant;
  readonly sid:string;
  private readonly callbacks:Callbacks;
  constructor(room:Room,key:string,host:string,peer:RemoteParticipant,out:Output,callbacks:Callbacks) {
    this.room=room;
    this.key=key;
    this.stun='stun:'+host+':13478';
    this.out=out;
    this.member=this.peer=peer;
    this.sid=peer.sid;
    this.callbacks=callbacks;
  }
  start(enabled:boolean) {
    if (!enabled) return this.fallback();
    this.deadline=window.setTimeout(this.fallback,5500);
    this.monitor=window.setInterval(this.tick,500);
    void this.send('hello');
  }
  sender(index:number) {
    return this.path==='direct' ? this.slots[index]?.sender : undefined;
  }
  async detach(index:number,track:MediaStreamTrack) {
    const sender=this.sender(index);
    if (sender?.track!==track) return;
    await sender.replaceTrack(null).catch(this.fallback);
    this.notify();
  }
  async attach(index:number,track:MediaStreamTrack,options:TrackPublishOptions) {
    if (this.sender(index)?.track===track) return;
    if (this.path==='direct') {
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
  private async send(type:Signal['type'], sdp?:string) {
    const peer = this.peer;
    if (!peer) return;
    const me = this.room.localParticipant;
    try {
      // Bind the encrypted DTLS fingerprints to both current LiveKit sessions.
      const data = await encryptJsonPayload(this.key,{from:me.sid,to:peer.sid,type,sdp});
      if (peer!==this.peer && type!=='relay') return;
      const bytes = new TextEncoder().encode(data);
      if (bytes.length>15000) throw Error('SDP too large');
      await me.publishData(bytes,{reliable:true,topic,destinationIdentities:[peer.identity]});
    } catch {
      if (type!=='relay' && peer===this.peer) this.fallback();
    }
  }
  signal(bytes:Uint8Array,who:RemoteParticipant) {
    if (this.disposed || who!==this.peer) return;
    this.receiving = this.receiving.then(async()=>{
      const msg = await decryptJsonPayload<Signal>(this.key,new TextDecoder().decode(bytes));
      const me = this.room.localParticipant;
      if (who!==this.peer || !msg || msg.to!==me.sid || msg.from!==who.sid) return;
      if (msg.type==='relay') return this.fallback();
      if (this.path!=='checking') return;
      const first = me.identity < who.identity;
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
        const pc = this.createConnection(false);
        await pc.setRemoteDescription({type:'offer',sdp:msg.sdp});
        if (pc.connectionState==='closed') return;
        // Answer using the offer's three m-lines. Pre-adding transceivers on
        // both ends creates unassociated senders and one-way media in Chromium.
        this.slots = pc.getTransceivers();
        if (this.slots.map(t=>t.receiver.track.kind).join()!=='audio,video,audio') return this.fallback();
        for (const slot of this.slots) slot.direction='sendrecv';
        await this.describe(pc,await pc.createAnswer());
      } else if (first && msg.type==='answer' && msg.sdp && this.pc?.signalingState==='have-local-offer') {
        await this.pc.setRemoteDescription({type:'answer',sdp:msg.sdp});
      }
    }).catch(()=>{ if (who===this.peer) this.fallback(); });
  };

  private async describe(pc:RTCPeerConnection,description:RTCSessionDescriptionInit) {
    await pc.setLocalDescription(description);
    // A single authenticated SDP message includes host and server-reflexive ICE candidates.
    if (pc.iceGatheringState!=='complete') await new Promise<void>(resolve=>{
      const finish = () => { clearTimeout(timer); pc.onicegatheringstatechange=null; resolve(); };
      const timer = window.setTimeout(finish,1150);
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
    await this.send(description.type==='offer'?'offer':'answer',lines.join('m='));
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
      if (this.path==='checking') {
        // Chromium can deliver SCTP heartbeats while setRemoteDescription(answer)
        // is still committing the RTP directions. Wait for stable signaling or
        // the existing deadline rather than downgrading an already healthy pair.
        if (pc.signalingState!=='stable' || this.slots.some(t=>t.currentDirection==null)) return;
        if (this.slots.length!==3 || this.slots.some(t=>t.currentDirection!=='sendrecv')) return fail();
        clearTimeout(this.deadline);
        this.path='direct';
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
    if (this.path === 'direct') this.mount();
  }
  private mount() {
    if (!this.peer) return;
    const id = this.peer.identity;
    const mask = this.remoteMask & (this.out.allowScreen(id) ? this.localMask : 1);
    for (let i=0;i<3;i++) {
      if (!((this.mounted ^ mask) & (1<<i))) continue;
      this.out.receive(id,sources[i],mask & (1<<i) ? this.slots[i].receiver.track : null);
      if (i===0) { this.lastPackets=0; this.lastAudio=performance.now(); }
      if (i===1) { this.lastDecoded=0; this.lastVideo=performance.now(); }
    }
    this.mounted = mask;
  }
  private tick = () => {
    this.ticks++;
    if (this.path==='checking') {
      if (!this.receivedHello) void this.send('hello');
      else if (this.frames?.readyState==='open') this.notify();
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
    // Check packet progress rather than volume: silence and push-to-talk are valid.
    if ((this.mounted & 1) && this.ticks%4===1) {
      void mic.receiver.getStats().then(stats=>{
        if (this.slots[0]!==mic || !(this.mounted & 1)) return;
        stats.forEach(r=>{
          if (r.type==='inbound-rtp' && r.packetsReceived>this.lastPackets) {
            this.lastPackets=r.packetsReceived;
            this.lastAudio=performance.now();
          }
        });
        if (performance.now()-this.lastAudio>7000) this.fallback();
      }).catch(()=>{});
    }
    // Detect the case where ICE is still up but the video decoder never starts.
    if ((this.mounted & 2) && !(this.ticks%2)) {
      const video = this.slots[1];
      void video.receiver.getStats().then(stats=>{
        if (this.slots[1]!==video || !(this.mounted & 2)) return;
        stats.forEach(r=>{
          if (r.type==='inbound-rtp' && r.framesDecoded>this.lastDecoded) {
            this.lastDecoded=r.framesDecoded;
            this.lastVideo=performance.now();
          }
        });
        if (performance.now()-this.lastVideo>6500) this.fallback();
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
  fallback = () => {
    if (this.disposed || this.path==='relay') return;
    void this.send('relay');
    this.closePeer();
    this.path='relay';
    this.callbacks.changed();
  };
  private closePeer = () => {
    clearTimeout(this.deadline);
    clearInterval(this.monitor);
    this.remoteMask = 0;
    this.mount();
    this.talking=false;
    const pc = this.pc;
    this.pc = undefined;
    this.peer = undefined;
    this.control = undefined;
    this.frames = undefined;
    this.slots = [];
    this.receivedHello = this.offered = false;
    pc?.close();
  };
  dispose() {
    this.disposed=true;
    this.closePeer();
  }
}
