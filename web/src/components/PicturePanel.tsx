import { useSceneQuality, setSceneMode } from '../hooks/useSceneQuality';
import { sceneModes, type SceneMode } from '../utils/sceneQuality';
import { useEffect, useState } from 'react';
import { Columns2, RotateCcw } from 'lucide-react';
import { comparePicture, savePicture, usePicture } from '../hooks/usePicture';
import { useRtxStatus } from '../hooks/useRtxStatus';
import { useLowLoad } from '../hooks/usePlaybackBudget';
import { options, pictureModes, presets, type PictureMode, type PictureOptions } from '../utils/picture';

export function PicturePanel({sharing}:{sharing:boolean}){
  const scene=useSceneQuality();
  const prefs=usePicture();
  const rtx=useRtxStatus();
  const enabled=prefs.mode==='rtx';
  const info={
    idle:'播放视频后检测 NVIDIA RTX 支持情况。',
    loading:'正在初始化 RTX，暂用均衡画质。',
    active:'RTX '+rtx.level+' 档 · '+rtx.size+' · '+rtx.ms+' ms',
    overload:'处理超时，已切回均衡。可重新开启。',
    unsupported:'未检测到可用的 RTX 组件或驱动，已切回均衡。',
    size:'该片源尺寸不支持超分，已切回均衡。',
    failed:'当前片源无法使用 RTX，已切回均衡。',
    native:'当前视角无需放大，保留原画。',
    minified:'银幕正在缩小显示，已启用抗锯齿。'
  }[rtx.state];
  const low=useLowLoad();
  const [held,setHeld]=useState(false);
  const values=options(prefs);
  const bypass=sharing||low||(enabled && rtx.state==='native')||prefs.mode==='original';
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
    rtx:info,
    original:'保留片源原貌，不增加处理开销。',
    balanced:'轻度改善细节，适合电影和日常直播。',
    detail:'加强小字和轮廓，适合赛事与低分辨率直播。',
    custom:'调整会在本机保存，不影响其他观众。'
  })[prefs.mode];
  return <section className="rp-picture">
    <div className="picture-section">影院场景 <span data-scene-scale={scene.scale}>{Math.round(scene.scale*100)}%</span></div>
    <div className="rp-choice" role="group" aria-label="影院画质">
      {(Object.keys(sceneModes) as SceneMode[]).map(mode=>
        <button key={mode} type="button" aria-pressed={mode===scene.mode} data-scene={mode}
          onClick={()=>setSceneMode(mode)}>{sceneModes[mode]}</button>)}
    </div>
    <p role="status">{
      scene.state==='unsupported' ? '设备暂不支持独立渲染，已恢复原生精度。' :
      scene.state==='protected' ? '性能保护中，暂用原有渲染精度。' :
      scene.state==='limited' ? '已根据当前负载或窗口大小限制渲染精度。' :
      scene.mode==='smaa' ? scene.state==='loading' ? '正在加载 SMAA，暂用多重采样。' :
        'SMAA 实验 · 仅处理场景高对比边缘，部分细节可能变软。' :
      scene.mode==='performance' ? '降低场景精度，银幕和弹幕保持清晰。' :
      scene.mode==='balanced' ? '原生精度，沿用设备支持的多重采样。' :
      '视角稳定后自动提升至最高 '+(scene.mode==='fine'?'125%':'150%')+'，转动时恢复原生精度。'
    }</p>
    <div className="picture-section">银幕画质</div>
    <div className="rp-choice" aria-label="增强预设">
      {(Object.keys(pictureModes) as PictureMode[]).filter(mode=>mode!=='rtx').map(mode=>
        <button key={mode} type="button" aria-pressed={mode===prefs.mode} data-picture={mode}
          onClick={()=>savePicture({...prefs,mode})}>{pictureModes[mode]}</button>)}
    </div>
    <div className="picture-rtx" data-active={enabled}>
      <label className="rp-toggle"><span>RTX 视频超分 <small>AI</small></span>
        <input type="checkbox" data-picture="rtx" checked={enabled}
          onChange={e=>savePicture({...prefs,mode:e.currentTarget.checked?'rtx':'original'})}/>
      </label>
      {enabled && <label className="rp-toggle">智能性能保护
        <input type="checkbox" data-protect checked={prefs.protect!==false}
          onChange={e=>savePicture({...prefs,protect:e.currentTarget.checked})}/>
      </label>}
    </div>
    <p role="status" data-rtx={enabled?rtx.state:undefined}>{help}</p>
    {!enabled && <div className="picture-filters">
      <label className="rp-toggle">高质量缩放与抗锯齿
        <input type="checkbox" checked={values.scale} onChange={e=>adjust({scale:e.currentTarget.checked})}/>
      </label>
      {slider('sharpness','自适应锐化')}
      {slider('noise','压缩降噪')}
      {slider('deband','减少色带')}
    </div>}
    {enabled && <div className="picture-note">仅增强本机银幕。{prefs.protect!==false?'仅在放大时启用，负载升高自动降档，持续过载回到均衡。':'强制处理原生画面，GPU 开销较高。严重过载仍会暂停。'}</div>}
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
    <button type="button" className="rp-text" onClick={()=>{setSceneMode('balanced');savePicture({mode:'original',custom:presets.balanced})}}>
      <RotateCcw size={13}/>恢复默认
    </button>
  </section>;
}
