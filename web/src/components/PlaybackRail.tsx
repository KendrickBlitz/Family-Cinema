import {useEffect,useRef,useState,type PointerEvent} from 'react';
import {bindGazeValue} from '../utils/spatialAim';
import {Pause,Play,RotateCcw,RotateCw} from 'lucide-react';

export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '00:00';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function previewTime(time:number,end:number,live:boolean){
  if(!live)return formatDuration(time);
  const behind=Math.max(0,end-time);
  return behind<1?'实时':'−'+formatDuration(behind);
}

interface Props {
  label:string;title:string;live?:boolean;
  pauseLabel:string;paused:boolean;toggle?:()=>void;
  start:number;end:number;time:number;step:number;commit:(t:number)=>void;
  before:string;after:string;extra?:React.ReactNode;
}

export function PlaybackRail({label,title,live=false,pauseLabel,paused,toggle,start,end,time,step,commit,before,after,extra}:Props){
  const track=useRef<HTMLDivElement>(null);
  const active=useRef<number|null>(null);
  const pressX=useRef(0);
  const [preview,setPreview]=useState<number|null>(null);
  const [dragging,setDragging]=useState(false);
  const span=Number.isFinite(end-start)?end-start:0;
  const canSeek=!!toggle&&span>0;
  useEffect(()=>{
    if(!track.current||!canSeek)return;
    return bindGazeValue(track.current,{
      preview:fraction=>previewTime(start+span*fraction,end,live),
      commit:fraction=>{if(active.current===null)commit(start+span*fraction)}
    });
  },[canSeek,start,span,end,live,commit]);
  function cancel(){
    active.current=null;
    if(track.current)delete track.current.dataset.scrubbing;
    setDragging(false);
    setPreview(null);
  }
  useEffect(()=>{
    if(!canSeek){cancel();return}
    window.addEventListener('blur',cancel);
    return ()=>window.removeEventListener('blur',cancel);
  },[canSeek]);
  const clamp=(value:number)=>Math.max(start,Math.min(value,end));
  const target=canSeek&&preview!==null?clamp(preview):null;
  const value=dragging&&target!==null?target:span>0&&Number.isFinite(time)?clamp(time):start;
  const long=live?span>=3600:end>=3600;
  const text=dragging?previewTime(value,end,live):before;
  const percent=(v:number)=>(span>0?(v-start)/span:0)*100+'%';
  function sample(e:PointerEvent<HTMLDivElement>){
    const box=e.currentTarget.getBoundingClientRect();
    return clamp(start+span*(e.clientX-box.left)/Math.max(1,box.width));
  }
  function skip(forward:boolean){
    const Icon=forward?RotateCw:RotateCcw;
    const name=live?(forward?'本机快进 10 秒':'本机回看 10 秒'):(forward?'快进 5 秒':'快退 5 秒');
    return canSeek&&<button type="button" className="sc-step" aria-label={name} title={name}
      onClick={()=>commit(clamp(value+(forward?step:-step)))}><Icon/><small>{step}</small></button>;
  }
  return <div className="sc-play" data-live={live}>
    <span className="sc-title" title={title}>{title}</span>
    <div className="sc-cluster">
      {skip(false)}
      {toggle?<button type="button" className="sc-toggle" aria-label={pauseLabel} title={pauseLabel} onClick={toggle}>
        {paused?<Play/>:<Pause/>}
      </button>:<span className="sc-state">{paused?'已暂停':'播放中'}</span>}
      {skip(true)}
    </div>
    {extra&&<div className="sc-extra">{extra}</div>}
    <div className="sc-timeline" data-long={long}>
      <span>{text}</span>
      <div ref={track} className="sc-track" role={canSeek?'slider':'progressbar'} aria-label={label}
        aria-valuemin={start} aria-valuemax={span>0?end:undefined} aria-valuenow={span>0?value:undefined}
        aria-valuetext={text} tabIndex={canSeek?0:undefined} data-dragging={dragging}
        onPointerDown={e=>{
          if(!canSeek||!e.isPrimary||e.button!==0)return;
          e.preventDefault();
          e.currentTarget.focus({preventScroll:true});
          e.currentTarget.setPointerCapture(e.pointerId);
          active.current=e.pointerId;
          pressX.current=e.clientX;
          setDragging(true);
          setPreview(sample(e));
        }}
        onPointerMove={e=>{
          if(active.current===e.pointerId&&Math.abs(e.clientX-pressX.current)>2&&!e.currentTarget.dataset.scrubbing){
            e.currentTarget.dataset.scrubbing='true';
          }
          if(canSeek&&(active.current===e.pointerId||active.current===null&&e.pointerType==='mouse'&&!e.buttons))
            setPreview(sample(e));
        }}
        onPointerLeave={()=>{if(active.current===null)setPreview(null)}}
        onPointerUp={e=>{
          if(active.current!==e.pointerId)return;
          cancel();
          if(canSeek)commit(sample(e));
        }}
        onPointerCancel={cancel} onLostPointerCapture={cancel} onBlur={cancel}
        onKeyDown={e=>{
          if(!canSeek)return;
          if(active.current!==null){
            if(e.key==='Escape'){e.preventDefault();cancel()}
            return;
          }
          if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
            e.preventDefault();setPreview(null);
            commit(clamp(value+(e.key==='ArrowLeft'?-step:step)));
          }
        }}>
        <div className="sc-line"><i style={{width:percent(value)}}/></div>
        {target!==null&&<div className="sc-preview" aria-hidden="true" style={{left:percent(target)}}>
          <span>{previewTime(target,end,live)}</span>
        </div>}
      </div>
      <span>{after}</span>
    </div>
  </div>
}
