import {createContext,useContext,useLayoutEffect,useRef,useState,type ReactNode,type MutableRefObject,type PointerEvent} from 'react';
import {X} from 'lucide-react';
import {panelPosition,type PanelPosition} from '../utils/panelPosition';
import './SpatialPanel.css';

type Props={
  title:string; room?:boolean; motion:boolean; busy:boolean;
  position:MutableRefObject<PanelPosition|undefined>;
  onClose:()=>void; onBack:()=>boolean;
  side?:ReactNode; actions?:ReactNode; navigation?:ReactNode; children:ReactNode;
};
const BackContext=createContext<Set<()=>void>|null>(null);

// Give an open confirmation the first Escape, before leaving its parent view.
export function usePanelBack(active:boolean,back:()=>void){
  const handlers=useContext(BackContext);
  useLayoutEffect(()=>{
    if(!handlers||!active)return;
    handlers.add(back);
    return ()=>{handlers.delete(back)};
  },[handlers,active,back]);
}

export function SpatialPanel({title,room,motion,busy,position,onBack,onClose,side,actions,navigation,children}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const handlers=useRef(new Set<()=>void>());
  const drag=useRef<{id:number;x:number;y:number;start:PanelPosition}>();
  const [closing,setClosing]=useState(false);
  const dismiss=useRef(onClose);
  dismiss.current=onClose;
  const current=useRef<PanelPosition>({right:0,top:0});
  function place(preferred?:PanelPosition,snap=false){
    const el=dialog.current!;
    const bounds={width:el.offsetWidth,height:el.offsetHeight,viewportWidth:window.innerWidth,viewportHeight:window.innerHeight};
    const next=panelPosition(bounds,preferred,snap);
    el.style.right=next.right+'px';
    el.style.top=next.top+'px';
    current.current=next;
  }
  useLayoutEffect(()=>{
    const el=dialog.current!;
    const before=document.activeElement;
    el.showModal();
    const resize=()=>place(position.current);
    resize();
    const observer=new ResizeObserver(resize);
    observer.observe(el);
    window.addEventListener('resize',resize);
    return ()=>{
      observer.disconnect();
      window.removeEventListener('resize',resize);
      el.close();
      if(before instanceof HTMLElement&&before.isConnected)before.focus({preventScroll:true});
    };
  },[position]);
  function close(){
    if(busy||closing)return;
    if(!motion||matchMedia('(prefers-reduced-motion: reduce)').matches)onClose();
    else setClosing(true);
  }
  // Fallback when a hidden window or a motion preference change cancels animation.
  useLayoutEffect(()=>{
    if(!closing)return;
    const timeout=setTimeout(()=>dismiss.current(),175);
    return ()=>clearTimeout(timeout);
  },[closing]);
  const back=()=>{
    if(busy||closing)return;
    const inner=Array.from(handlers.current).at(-1);
    if(inner)inner();
    else if(!onBack())close();
  };
  function start(e:PointerEvent<HTMLElement>){
    if(e.button!==0||!e.isPrimary||drag.current||closing)return;
    if((e.target as Element).closest('button:not(.sp-grip)'))return;
    const el=dialog.current!;
    drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,start:current.current};
    e.currentTarget.setPointerCapture(e.pointerId);
    el.dataset.moving='true';
  }
  function move(e:PointerEvent<HTMLElement>){
    const d=drag.current;
    if(!d||d.id!==e.pointerId)return;
    place({right:d.start.right+d.x-e.clientX,top:d.start.top+e.clientY-d.y});
  }
  function finish(e:PointerEvent<HTMLElement>){
    const d=drag.current;
    if(!d||d.id!==e.pointerId)return;
    drag.current=undefined;
    delete dialog.current!.dataset.moving;
    if(e.type==='pointerup'&&Math.hypot(e.clientX-d.x,e.clientY-d.y)>3){
      place(current.current,true);
      position.current=current.current;
    }else place(position.current);
  }
  const pointer={onPointerDown:start,onPointerMove:move,onPointerUp:finish,onPointerCancel:finish,onLostPointerCapture:finish};
  const reset=()=>{position.current=undefined;place()};
  return <BackContext.Provider value={handlers.current}>
    <dialog ref={dialog} aria-label={title} className={'ac-panel fc-panel sp-window'+(room?' fc-room':'')}
      data-expanded={!!side} data-motion={motion} data-closing={closing} data-user="true"
      onCancel={e=>{e.preventDefault();back()}}
      onClick={e=>{
        if(e.target!==e.currentTarget)return;
        const r=e.currentTarget.getBoundingClientRect();
        if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)back();
      }}>
      {side&&<>
        <div className="sp-conversation sp-glass">{side}</div>
        <button className="sp-thread-close" type="button" disabled={busy} aria-label="关闭会话面板" title="关闭" onClick={close}><X/></button>
      </>}
      <div className="sp-surface sp-glass">
        <header className="sp-title" {...pointer}>
          <h2>{title}</h2>
          <div className="sp-actions">{actions}
            <button type="button" disabled={busy} aria-label="关闭面板" title="关闭" onClick={close}><X/></button>
          </div>
        </header>
        <div className="sp-content">{children}</div>
      </div>
      {navigation}
      <button type="button" {...pointer} className="sp-grip" aria-label="移动面板，方向键微调，Home 复位"
        title="拖动调整位置 · 双击复位" onDoubleClick={reset} onKeyDown={e=>{
          const step=e.shiftKey?32:8;
          if(e.key==='Home'||e.key==='Enter'){e.preventDefault();reset();return}
          if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;
          e.preventDefault();
          const {right,top}=current.current;
          place({right:right+(e.key==='ArrowLeft'?step:e.key==='ArrowRight'?-step:0),
            top:top+(e.key==='ArrowDown'?step:e.key==='ArrowUp'?-step:0)});
          position.current=current.current;
        }}/>
    </dialog>
  </BackContext.Provider>
}
