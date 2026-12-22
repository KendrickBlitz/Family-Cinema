import {useCallback,useEffect,useRef,useState} from 'react';
import {AppWindow,Check,Monitor,RefreshCw,ScanLine,Search,ChevronDown} from 'lucide-react';
import type {CaptureSourceItem as Source} from '../types';
import {filterSources,selectionState} from '../utils/captureCatalog';

type Preview=Pick<Source,'thumbnailDataUrl'|'appIconDataUrl'>;
function Tile({src,active,choose,revision}:{src:Source;active:boolean;choose:()=>void;revision:number}){
  const [preview,setPreview]=useState<Preview|null>(null);
  const ref=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    const request=window.syncstageDesktop?.capturePreview;
    const node=ref.current;
    if(!request||!node)return;
    let disposed=false,timer:number|undefined,tries=0;
    const load=async()=>{
      try{
        const result=await request(src.id);
        if(disposed)return;
        if(!result && ++tries<4){timer=window.setTimeout(load,240*tries);return}
        setPreview(result);
      }catch{if(!disposed)setPreview(null)}
    };
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(e=>e.isIntersecting)){observer.disconnect();void load()}
    });
    observer.observe(node);
    return ()=>{disposed=true;clearTimeout(timer);observer.disconnect()};
  },[src.id,revision]);
  const {thumbnailDataUrl:thumb,appIconDataUrl:icon}=preview??src;
  const Glyph=src.kind==='screen'?Monitor:AppWindow;
  return <button type="button" ref={ref} aria-pressed={active} onClick={choose}
    title={[src.name,src.process].filter(Boolean).join(' · ')}
    className={'group min-w-0 rounded-xl border p-1.5 text-left transition-colors '+(active?'border-violet-400 bg-violet-400/10':'border-white/10 bg-white/[.025] hover:border-white/25 hover:bg-white/5')}>
    <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-lg bg-zinc-950">
      {thumb?<img src={thumb} alt="" className="size-full object-contain"/>:
        icon?<img src={icon} alt="" className="size-8"/>:<Glyph className="size-7 text-zinc-600"/>}
      <span className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-1 text-[10px] text-zinc-200">
        <Glyph size={11}/>{src.kind==='screen'?'整屏':src.extra?'工具窗口':'窗口'}
      </span>
      {active&&<span className="absolute right-1.5 top-1.5 rounded-full bg-violet-500 p-1 text-white"><Check size={12}/></span>}
    </div>
    <span className="mt-1.5 flex min-w-0 items-center gap-1.5 px-1 pb-0.5 text-xs text-zinc-200">
      {icon&&<img src={icon} alt="" className="size-3.5 shrink-0 rounded-sm"/>}
      <span className="truncate">{src.name}</span>
    </span>
  </button>
}

