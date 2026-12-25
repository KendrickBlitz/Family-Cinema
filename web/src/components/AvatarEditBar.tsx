import {useEffect,useRef} from 'react';
import {Check,Columns2,Redo2,Undo2,X} from 'lucide-react';
import {facePresets} from '../utils/avatarEdits';

type Props={
  part:string;undo:boolean;redo:boolean;comparing:boolean;changed:boolean;
  selected?:number;choose:(index?:number)=>void;apply:()=>void;
  move:(delta:-1|1)=>void;compare:(held:boolean)=>void;
};

export function AvatarEditBar({part,undo,redo,comparing,changed,selected,choose,apply,move,compare}:Props){
  const root=useRef<HTMLDivElement>(null);
  const options=part==='face'||part==='features'?facePresets[part]:undefined;
  const testing=selected!==undefined;
  useEffect(()=>{
    if(testing)root.current?.querySelector('.av-accept')?.scrollIntoView({block:'nearest'});
  },[testing]);
  useEffect(()=>{
    const cancel=()=>compare(false);
    const shortcut=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||e.isComposing||e.altKey||!(e.ctrlKey||e.metaKey))return;
      const key=e.key.toLowerCase();
      if(key!=='z'&&key!=='y')return;
      const target=document.activeElement;
      if(target?.matches('textarea,input:not([type=range]),[contenteditable=true]'))return;
      const dialog=root.current?.closest('dialog');
      // Applying a preset removes the focused button. WebView2 then focuses the document.
      if(!dialog?.open||(target!==document.body&&target?.closest('dialog')!==dialog))return;
      e.preventDefault();
      if(!comparing)move(e.shiftKey||key==='y'?1:-1);
    };
    window.addEventListener('blur',cancel);
    document.addEventListener('visibilitychange',cancel);
    window.addEventListener('keydown',shortcut);
    return ()=>{
      window.removeEventListener('blur',cancel);
      document.removeEventListener('visibilitychange',cancel);
      window.removeEventListener('keydown',shortcut);
    };
  },[compare,comparing,move]);
  return <div className="av-editbar" ref={root}>
    <div className="av-history" role="group" aria-label="造型编辑历史">
      <button type="button" aria-label="撤销造型修改" title="撤销 Ctrl+Z" disabled={!undo||comparing}
        onClick={()=>move(-1)}><Undo2 size={15}/></button>
      <button type="button" aria-label="重做造型修改" title="重做 Ctrl+Y" disabled={!redo||comparing}
        onClick={()=>move(1)}><Redo2 size={15}/></button>
      <button type="button" className="av-compare" disabled={!changed&&!testing}
        aria-label="按住对比" aria-pressed={comparing} title={testing?'按住查看当前造型':'按住查看编辑前的造型'}
        onPointerDown={e=>{
          if(e.button!==0||!e.isPrimary)return;
          e.currentTarget.setPointerCapture(e.pointerId);compare(true);
        }} onPointerCancel={()=>compare(false)} onPointerUp={()=>compare(false)}
        onLostPointerCapture={()=>compare(false)} onBlur={()=>compare(false)}
        onKeyDown={e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();compare(true)}}}
        onKeyUp={e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();compare(false)}}}>
        <Columns2 size={14}/>{comparing?(testing?'当前造型':'编辑前'):'按住对比'}
      </button>
    </div>
    {options&&<div className="av-presets" role="group" aria-label="局部预设">
      <div><span>{part==='face'?'脸型':'眼眉'}预设</span><small>{testing?'仅预览':'点按试用'}</small></div>
      <div>{options.map(({name},i)=><button key={name} type="button" aria-pressed={selected===i}
        onClick={()=>choose(selected===i?undefined:i)}>{name}</button>)}</div>
      {testing&&<div><button type="button" onClick={()=>choose()}><X size={13}/>取消</button>
        <button type="button" className="av-accept" onClick={apply}><Check size={14}/>应用预设</button></div>}
    </div>}
  </div>;
}
