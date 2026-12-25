import { useSceneQuality, setSceneMode } from '../hooks/useSceneQuality';
import { sceneModes, type SceneMode } from '../utils/sceneQuality';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Columns2, RotateCcw, ChevronRight, Layers3 } from 'lucide-react';
import { comparePicture, savePicture, usePicture, useStrategy } from '../hooks/usePicture';
import { useRtxStatus } from '../hooks/useRtxStatus';
import { useLowLoad } from '../hooks/usePlaybackBudget';
import { options, pictureModes, presets, type PictureOptions } from '../utils/picture';

import {VideoComponents} from './VideoComponents';
import type {VideoInventory} from '../utils/receiverSR';
import {HdrPanel} from './HdrPanel';
import {useEnhancement,useHdrMode} from '../hooks/useHdr';
import {ScreenLightPanel} from './ScreenLightPanel';
import {adjustScreenLight,lightDefaults} from '../hooks/useScreenLight';
import {VideoEquipment} from './VideoEquipment';

export type PicturePage='picture'|'hdr'|'scene'|'components';
type PanelProps={sharing:boolean;page?:PicturePage;onComponents?:()=>void};

export function QuickPicture({sharing,more}:{sharing:boolean;more:()=>void}){
  const prefs=usePicture();
  const low=useLowLoad();
  return <section className="md-picture">
    <p className="md-note">{sharing?'投屏预览保持原画':low?'极端流畅模式已暂停画面增强':'只调整本机画面 · 当前'+pictureModes[prefs.mode]}</p>
    {(['original','smart','quality','balanced','detail'] as const).map(mode=>
      <button type="button" key={mode} className="rp-action" aria-pressed={prefs.mode===mode}
        onClick={()=>savePicture({...prefs,mode})}>{pictureModes[mode]}</button>)}
    <button type="button" className="rp-action" data-cursor onClick={more}>高级画质设置</button>
  </section>;
}

export function PicturePanel({sharing,page,onComponents}:PanelProps){
  if(page==='scene')return <section className="rp-picture"><SceneSettings/></section>;
  if(page==='hdr')return <section className="rp-picture"><HdrPanel/><ComponentsLink onComponents={onComponents}/></section>;
  if(page==='components')return <ComponentSettings sharing={sharing}/>;
  return <ScreenSettings sharing={sharing} legacy={page===undefined} onComponents={onComponents}/>;
}

function ComponentsLink({onComponents}:Pick<PanelProps,'onComponents'>){
  return onComponents?<button type="button" className="rp-link ss-row" onClick={onComponents}>
    <Layers3 size={16}/><span>视频组件与兼容性</span><ChevronRight size={15}/>
  </button>:null;
}

function SceneSettings({legacy=false}:{legacy?:boolean}){
  const scene=useSceneQuality();
  return <>
    <div className="picture-section ss-section">场景精度 <span data-scene-scale={scene.scale}>{Math.round(scene.scale*100)}%</span></div>
    <div className="rp-choice" role="group" aria-label="影院画质">
      {(Object.keys(sceneModes) as SceneMode[]).map(mode=>
        <button key={mode} type="button" aria-pressed={mode===scene.mode} data-scene={mode}
          onClick={()=>setSceneMode(mode)}>{sceneModes[mode]}</button>)}
    </div>
    <p role="status" className="ss-hint">{
      scene.state==='unsupported' ? '设备暂不支持独立渲染，已恢复原生精度。' :
      scene.state==='protected' ? '性能保护中，暂用原有渲染精度。' :
      scene.state==='limited' ? '已根据当前负载或窗口大小限制渲染精度。' :
      scene.mode==='smaa' ? scene.state==='loading' ? '正在加载 SMAA，暂用多重采样。' :
        'SMAA 实验 · 仅处理场景高对比边缘，部分细节可能变软。' :
      scene.mode==='performance' ? '降低场景精度，银幕和弹幕保持清晰。' :
      scene.mode==='balanced' ? '原生精度，沿用设备支持的多重采样。' :
      '视角稳定后自动提升至最高 '+(scene.mode==='fine'?'125%':'150%')+'，转动时恢复原生精度。'
    }</p>
    {!legacy&&<>
      <div className="ss-section">环境光照</div>
      <ScreenLightPanel embedded/>
    </>}
    <button type="button" className="rp-text ss-reset" onClick={()=>{
      setSceneMode('balanced');
      if(!legacy)adjustScreenLight(lightDefaults);
    }}><RotateCcw size={13}/>恢复场景默认设置</button>
  </>;
}

