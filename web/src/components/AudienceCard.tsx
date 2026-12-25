import {useRef,useState} from 'react';
import {Armchair,MonitorUp,Users,Volume2,VolumeX,X} from 'lucide-react';
import type {TheaterMember} from '../types';

export type AudienceActions={
  media:boolean; host:boolean; volumes:Record<string,number>;
  adjust:(id:string,value:number)=>void;
  members:()=>void;
  share:(person:TheaterMember)=>void;
};

// Room users are not verified cinema-account identities. Never resolve them by nickname.
export function AudienceCard({person,actions,close}:{person:TheaterMember;actions:AudienceActions;close:()=>void}){
  const last=useRef(1);
  const [confirm,setConfirm]=useState<boolean>();
  const level=actions.volumes[person.userId]??1;
  function adjust(value:number){
    if(value>0)last.current=value;
    else if(level>0)last.current=level;
    actions.adjust(person.userId,value);
  }
  return <section className="sc-person sc-glass" role="dialog" aria-label="座位成员" onKeyDown={e=>{
    if(e.key==='Escape'&&confirm!==undefined){e.stopPropagation();setConfirm(undefined)}
  }}>
    <header>
      <Armchair/>
      <div><strong dir="auto">{person.nickname}</strong>
        <small>{person.seatId} 号座 · {person.role==='host'?'房主':'来宾'}{person.canScreenShare&&person.role!=='host'?' · 可投屏':''}</small>
      </div>
      <button type="button" onClick={close} aria-label="关闭成员卡片"><X/></button>
    </header>
    {actions.media&&<div className="sc-gain">
      <button type="button" onClick={()=>adjust(level?0:last.current)} title={level?'仅对我静音':'恢复个人音量'} aria-label={level?'仅对我静音':'恢复个人音量'}>
        {level?<Volume2/>:<VolumeX/>}
      </button>
      <input aria-label="个人音量" type="range" value={level} min={0} max={2} step={.05}
        onChange={e=>adjust(e.currentTarget.valueAsNumber)}/>
      <output>{Math.round(level*100)}%</output>
    </div>}
    <footer>
      {actions.host&&actions.media&&confirm===person.canScreenShare?<><button onClick={()=>setConfirm(undefined)}>取消</button>
        <button onClick={()=>{actions.share(person);setConfirm(undefined)}}>{confirm?'确认撤回投屏':'确认授权投屏'}</button></>:<>
        <button type="button" onClick={()=>{close();actions.members()}}><Users/>{actions.host?'成员管理':'房间成员'}</button>
        {actions.host&&actions.media&&<button type="button" onClick={()=>setConfirm(person.canScreenShare)}>
          <MonitorUp/>{person.canScreenShare?'撤回投屏':'授权投屏'}</button>}
      </>}
    </footer>
  </section>
}
