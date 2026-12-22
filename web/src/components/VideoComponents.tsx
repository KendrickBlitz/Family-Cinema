import {useEffect,useState} from 'react';
import {Check,ChevronDown,Download,Layers3,RotateCcw,Sparkles} from 'lucide-react';
import {hasRtxOpportunity,invalidateEngines,suggestRtx,type VideoInventory} from '../utils/receiverSR';

const size=(n:number)=>(n/1048576).toFixed(1)+' MiB';
const dismissKey='syncstage_skip_rtx';
type Task='install'|'remove'|'decoder';
type Props={inventory?:VideoInventory;refresh:()=>void;blocked:boolean;recommend:boolean;usingRtx:boolean;standalone?:boolean};

// Keep the job alive across panel closures. Only actions initiated by the viewer can fetch RTX.
let job:Task|undefined;
let feedback='';
let phase='download',progress=0;
const subscribers=new Set<()=>void>();
function notify(){subscribers.forEach(fn=>fn())}
async function run(task:Task){
  if(job)return;
  job=task;feedback='';progress=0;phase='download';notify();
  const api=window.syncstageDesktop;
  const unsubscribe=task==='install'?api?.onRtxInstall?.(e=>{
    phase=e.phase;progress=e.percent;notify();
  }):undefined;
  try{
    if(task==='decoder'){
      if(!(await api?.installDecoder?.())?.installed)throw Error();
      feedback='兼容解码已就绪。可在设备空闲时重新检测。';
    }else if(task==='remove'){
      const info=await api?.removeRtx?.();
      if(!info||info.downloaded)throw Error();
      feedback=info.pendingRemoval?'已停用，文件将在释放后清理。':info.previous?'已回退到上一版组件。':info.bundled?'已恢复随包版本。':'已移除下载的组件，保留基础画质。';
    }else{
      if(!(await api?.installRtx?.())?.installed)throw Error();
      feedback='RTX 画面测试通过，已可使用。';
    }
    invalidateEngines();
  }catch(e){
    feedback=task==='remove'?'无法移除，请停止增强后重试。':
      e instanceof Error&&e.message.includes('画面测试')?'显卡测试未通过，请检查驱动。原画质可继续使用。':
      '下载或校验未完成，保留原画质。可稍后重试。';
  }finally{unsubscribe?.();job=undefined;notify()}
}