function useVideoInventory(){
  const [installed,setInstalled]=useState<VideoInventory>();
  const seq=useRef(0);
  const refresh=useCallback(()=>{
    const id=++seq.current;
    void window.syncstageDesktop?.videoEngines?.().then(v=>{if(seq.current===id)setInstalled(v)}).catch(()=>{});
  },[]);
  useEffect(()=>{
    refresh();
    window.addEventListener('syncstage-display',refresh);
    return ()=>{seq.current++;window.removeEventListener('syncstage-display',refresh)};
  },[refresh]);
  return {installed,refresh};
}

function ComponentSettings({sharing}:{sharing:boolean}){
  const {installed,refresh}=useVideoInventory();
  const low=useLowLoad();
  const prefs=usePicture();
  const rtx=useRtxStatus();
  const automatic=prefs.mode==='smart'||prefs.mode==='quality';
  return <section className="rp-picture">
    <div className="ss-section">可选组件</div>
    <VideoComponents standalone inventory={installed} refresh={refresh} blocked={sharing||low}
      recommend={automatic&&prefs.smartRtx!==false} usingRtx={prefs.mode==='rtx'||rtx.state==='active'||rtx.state==='loading'}/>
    <VideoEquipment blocked={sharing||low} decoderInstalled={installed?.d3d11va}/>
  </section>;
}

