import {Star,Trash2} from 'lucide-react';
import type {StreamMode} from '../types';
import type {PlatformSelection} from './PlatformLoginBar';

// Keep signed URLs in the host's current room only. Recalling a draft never starts playback.
export type SavedSource={url:string;title:string;platform:PlatformSelection;mode:StreamMode;direct:boolean;pinned:boolean};
export function rememberSource(items:SavedSource[],next:SavedSource){
  const old=items.find(i=>i.url===next.url);
  const list=[{...next,pinned:old?.pinned??false},...items.filter(i=>i!==old)];
  return list.sort((a,b)=>Number(b.pinned)-Number(a.pinned)).slice(0,12);
}
export function SourceShelf({items,choose,change}:{
  items:SavedSource[];choose:(item:SavedSource)=>void;change:(items:SavedSource[])=>void;
}){
  return <div className="md-history">
    <h3>本房最近放映</h3>
    <p className="md-note">{items.length?'选中后填回主画面，直播间需重新解析。':'还没有放映过网络片源。'}星标置顶，离房即清空。</p>
    {items.map((item,i)=><div className="md-saved" key={i}>
      <button type="button" onClick={()=>choose(item)}>{(item.title&&!/https?:\/\//i.test(item.title)?item.title:'')|| (item.mode==='live'?'未命名直播':'未命名点播')}</button>
      <button type="button" aria-label="置顶片源" aria-pressed={item.pinned}
        onClick={()=>change(items.map(v=>v===item?{...v,pinned:!v.pinned}:v).sort((a,b)=>Number(b.pinned)-Number(a.pinned)))}>
        <Star size={15} fill={item.pinned?'currentColor':'none'}/></button>
      <button type="button" aria-label="移除记录" onClick={()=>change(items.filter(v=>v!==item))}><Trash2 size={15}/></button>
    </div>)}
    {!!items.length&&<button type="button" className="rp-action" onClick={()=>change([])}>清空本房记录</button>}
  </div>;
}