export function VideoComponents({inventory,refresh,blocked,recommend,usingRtx,standalone=false}:Props){
  const api=window.syncstageDesktop;
  const pack=inventory?.rtxPack;
  const [decoder,setDecoder]=useState<{installed:boolean;size:number}>();
  const [auto,setAuto]=useState(()=>localStorage.getItem('syncstage_auto_decoder')!=='off');
  const [dismissed,setDismissed]=useState(()=>localStorage.getItem(dismissKey)||'');
  const [open,setOpen]=useState(false);
  const [eligible,setEligible]=useState(false);
  const [,redraw]=useState(0);
  const [confirm,setConfirm]=useState(false);
  useEffect(()=>{
    let alive=true;
    const update=()=>{void api?.decoderStatus?.().then(v=>{if(alive)setDecoder(v)}).catch(()=>{})};
    const change=()=>{redraw(n=>n+1);if(!job){refresh();update()}};
    subscribers.add(change);
    update();
    const timer=window.setInterval(()=>setEligible(!document.hidden&&hasRtxOpportunity(performance.now())),500);
    return ()=>{alive=false;subscribers.delete(change);clearInterval(timer)};
  },[api,refresh]);
  if(!inventory?.driverVideo&&!pack&&!decoder&&!standalone)return null;
  const offer=suggestRtx(inventory,eligible,blocked||!recommend,dismissed);
  const expanded=standalone||open||offer||!!job;
  const skip=()=>{
    if(!pack)return;
    setDismissed(pack.version);
    try{localStorage.setItem(dismissKey,pack.version)}catch{}
  };
  const compatible=inventory?.rtxAdapter===true;
  const canDownload=pack?.available&&!pack.pendingRemoval&&compatible&&!blocked;
  const title=job==='install'?(phase==='download'?progress+'%':'验证中'):pack?.pendingRemoval?'等待清理':pack?.downloaded?'已安装':pack?.installed?'随包提供':pack?.damaged?'需修复':
    pack?.previous?'使用上一版':inventory?.rtx?.verified===false?'校验失败':pack?.bundled?'随包版本':!compatible?
      inventory?.rtxAdapter===false?'当前显卡不适用':'适配器未知':pack?.available?'按需安装':'暂未开放';
  return <>
  <section className="pic-packs" data-offer={offer} aria-label="画质组件">
    {!standalone&&<button className="pp-head" type="button" aria-expanded={expanded} disabled={!!job}
      onClick={()=>{if(offer)skip();setOpen(!expanded);setConfirm(false);if(!expanded)refresh()}}>
      <Layers3 size={15}/>画质组件
      <span>{job?'处理中':offer?'推荐增强':pack?.downloaded?'RTX 已安装':decoder?.installed?'解码就绪':'按需获取'}</span>
      <ChevronDown size={14}/>
    </button>}
    {expanded&&<div className="pp-body">
      {standalone&&!pack&&!decoder&&!inventory&&<p className="ss-hint">{api?.videoEngines?'正在读取本机组件…':'当前环境不支持视频组件。'}</p>}
      {inventory?.driverVideo&&<div className="pp-engine">
        <div className="pp-row"><strong><Sparkles size={14}/>RTX 视频增强</strong>
          <span>{compatible?'显卡驱动提供':'当前适配器不可用'}</span></div>
        <p>{compatible?'在 NVIDIA App → 系统 → 视频中开启所需功能。播放时影院会检查画面效果，未生效时自动回退。':'当前使用内置画质处理，无需安装 RTX 扩展。'}</p>
        {compatible&&<div className="pp-actions"><button type="button" disabled={blocked} onClick={()=>{
          invalidateEngines();refresh();window.dispatchEvent(new Event('syncstage-driver-retry'));
        }}>重新检测播放效果</button></div>}
      </div>}
      {pack&&<div className="pp-engine">
        <div className="pp-row"><strong><Sparkles size={14}/>RTX 视频超分</strong><span>{title}</span></div>
        {job==='install'?<div className="pp-busy">
            <progress aria-label="RTX 组件下载进度" max={100} value={progress}/>
            <span role="status">{phase==='probe'?'正在显卡上测试画面…':phase==='verify'?'正在校验组件文件…':'正在下载 RTX 组件…'}</span>
          </div>:
          pack.downloaded?<div className="pp-actions">
            {confirm?<><button type="button" disabled={usingRtx||!!job} onClick={()=>{skip();setConfirm(false);void run('remove')}}>确认移除</button>
              <button type="button" onClick={()=>setConfirm(false)}>取消</button></>:
              <button type="button" disabled={usingRtx||!!job} onClick={()=>setConfirm(true)}>{usingRtx?'停用增强后可移除':pack.rollback?'回到上一版':pack.bundled?'回到随包版本':'移除组件'}</button>}
          </div>:!pack.installed&&canDownload?<><div className="pp-hint">
            {offer?'当前画面放大较多，显卡有余量，可改善细节。':'仅增强本机画面，安装前会实测显卡。'}</div>
            <div className="pp-actions"><button type="button" className="pp-get" disabled={!!job}
              onClick={()=>{setOpen(true);void run('install')}}><Download size={13}/>{pack.damaged?'修复':pack.bundled||pack.previous?'更新':'下载并验证'} · {size(pack.size)}</button>
              {offer&&<button type="button" onClick={()=>{skip();setOpen(false)}}>暂不需要</button>}</div></>:
          compatible&&blocked&&!pack.installed&&pack.available?<div className="pp-hint">停止投屏并退出低负载模式后可检测。</div>:null}
      </div>}
      {standalone&&inventory&&<div className="pp-engine">
        <div className="pp-row"><strong>Gaming SR</strong>
          <span>{inventory.gaming?.verified===false?'校验失败':inventory.gaming?.version||(inventory.gaming?'已安装':'未安装')}</span>
        </div>
      </div>}
      {decoder&&<div className="pp-codec">
        <div className="pp-row"><strong>HEVC / AV1 兼容解码</strong>
          {decoder.installed?<span><Check size={13}/>已就绪</span>:<button type="button" disabled={!!job}
            onClick={()=>void run('decoder')}>{job==='decoder'?'安装中…':'获取 · '+size(decoder.size)}</button>}</div>
        {!decoder.installed&&<label><input type="checkbox" checked={auto} onChange={e=>{
          setAuto(e.target.checked);localStorage.setItem('syncstage_auto_decoder',e.target.checked?'on':'off');
        }}/>遇到不兼容的投屏时自动下载解码器</label>}
      </div>}
      {feedback&&<div role="status">{feedback}</div>}
    </div>}
  </section>
  {standalone&&(pack||decoder)&&<button type="button" className="rp-text ss-reset" disabled={!!job}
    onClick={()=>{
      try{localStorage.removeItem('syncstage_auto_decoder');localStorage.removeItem(dismissKey)}catch{}
      setAuto(true);setDismissed('');setConfirm(false);
    }}><RotateCcw size={13}/>恢复下载与推荐偏好</button>}
  </>;
}