function ScreenSettings({sharing,legacy,onComponents}:PanelProps&{legacy:boolean}){
  const {installed,refresh}=useVideoInventory();
  const prefs=usePicture();
  const rtx=useRtxStatus();
  const gaming=prefs.mode==='gaming';
  const enabled=prefs.mode==='rtx'||gaming;
  const driver=!!installed?.driverVideo;
  const name=gaming?'Gaming SR':driver?'RTX 驱动超分':'RTX';
  const local=installed?.[gaming?'gaming':'rtx'];
  const smart=prefs.mode==='smart';
  const automatic=smart||prefs.mode==='quality';
  const manual=!automatic && prefs.mode!=='original';
  const [advanced,setAdvanced]=useState(manual);
  const available=!!window.syncstageDesktop?.viewerGpu&&(!installed ||
    (!!installed.rtx&&installed.rtx.verified!==false) || installed.gaming?.verified===true);
  const strategy=useStrategy();
  // In HDR the WebGPU presentation pass is the fallback. Only show the
  // native engine's timing once its frames actually reach the screen.
  const hdrScale=enabled&&strategy&&strategy!=='RTX VSR'&&strategy!=='Gaming SR'?strategy:'';
  const fallback=hdrScale||'均衡画质';
  const info={
    idle:hdrScale?'当前使用'+hdrScale+'。':'播放视频后检测 '+name+' 支持情况。',
    loading:'正在初始化 '+name+'，暂用'+fallback+'。',
    active:hdrScale?'正在同步 '+name+'，暂用'+hdrScale+'。':
      (gaming||driver?name:name+' '+rtx.level+' 档')+' · '+rtx.size+' · '+rtx.ms+' ms'+(rtx.transport==='gpu'?' · GPU 共享':''),
    overload:'处理超时，已切回'+fallback+'。',
    unsupported:driver&&!gaming?'未检测到超分效果，请检查 NVIDIA App 的视频设置。已切回'+fallback+'。':'当前设备无法使用 '+name+'，已切回'+fallback+'。',
    size:'该片源尺寸不支持超分，已切回'+fallback+'。',
    failed:'当前片源无法使用 '+name+'，已切回'+fallback+'。',
    native:'当前视角无需放大，保留原画。',
    minified:'银幕正在缩小显示，已启用抗锯齿。'
  }[rtx.state];
  const low=useLowLoad();
  const [held,setHeld]=useState(false);
  const values=options(prefs);
  const enhancement=useEnhancement(),displayMode=useHdrMode();
  const hdrCompare=enhancement!=='off'&&displayMode==='auto';
  const bypass=sharing||low||(!hdrCompare&&((enabled&&rtx.state==='native')||prefs.mode==='original'));
  function hold(active:boolean){
    comparePicture(active);
    setHeld(active);
  }
  useEffect(()=>{
    const cancel=()=>hold(false);
    if(bypass)cancel();
    window.addEventListener('blur',cancel);
    document.addEventListener('visibilitychange',cancel);
    return ()=>{
      comparePicture(false);
      window.removeEventListener('blur',cancel);
      document.removeEventListener('visibilitychange',cancel);
    };
  },[bypass]);
  function adjust(patch:Partial<PictureOptions>){
    savePicture({...prefs,mode:'custom',custom:{...values,...patch}});
  }
  const slider=(key:'sharpness'|'noise'|'deband',label:string)=>
    <label className="rp-level"><span>{label}</span>
      <input type="range" min="0" max="100" step="1" aria-label={label} value={values[key]}
        onChange={e=>adjust({[key]:e.currentTarget.valueAsNumber})}/>
      <output>{values[key]}%</output>
    </label>;
  const help=sharing?'正在投屏，预览保持原画。':low?'低负载模式已暂停增强。':({
    rtx:info, gaming:info,
    quality:strategy?'高画质 · '+strategy:'放大时优先还原细节，负载过高时自动降低开销。',
    smart:strategy ? '智能投屏 · '+strategy : '按投屏清晰度、座位和本机负载自动调整。',
    original:'保留片源原貌，不增加处理开销。',
    balanced:'轻度改善细节，适合电影和日常直播。',
    detail:'加强小字和轮廓，适合赛事与低分辨率直播。',
    custom:'调整会在本机保存，不影响其他观众。'
  })[prefs.mode];
  return <section className="rp-picture">
    {legacy&&<SceneSettings legacy/>}
    <div className="picture-section ss-section">画质预设</div>
    <div className="rp-choice" role="group" aria-label="增强预设">
      {(['original','smart','quality'] as const).map(mode=>
        <button key={mode} type="button" aria-pressed={mode===prefs.mode} data-picture={mode}
          onClick={()=>savePicture({...prefs,mode})}>{pictureModes[mode]}</button>)}
    </div>
    <p role="status" className="ss-hint" data-rtx={enabled||automatic?rtx.state:undefined}>{held?'正在对比原画':help}</p>
    {legacy&&<VideoComponents inventory={installed} refresh={refresh} blocked={sharing||low}
      recommend={automatic&&prefs.smartRtx!==false} usingRtx={prefs.mode==='rtx'||rtx.state==='active'||rtx.state==='loading'}/>}
    <details className="picture-advanced" open={advanced} onToggle={e=>setAdvanced(e.currentTarget.open)}>
      <summary>高级画质设置<span>{manual?pictureModes[prefs.mode]:automatic&&available&&prefs.smartRtx!==false?'AI 自动':''}</span></summary>
      <div className="rp-choice" role="group" aria-label="手动调节">
        {(['balanced','detail','custom'] as const).map(mode=>
          <button key={mode} type="button" aria-pressed={mode===prefs.mode} data-picture={mode}
            onClick={()=>savePicture({...prefs,mode})}>{pictureModes[mode]}</button>)}
      </div>
    <div className="picture-rtx" data-active={enabled}>
      {automatic && <label className="rp-toggle">允许自动选择 AI 超分
        <input type="checkbox" data-picture="smart-rtx" checked={available&&prefs.smartRtx!==false}
          disabled={!available}
          onChange={e=>savePicture({...prefs,smartRtx:e.currentTarget.checked})}/>
      </label>}
      <div className="rp-choice" role="group" aria-label="手动视频超分">
        {(['rtx','gaming'] as const).map(id=><button key={id} type="button" data-picture={id}
          aria-pressed={prefs.mode===id} disabled={prefs.mode!==id && (installed?.[id]===null || installed?.[id]?.verified===false ||
            (id==='gaming'&&!window.syncstageDesktop?.videoEngines))}
          onClick={()=>savePicture({...prefs,mode:prefs.mode===id?'original':id})}>
          {pictureModes[id]}{id==='gaming'?' · 实验':''}
        </button>)}
      </div>
      {driver&&installed.rtxAdapter&&<div className="picture-note">超分档位由 NVIDIA App 管理。更改后可
        <button type="button" className="ml-1 text-sky-300" onClick={()=>window.dispatchEvent(new Event('syncstage-driver-retry'))}>重新检测</button>
      </div>}
      {installed&&!driver && <div className="picture-note">{(['rtx','gaming'] as const).map(id=>
        (id==='rtx'?'RTX':'Gaming SR')+' '+(installed[id]?.verified===false?'校验失败':installed[id]?.version||(installed[id]?'已安装':'未安装'))).join(' · ')}</div>}
      {enabled && local===null && (!driver||gaming) && <div className="picture-note">缺少 {name} 组件，当前使用{fallback}。</div>}
      {enabled && <label className="rp-toggle">智能性能保护
        <input type="checkbox" data-protect checked={prefs.protect!==false}
          onChange={e=>savePicture({...prefs,protect:e.currentTarget.checked})}/>
      </label>}
    </div>
    {automatic && <div className="picture-note">{smart?'高速投屏优先流畅，低码率放大时尝试增强。':'放大时优先 RTX，未生效时使用可用的本地处理。'}{!available?'当前仅使用本地滤镜。':prefs.smartRtx===false?'已关闭自动 AI。':'GPU 繁忙时暂停 AI。'}</div>}
    {!enabled && !automatic && <div className="picture-filters">
      <label className="rp-toggle">高质量缩放与抗锯齿
        <input type="checkbox" checked={values.scale} onChange={e=>adjust({scale:e.currentTarget.checked})}/>
      </label>
      {slider('sharpness','自适应锐化')}
      {slider('noise','压缩降噪')}
      {slider('deband','减少色带')}
    </div>}
    {enabled && <div className="picture-note">仅增强本机银幕。{prefs.protect!==false?'仅在放大时启用，持续过载回到均衡。':'强制处理原生画面，GPU 开销较高。严重过载仍会暂停。'}</div>}
    </details>
    <button type="button" className="rp-action picture-compare" disabled={bypass}
      aria-pressed={held} onPointerDown={e=>{
        if(e.button!==0)return;
        e.currentTarget.setPointerCapture(e.pointerId);
        hold(true);
      }} onPointerUp={()=>hold(false)} onPointerCancel={()=>hold(false)} onLostPointerCapture={()=>hold(false)}
      onKeyDown={e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();hold(true)}}}
      onKeyUp={e=>{if(e.key===' '||e.key==='Enter')hold(false)}} onBlur={()=>hold(false)}>
      <Columns2 size={16}/>{held?'正在显示原画':'按住对比原画'}
    </button>
    <ComponentsLink onComponents={onComponents}/>
    <button type="button" className="rp-text ss-reset" onClick={()=>{
      hold(false);setAdvanced(false);savePicture({mode:'original',custom:presets.balanced});
    }}>
      <RotateCcw size={13}/>恢复银幕默认设置
    </button>
    {legacy&&<><HdrPanel/><VideoEquipment decoderInstalled={installed?.d3d11va} blocked={sharing||low}/></>}
  </section>;
}
