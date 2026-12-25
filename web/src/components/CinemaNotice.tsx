import {useLayoutEffect,useState,useSyncExternalStore} from 'react';
import {Bell,MessageCircle} from 'lucide-react';
import type {CinemaNotices} from '../utils/cinemaNotices';
import './CinemaNotice.css';

export function CinemaNotice({notices,blocked,sound}:{notices:CinemaNotices;blocked:boolean;sound:boolean}){
  const current=useSyncExternalStore(notices.subscribe,notices.snapshot);
  const [visible,setVisible]=useState(current);
  useLayoutEffect(()=>{
    notices.configure(!blocked,sound);
  },[notices,blocked,sound]);
  useLayoutEffect(()=>{
    function focus(){
      const active=document.hasFocus()&&!document.hidden;
      notices.focus(active);
      if(!active)setVisible(undefined);
    }
    const blur=()=>{notices.focus(false);setVisible(undefined)};
    focus();
    window.addEventListener('focus',focus);
    window.addEventListener('blur',blur);
    document.addEventListener('visibilitychange',focus);
    return ()=>{
      window.removeEventListener('focus',focus);
      window.removeEventListener('blur',blur);
      document.removeEventListener('visibilitychange',focus);
      notices.focus(false);
    };
  },[notices]);
  useLayoutEffect(()=>{
    if(blocked||current){setVisible(blocked?undefined:current);return}
    if(!visible)return;
    const timer=setTimeout(()=>setVisible(undefined),150);
    return ()=>clearTimeout(timer);
  },[current,blocked,visible]);
  const shown=blocked?undefined:current??visible;
  const knock=shown?.kind==='knock';
  return <>
    <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {!blocked&&current&&<span key={current.serial}>{knock?'有人敲门':'有新私信'}</span>}
    </span>
    {shown&&<div key={shown.serial} aria-hidden="true" className="cn-notice sc-glass" data-leaving={!current||undefined}>
      {knock?<><Bell/>{shown.count===1?'有人敲门':shown.count+' 人等待入场'}
        <small className="cn-look">右键查看</small><small className="cn-pointer">顶部铃铛</small></>:
        <><MessageCircle/>有新私信</>}
    </div>}
  </>;
}