type Props={
  selected:Source|null;
  onSelect:(source:Source|null)=>void;
  onCatalog:(items:Source[])=>void;
  onPicking:(value:boolean)=>void;
  blocked:boolean;
};
export function CaptureSourcePicker({selected,onSelect,onCatalog,onPicking,blocked}:Props){
  const api=window.syncstageDesktop!;
  const [items,setItems]=useState<Source[]>([]);
  const [kind,setKind]=useState<'all'|'screen'|'window'>('all');
  const [text,setText]=useState('');
  const [more,setMore]=useState(false);
  const [skipped,setSkipped]=useState<Record<string,number>>({});
  const [revision,setRevision]=useState(0);
  const [loading,setLoading]=useState(true);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const alive=useRef(false),running=useRef(false);
  const props=useRef({selected,onSelect,onCatalog,blocked});
  props.current={selected,onSelect,onCatalog,blocked};
  const refresh=useCallback(async(manual=false)=>{
    if(running.current||props.current.blocked||document.hidden)return;
    running.current=true;
    if(manual)setLoading(true);
    try{
      const {items:next,skipped:reasons}=api.captureCatalog?await api.captureCatalog():{items:await api.listCaptureSources!(),skipped:{}};
      if(!alive.current||props.current.blocked)return;
      setError('');setItems(next);setSkipped(reasons);
      props.current.onCatalog(next);
      const state=selectionState(props.current.selected,next);
      if(state.message){props.current.onSelect(null);setNotice(state.message)}
      else if(state.source?.kind==='window' && state.source.extra && !props.current.selected?.extra)setMore(true);
      if(manual)setRevision(n=>n+1);
    }catch{if(alive.current)setError('窗口列表读取失败，请刷新或使用系统选择器。')}
    finally{running.current=false;if(alive.current)setLoading(false)}
  },[api]);
  useEffect(()=>{
    alive.current=true;
    const poll=()=>void refresh();
    poll();
    const timer=api.captureCatalog?window.setInterval(poll,1800):undefined;
    window.addEventListener('focus',poll);
    document.addEventListener('visibilitychange',poll);
    return ()=>{alive.current=false;clearInterval(timer);window.removeEventListener('focus',poll);document.removeEventListener('visibilitychange',poll)};
  },[api,refresh]);
  function select(s:Source){
    if(props.current.blocked&&s.kind!=='picked')return;
    if(selected?.kind==='picked'&&selected.id!==s.id)void api.discardCaptureSource?.(selected.id).catch(()=>{});
    onSelect(s);setNotice('');setError('');
  }
  async function pick(){
    if(!api.pickCaptureSource||blocked)return;
    onPicking(true);
    try{
      const start=performance.now();
      const picked=await api.pickCaptureSource();
      if(!picked){
        if(alive.current&&performance.now()-start<250)setNotice('请将影院切回前台，再打开系统选择器。');
        return;
      }
      if(!alive.current){void api.discardCaptureSource?.(picked.id).catch(()=>{});return}
      select(picked);
    }catch{if(alive.current)setNotice('系统选择器不可用，请检查 Windows 捕获权限或刷新列表。')}
    finally{onPicking(false)}
  }
  const filtered=filterSources(items,kind,text,more);
  const extras=items.filter(s=>s.extra).length;
  const tabs=[['all','全部'],['window','窗口'],['screen','屏幕']] as const;
  return <section aria-label="选择采集源" className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-3">
        <h3 className="text-xs font-semibold text-zinc-200">1. 选择采集源</h3>
        <div className="flex rounded-lg border border-white/5 bg-black/30 p-0.5">
          {tabs.map(([key,label])=><button key={key} type="button" aria-pressed={kind===key} onClick={()=>setKind(key)}
            className={'rounded-md px-2.5 py-1 text-[11px] transition-colors '+(kind===key?'bg-zinc-700 text-white shadow-sm':'text-zinc-400 hover:text-white')}>{label}</button>)}
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        {api.pickCaptureSource&&<button type="button" disabled={blocked} onClick={pick}
          className="flex items-center gap-1.5 rounded-lg bg-violet-400/10 px-2.5 py-1.5 text-[11px] font-medium text-violet-200 hover:bg-violet-400/20">
          <ScanLine size={14}/>系统选择器
        </button>}
        <button type="button" title="刷新窗口列表和预览" aria-label="刷新窗口列表" disabled={loading||blocked} onClick={()=>void refresh(true)}
          className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"><RefreshCw size={14} className={loading?'animate-spin':''}/></button>
      </div>
    </div>
    <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/25 px-2.5 text-xs text-zinc-400 focus-within:border-violet-400/60">
      <Search size={14}/><input type="search" value={text} onChange={e=>setText(e.target.value)} aria-label="搜索采集源" placeholder="搜索窗口、应用或进程名"
        className="min-w-0 flex-1 bg-transparent py-2 text-zinc-100 outline-none placeholder:text-zinc-500"/>
      <span className="text-[11px] tabular-nums">{filtered.length} 项</span>
    </div>
    <div className="grid max-h-60 grid-cols-2 gap-2 overflow-y-auto overscroll-contain pr-1 sm:grid-cols-3" key={kind+text}>
      {filtered.map(s=><Tile key={s.id} src={s} active={selected?.id===s.id} choose={()=>select(s)} revision={revision}/>)}
      {!filtered.length&&<p className="col-span-full py-6 text-center text-xs text-zinc-400">{loading?'正在查找窗口…':text?'没有匹配的来源，试试进程名或系统选择器。':'未找到来源，请恢复窗口或使用系统选择器。'}</p>}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
      <span className="min-w-0 flex-1 truncate" title={selected?.name}>{selected?<><span className="text-violet-300">已选 · </span>{selected.name}</>:'请选择要分享的画面'}</span>
      {kind!=='screen'&&extras>0&&!text.trim()&&<button type="button" aria-expanded={more} onClick={()=>setMore(!more)} className="inline-flex items-center gap-1 hover:text-white">
        {more?'收起工具窗口':'更多窗口 · '+extras}<ChevronDown size={13} className={more?'rotate-180':''}/>
      </button>}
    </div>
    {Object.keys(skipped).length>0&&<details className="text-[11px] text-zinc-500">
      <summary className="cursor-pointer hover:text-zinc-300">找不到窗口？</summary>
      <div className="mt-1 space-y-1 rounded-lg bg-white/5 p-2 text-zinc-400">
        <p>恢复窗口并切回当前桌面，或试试系统选择器。已限制捕获的内容无法共享。</p>
        <p>本机跳过的窗口 · {Object.entries(skipped).map(([k,v])=>k+' '+v).join(' · ')}</p>
      </div>
    </details>}
    {selected?.kind==='picked'&&<p className="rounded-lg bg-amber-400/10 px-3 py-2 text-xs text-amber-200">请核对系统所选画面。如选了整屏，通知和其他窗口也会被看见。默认仅画面，可在下方开启系统声音。</p>}
    {(error||notice)&&<p role="status" className="text-xs text-amber-300">{error||notice}</p>}
  </section>
}
