import type {RoomStateSnapshot, SoundPlayEvent, SoundItem} from '../types';
import {decryptBinaryBuffer, decryptJsonPayload} from './e2eeCrypto';

type Music = NonNullable<RoomStateSnapshot['bgmTrack']>;
type Entry = Music | SoundPlayEvent;
type Track = {
  el:HTMLAudioElement; abort:AbortController; item:Entry; music:boolean;
  timer?:number; check?:number; blob?:string;
};

export async function soundInfo(key:string, item:Pick<SoundItem,'name'|'emoji'|'mimeType'|'encryptedMeta'|'encrypted'>){
  if(!key||!item.encrypted||!item.encryptedMeta)return item;
  const meta=await decryptJsonPayload<{name:string;emoji:string;mimeType?:string}>(key,item.encryptedMeta);
  if(!meta||typeof meta.name!=='string'||typeof meta.emoji!=='string')return item;
  return {name:meta.name.slice(0,48),emoji:meta.emoji.slice(0,12),
    mimeType:typeof meta.mimeType==='string'&&/^audio\/[\w.+-]+$/i.test(meta.mimeType)?meta.mimeType:item.mimeType};
}

// Each approved session owns its own audio handles and object URLs.
export class RoomSounds {
  private assetKeys=new Map<string,string>();
  rotate(key:string){this.options.key=key}
  assetKey(id:string){return this.assetKeys.get(id)??this.options.key}
  private tracks=new Set<Track>();
  private current?:Track;
  private recent=new Map<string,Blob>();
  private fallbackOffset=0;
  private blocked = new Map<Track, () => void>();
  private unlock=()=>{
    for(const play of [...this.blocked.values()])play();
  };
  private releaseUnlock(t:Track){
    if(!this.blocked.delete(t)||this.blocked.size)return;
    window.removeEventListener('pointerdown',this.unlock);
    window.removeEventListener('keydown',this.unlock);
    window.removeEventListener('touchend',this.unlock);
  }
  private level=0;
  private closed=false;
  constructor(private options:{serverUrl:string;token:string;key:string;lab:boolean;
    clock:()=>number|undefined;notice:(message:string)=>void}){}
  private now(){return this.options.clock()??Date.now()+this.fallbackOffset}
  volume(level:number){
    this.level=level;
    for(const t of this.tracks)t.el.volume=level*(t.music ? .6 : 1);
  }
  private stop(t:Track){
    if(!this.tracks.delete(t))return;
    this.releaseUnlock(t);
    if(this.current===t)this.current=undefined;
    clearTimeout(t.timer);clearInterval(t.check);
    t.abort.abort();
    t.el.onended=t.el.onerror=t.el.oncanplay=null;
    t.el.pause();t.el.removeAttribute('src');t.el.load();
    if(t.blob)URL.revokeObjectURL(t.blob);
  }
  close(){this.closed=true;this.assetKeys.clear();this.recent.clear();for(const t of this.tracks)this.stop(t)}
  catalog(items:SoundItem[]){
    for(const id of this.assetKeys.keys())if(!items.some(item=>item.id===id))this.assetKeys.delete(id);
    for(const item of items)if(item.encrypted&&!this.assetKeys.has(item.id))this.assetKeys.set(item.id,this.options.key);
    for(const id of this.recent.keys())if(!items.some(item=>item.id===id))this.recent.delete(id);
    for(const t of this.tracks)if(!items.some(item=>item.id===t.item.soundId))this.stop(t);
  }
  state(track:Music|null,serverNow:number){
    if(Number.isFinite(serverNow))this.fallbackOffset=serverNow-Date.now();
    if(track?.isPlaying&&track.soundId===this.current?.item.soundId&&
      track.startedAt===(this.current.item as Music).startedAt)return;
    if(this.current)this.stop(this.current);
    if(track?.isPlaying)this.start(track,true,track.startedAt);
  }
  effect(ev:SoundPlayEvent){
    if(this.closed)return;
    void soundInfo(this.assetKey(ev.soundId),ev).then(info=>{
      if(!this.closed)this.options.notice(info.emoji+' '+ev.triggeredBy+' 播放了「'+info.name+'」');
    });
    if(this.level>0)this.start(ev,false,ev.serverStartTime);
  }
  private start(item:Entry,music:boolean,at:number){
    if(this.closed||!Number.isFinite(at))return;
    const effects=[...this.tracks].filter(t=>!t.music);
    if(!music&&effects.length>=5)this.stop(effects[0]);
    const el=new Audio();
    const t:Track={el,abort:new AbortController(),item,music};
    this.tracks.add(t);
    if(music)this.current=t;
    el.loop=music;
    el.volume=this.level*(music ? .6 : 1);
    const fail=()=>{
      if(t.abort.signal.aborted)return;
      this.stop(t);
      this.options.notice(music?'中场音乐加载失败，请检查连接或更换歌曲':'音效无法播放，请检查文件格式或网络');
    };
    el.onerror=fail;
    el.onended=()=>this.stop(t);
    const position=()=>Math.max(0,(this.now()-at)/1000);
    const play=()=>{
      if(t.abort.signal.aborted)return;
      clearTimeout(t.timer);
      this.releaseUnlock(t);
      const wait=at-this.now();
      if(wait>5){t.timer=window.setTimeout(play,Math.min(wait,1000));return}
      if(!Number.isFinite(el.duration)||el.duration<=0||
         (this.options.lab&&item.encrypted&&el.duration>(music?480:15)+.1))return fail();
      const age=position();
      if(!music&&age>=el.duration){this.stop(t);return}
      if(age>.04)el.currentTime=age%el.duration;
      void el.play().catch(err=>{
        if(t.abort.signal.aborted)return;
        if(err?.name!=='NotAllowedError')return fail();
        // Keep the loaded element. Recompute its age on the next genuine gesture.
        if(!this.blocked.size){
          window.addEventListener('pointerdown',this.unlock,{passive:true});
          window.addEventListener('keydown',this.unlock);
          window.addEventListener('touchend',this.unlock,{passive:true});
        }
        this.blocked.set(t,play);
        if(!music)t.timer=window.setTimeout(()=>this.stop(t),Math.max(0,(el.duration-position())*1000));
      });
      if(music&&t.check===undefined)t.check=window.setInterval(()=>{
        if(el.paused||el.seeking||el.readyState<2||!Number.isFinite(el.duration)||el.duration<=0)return;
        // Signed shortest distance across the loop boundary. Correct small
        // differences without repeated seeks or audible pitch changes.
        const target=position()%el.duration;
        const delta=target-el.currentTime;
        const error=delta-Math.round(delta/el.duration)*el.duration;
        if(Math.abs(error)>.18){
          el.playbackRate=1;
          el.currentTime=target;
        }else{
          const rate=Math.abs(error)<.018?1:1+Math.max(-.025,Math.min(.025,error*.5));
          if(Math.abs(el.playbackRate-rate)>.002)el.playbackRate=rate;
        }
      },500);
    };
    t.timer=window.setTimeout(fail,music?90000:15000);
    el.oncanplay=()=>{clearTimeout(t.timer);el.oncanplay=null;play()};
    void this.load(t).catch(fail);
  }
  private async load(t:Track){
    const {serverUrl,token,lab}=this.options;
    const {item,el,abort}=t;
    const key=this.assetKey(item.soundId);
    if(!item.encrypted){
      if(lab&&!/^\/uploads\/sounds\/builtin_[a-z]+\.mp3$/.test(item.url))throw Error('Unknown effect');
      el.src=item.url.startsWith('http')?item.url:serverUrl+item.url;
      return;
    }
    if(!key)throw Error('Missing room key');
    if(lab&&(!/^[a-f0-9]{32}$/.test(item.soundId)||item.url!=='/api/sounds?id='+item.soundId))
      throw Error('Invalid sound reference');
    const cached=this.recent.get(item.soundId);
    if(cached){
      t.blob=URL.createObjectURL(cached);
      el.src=t.blob;
      return;
    }
    const url=item.url.startsWith('http')?item.url:serverUrl+item.url;
    const res=await fetch(url,{signal:abort.signal,...(lab?{headers:{Authorization:'Bearer '+token},
      redirect:'error' as const,cache:'no-store' as const}:{})});
    if(!res.ok)throw Error('Missing audio');
    const data=await res.arrayBuffer();
    if(lab&&data.byteLength>(t.music?8:2)*1048576+36)throw Error('Audio too large');
    const plain=await decryptBinaryBuffer(key,data);
    if(!plain)throw Error('Unreadable audio');
    const info=await soundInfo(key,{...item,emoji:''});
    if(abort.signal.aborted)return;
    const blob=new Blob([plain],{type:info.mimeType||'audio/mpeg'});
    // Bounded, session-local reuse for repeated effects. Never cache songs.
    if(lab&&!t.music){
      this.recent.set(item.soundId,blob);
      if(this.recent.size>4)this.recent.delete(this.recent.keys().next().value!);
    }
    t.blob=URL.createObjectURL(blob);
    el.src=t.blob;
  }
}
