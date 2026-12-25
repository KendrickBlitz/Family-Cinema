import {usePanelTransition} from '../hooks/usePanelTransition';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Armchair,ChevronRight,Headphones,Lightbulb,Maximize,MessageCircle,Mic,MonitorUp,Settings2,Smile,Users,View,X} from 'lucide-react';

let ready=false;
// Exercise WebView's cold paint paths once, before entering a 3D scene.
// Static paint samples only. Never mount a room, picker, chat or media hook.
export function PanelMaterials(){
  const [phase,setPhase]=useState(0);
  // Exercise the pinned contraction and the dock's bottom-anchored reveal.
  const quick=phase===1||phase===4;
  const {sheet,scroll}=usePanelTransition(phase?String(phase):undefined,quick?1:phase);
  const sample=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(ready||!window.requestIdleCallback)return;
    let idle=0;
    const timer=setTimeout(()=>{
      idle=requestIdleCallback(()=>{if(!document.hidden)setPhase(1)});
    },450);
    return ()=>{clearTimeout(timer);cancelIdleCallback(idle)};
  },[]);
  useLayoutEffect(()=>{
    const root=sample.current;
    if(!root)return;
    root.inert=true;
    // The transition hook already honors both motion settings. Avoid a
    // separate animated hover on a static sample as well.
    const still=document.documentElement.dataset.uiMotion==='false'||
      matchMedia('(prefers-reduced-motion: reduce)').matches;
    const glow=still?null:root.querySelector<HTMLElement>('.sc-launch button');
    const paint=requestAnimationFrame(()=>{
      if(glow){
        glow.style.boxShadow='0 0 15px #ffdfab20';
        glow.style.backgroundColor='#fff4de36';
        glow.querySelector('svg')!.style.scale='1.07';
      }
    });
    const timer=setTimeout(()=>{
      if(!document.hidden&&phase<(still?2:4))setPhase(phase+1);
      else {ready=true;setPhase(0)}
    },still?180:380);
    return ()=>{cancelAnimationFrame(paint);clearTimeout(timer)};
  },[phase]);
  if(!phase)return null;
  return <div ref={sample} className="room-shell" data-pinned={phase===4?undefined:"true"} aria-hidden="true"
    style={{position:'fixed',inset:0,pointerEvents:'none',opacity:.007,zIndex:100}}>
    <div className="room-ui-top">
      <span className="sc-aim" data-aim="target" style={{opacity:1,transform:'translate(50vw,50vh)'}}/>
      <aside ref={sheet} className="rp-sheet" data-page={quick?'quick':phase===3?'mix':'chat'} data-center="true" style={{pointerEvents:'none'}}>
        <div className="rp-heading"><h2>控制中心</h2><button className="sc-seat-id"><Armchair/>座位<ChevronRight/></button><button><X/></button></div>
        {phase===2&&<div className="rp-choice"><button aria-pressed="true">聊天</button><button>道具</button></div>}
        <div className="rp-scroll" ref={scroll}>
          {phase===3?<div className="rp-level">影片音量<span className="sc-volume"><span className="sc-line"><i style={{width:'65%'}}/></span></span><output>65%</output></div>
            :quick?<><div className="sc-onstage"><button><View/>视角</button><button className="rp-action"><Lightbulb/>灯光</button></div>
            <div className="rp-level">音量<span className="sc-volume"><span className="sc-line"><i style={{width:'55%'}}/></span></span><output>55%</output></div>
            <div className="sc-grid sc-launch">{[Headphones,MonitorUp,MessageCircle,Smile,Users,Mic,Maximize,Settings2,View,Armchair].map((Icon,i)=>
              <button key={i} aria-pressed={i===2}><Icon/>播放</button>)}</div>
            <button className="rp-link"><Lightbulb/><span>亮度</span><ChevronRight/></button></>:<>
            <div className="flex flex-col">
            <div className="sc-map-screen">银幕</div>
            <div className="sc-seat-row"><span>1</span><button>1</button><button aria-pressed="true">2</button></div>
            <div className="rounded-xl border bg-zinc-900 text-xs p-2">
              <input type="checkbox" readOnly checked/>弹幕
              <button className="rounded-full border border-white scale-125 w-4 h-4 bg-sky-600"/>
              <input type="text" readOnly placeholder="聊天" className="rounded-xl border px-3 py-2"/>
              <div className="grid grid-cols-5 gap-1">
                <button className="rounded-lg bg-zinc-900 border border-zinc-800 py-1.5 text-[11px]">🎉 欢呼</button>
                  <button className="rounded-lg bg-zinc-900 border border-zinc-800 py-1.5 text-[11px]">😱 惊呼</button>
              </div>
              <div className="text-xs">🔒 聊天</div>
              <div className="text-[11px] rp-emoji">🎉 😱 👏 🍅 🎆</div>
              <div className="text-sm rp-emoji">🎯 🍅 🥚 🌹 🍿 🩴 🎊 🏠</div>
              <div className="text-lg rp-emoji">😮 📯 🎺 🥁 🤣 🦗 💥 🚨 🎉 👏 🎆 🍅</div>
              <button className="rounded-md border bg-zinc-950 p-2"><kbd>1</kbd> 道具</button>
              <div className="sc-volume"><span className="sc-line"><i style={{width:'35%'}}/></span></div>
              <details className="rounded-xl border bg-zinc-900/50"><summary>音效</summary></details>
            </div>
            <div className="grid grid-cols-2 gap-2" style={{minHeight:'65vh'}}>
              <div className="rounded-xl bg-zinc-900 border p-2.5"><span className="text-lg">📯</span>内置道具</div>
            </div>
            </div>
          </>}
        </div>
      </aside>
    </div>
  </div>;
}
