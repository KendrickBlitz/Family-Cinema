import {useRef,useState,type PointerEvent} from 'react';
import {Check,Redo2,Trash2,Undo2} from 'lucide-react';
import type {FanAvatar} from '../types';
import {portrait} from '../utils/avatarTones';
import {validDoodle,type AvatarPatch} from '../utils/avatarPreferences';
import {nibs,pigments} from '../utils/facePaint';
import {AvatarPreview} from './AvatarPreview';
import {Face} from './FriendPortrait';

const names=['墨黑','奶白','珊瑚红','樱粉','金黄','薄荷绿','晴蓝','丁香紫'];
const byte=(n:number)=>Math.max(0,Math.min(255,Math.round(n))).toString(16).padStart(2,'0');
type Pen={id:number;x:number;y:number;line:string};
type Props={avatar:FanAvatar;identity:string;seat?:number;printName?:string;onAvatar:(patch:AvatarPatch)=>void};

export function ClassicPaint({avatar,identity,seat,printName,onAvatar,back}:Props&{back:()=>void}){
  const saved=validDoodle(avatar.doodle)?avatar.doodle:'';
  const [history,setHistory]=useState([saved]),[index,setIndex]=useState(0);
  const [ink,setInk]=useState(2),[size,setSize]=useState(1);
  const [live,setLive]=useState(''),[notice,setNotice]=useState('');
  const pen=useRef<Pen|null>(null);
  const draft=history[index];
  const pending=draft!==saved;
  const help=(pending?'草稿仅本页可见。':'在虚线内绘制。')+'应用后好友、房主和同房观众可见。';
  function commit(value:string){
    const next=[...history.slice(0,index+1),value].slice(-26);
    setHistory(next);setIndex(next.length-1);
  }
  function sample(e:PointerEvent<HTMLDivElement>,start=false){
    if(start?pen.current||e.button!==0:pen.current?.id!==e.pointerId)return;
    const rect=e.currentTarget.getBoundingClientRect();
    const x=((e.clientX-rect.left)/rect.width*44-10)*256/24;
    const y=((e.clientY-rect.top)/rect.height*44-10)*256/24;
    if(Math.hypot(x-128,y-128)>128){
      if(!start)finish(e);
      return;
    }
    const last=pen.current;
    if(last&&Math.hypot(x-last.x,y-last.y)<3)return;
    const line=(last?.line??((draft?draft+'.':'')+ink+size))+byte(x)+byte(y);
    if(!validDoodle(line)){
      setNotice('画布已满，请撤销部分笔迹或清空。');
      return;
    }
    if(start)e.currentTarget.setPointerCapture(e.pointerId);
    pen.current={id:e.pointerId,x,y,line};
    setNotice('');setLive(line);
  }
  function finish(e:PointerEvent<HTMLDivElement>,cancel=false){
    if(pen.current?.id!==e.pointerId)return;
    if(!cancel)commit(pen.current.line);
    pen.current=null;setLive('');
  }
  return <>
    <AvatarPreview avatar={{...avatar,doodle:draft||undefined}} identity={identity} seat={seat} printName={printName} portrait/>
    <div className="av-tools av-paint">
      <button type="button" onClick={back} disabled={pending}>返回分层画板</button>
      <div className="paint-palette" role="group" aria-label="画笔颜色">
        {pigments.map((c,i)=><button key={c} type="button" aria-label={names[i]} aria-pressed={ink===i}
          onClick={()=>setInk(i)}><i style={{background:c}}/></button>)}
      </div>
      <div className="paint-board" role="img" aria-label="在脸部虚线圆内绘制涂鸦"
        onPointerDown={e=>sample(e,true)} onPointerMove={e=>sample(e)}
        onPointerUp={e=>{sample(e);finish(e)}} onPointerCancel={e=>finish(e,true)} onLostPointerCapture={e=>finish(e,true)}>
        <Face {...portrait(avatar)} art={avatar.art} doodle={live||draft} jacket={avatar.jacketColor} accent={avatar.glowstickColor}/>
      </div>
      <div className="paint-actions">
        {nibs.map((width,i)=><button type="button" key={i} aria-label={['细笔','中笔','粗笔'][i]} aria-pressed={size===i}
          onClick={()=>setSize(i)}><i style={{width,height:width}}/></button>)}
        <button type="button" disabled={!index||!!live} aria-label="撤销" title="撤销" onClick={()=>{setIndex(index-1);setNotice('')}}><Undo2/></button>
        <button type="button" disabled={index===history.length-1||!!live} aria-label="重做" title="重做" onClick={()=>{setIndex(index+1);setNotice('')}}><Redo2/></button>
        <button type="button" disabled={!draft||!!live} aria-label="清空" title="清空" onClick={()=>{commit('');setNotice('')}}><Trash2/></button>
      </div>
      <div className="paint-save">
        <p role="status">{notice||help}</p>
        <button type="button" disabled={!pending||!!live} onClick={()=>onAvatar({doodle:draft||undefined})}><Check size={14}/>应用</button>
      </div>
    </div>
  </>;
}
