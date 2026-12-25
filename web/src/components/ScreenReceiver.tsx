import {useEffect, useState, type ReactNode, type RefObject} from 'react';
import {Headphones, MonitorPlay, MonitorOff, Volume2, VolumeX} from 'lucide-react';
import type {WatchMode} from '../utils/screenAudience';
import type {DecodedScreen} from '../utils/webcodecsScreen';

export type ScreenWatch = {
  mode:WatchMode; choose:(mode:WatchMode)=>void; active:boolean;
  canRelay:boolean; volunteer:boolean; setVolunteer:(enabled:boolean)=>void;
};
export type Receiver = {
  name:string; owner:string; watch:ScreenWatch; relayStatus:string;
  muted?:boolean; toggleMute?:()=>void;
  video:RefObject<HTMLVideoElement|null>; decoded:RefObject<DecodedScreen|null>;
};

const modes = ['video','audio','off'] as const;
const labels = {video:'观看',audio:'仅收听',off:'停止观看'};
const states = {video:'正在观看',audio:'仅收听',off:'已停止观看'};

export function WatchChoices({watch,rail=false}:{watch:ScreenWatch;rail?:boolean}){
  return <div role="group" data-aim-tools aria-label="本机观看投屏" className={rail?'rp-watch':'rp-choice sc-watch-modes'}>
    {modes.map(mode=><button key={mode} type="button" data-watch={mode}
      aria-pressed={watch.mode===mode} onClick={()=>watch.choose(mode)}>
      {mode==='video' && watch.mode!=='video'?'恢复观看':labels[mode]}
    </button>)}
  </div>;
}

// Read only while the receiver card is visible. Never query an encoder or a
// network sampler for the viewer's local picture.
function PictureInfo({video,decoded}:Pick<Receiver,'video'|'decoded'>){
  const [text,setText]=useState('');
  useEffect(()=>{
    let last:{source:object;frames:number;time:number}|undefined;
    function read(){
      const surface=decoded.current, el=video.current;
      const source=surface??el?.srcObject;
      const width=surface?.canvas.width??el?.videoWidth, height=surface?.canvas.height??el?.videoHeight;
      if(!source||!width||!height||(!surface&&(!el||el.readyState<2))){
        last=undefined;setText('');return;
      }
      const frames=surface?.revision??el?.getVideoPlaybackQuality?.().totalVideoFrames;
      const time=performance.now();
      const rate=last&&source===last.source&&frames!==undefined&&frames>last.frames&&time-last.time>=500
        ?Math.round(1000*(frames-last.frames)/(time-last.time)):0;
      setText([width+' × '+height,rate>0?rate+' fps':'',surface?.codec?.toUpperCase()].filter(Boolean).join(' · '));
      last=frames===undefined?undefined:{source,frames,time};
    }
    read();
    const timer=window.setInterval(read,1000);
    return ()=>clearInterval(timer);
  },[video,decoded]);
  return text?<small>{text}</small>:null;
}

export function ReceiverCard({receiver,children}:{receiver:Receiver;children:ReactNode}){
  const {watch,name,muted,toggleMute,relayStatus}=receiver;
  const Icon=watch.mode==='audio'?Headphones:watch.mode==='off'?MonitorOff:MonitorPlay;
  return <section className="sc-receiver" aria-label="接收投屏">
    <div className="sc-receiver-head">
      <Icon size={18} aria-hidden/>
      <div><strong title={name+' 的投屏'}><bdi>{name}</bdi> 的投屏</strong>
        {watch.mode==='video'&&<PictureInfo video={receiver.video} decoded={receiver.decoded}/>}
      </div>
      <small role="status">{states[watch.mode]}</small>
    </div>
    <WatchChoices watch={watch}/>
    <div className="sc-receiver-volume">
      {toggleMute&&<button type="button" aria-label={muted?'恢复本机投屏声音':'静音本机投屏声音'}
        aria-pressed={muted} onClick={toggleMute}>{muted?<VolumeX size={16}/>:<Volume2 size={16}/>}</button>}
      {children}
    </div>
    {watch.canRelay&&<label className="rp-toggle"><span>协助转发<small>{relayStatus||'可能占用额外上行带宽'}</small></span>
      <input type="checkbox" checked={watch.volunteer} aria-label="协助转发" onChange={e=>watch.setVolunteer(e.currentTarget.checked)}/>
    </label>}
  </section>;
}
