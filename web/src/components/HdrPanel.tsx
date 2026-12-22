import {useEffect,useRef,useSyncExternalStore,useState} from 'react';
import {HdrCheck} from './HdrFirstLook';
import {adjustPicture,usePictureTrim,useIssue,useVisualCheck,confirmPicture,useAutomaticWhite,usePresentation,savePaperWhite,usePaperWhite,selectDisplay,saveEnhancement,useEnhancement,saveHdr,useHdrMode,useHdrStatus} from '../hooks/useHdr';
import {usePanelDisplay} from './VideoEquipment';
import {confirmHdrSource,sessionSnapshot,subscribeSession} from '../utils/hdrSession';
import {RotateCcw} from 'lucide-react';
import {displayCalibration,desktopHdrHint,outputFor,type HdrMode} from '../utils/hdrOutput';
import {calibrationFor} from '../utils/hdrSdrCurve';
import {hasHdrConsent,resetHdrManagement,saveHdrManagement,useHdrManagement,useHdrManagementStatus} from '../hooks/useHdrManagement';

const states={
  idle:'',waiting:'等待 HDR 片源或 SDR 高光增强。',starting:'正在开启 Windows HDR…',
  active:'系统已开启 HDR，离场时保留。',owned:'影院已开启 HDR，离场时自动恢复。',
  manual:'已保留手动设置，本次观影不再切换。',busy:'另一窗口正在管理 HDR，暂时跟随系统。',
  unavailable:'当前屏幕无法自动切换 HDR，暂时跟随系统。',
  failed:'未能确认 HDR 切换结果，请检查系统显示设置。',
  restoring:'正在恢复原有显示设置…',restored:'已恢复原有显示设置。',
};

export function HdrPanel(){
  const host=window.syncstageDesktop;
  const transport=useSyncExternalStore(subscribeSession,sessionSnapshot);
  const mode=useHdrMode(),status=useHdrStatus();
  const display=usePanelDisplay();
  const enhancement=useEnhancement();
  const paperWhite=usePaperWhite();
  const trim=usePictureTrim();
  const automatic=useAutomaticWhite(),check=useVisualCheck(),presenting=usePresentation();
  const issue=useIssue();
  const caps=displayCalibration(display);
  const [inspect,setInspect]=useState(false);
  const {managed,calibrate}=useHdrManagement();
  const {state,filmWhite}=useHdrManagementStatus();
  const controlled=!!host?.viewerHdr&&managed&&mode==='auto';
  const [prompt,setPrompt]=useState(false);
  const [settingsFailed,setSettingsFailed]=useState(false);
  const [restored,setRestored]=useState(false);
  const consentBox=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(prompt)consentBox.current?.scrollIntoView({block:'nearest'});
  },[prompt]);
  useEffect(()=>{
    if(state!=='restored'){setRestored(false);return}
    setRestored(true);
    const timer=window.setTimeout(()=>setRestored(false),4000);
    return ()=>window.clearTimeout(timer);
  },[state]);
  function choose(next:HdrMode|'manage'){
    setRestored(false);
    if(next==='manage'){
      if(!hasHdrConsent()){setPrompt(true);return}
      saveHdrManagement({managed:true});
    }else{
      saveHdrManagement({managed:false});
      saveHdr(next);
    }
    setPrompt(false);
  }
  const [trueHdr,setTrueHdr]=useState(false);
  useEffect(()=>{
    let active=true;
    setTrueHdr(false);
    if(mode==='auto'&&display?.active&&display.peak>=400&&host?.videoEngines)
      void import('../utils/hdrRtx').then(m=>active&&m.hasRtxHdr()).then(ok=>{if(active)setTrueHdr(ok)}).catch(()=>{});
    return ()=>{active=false};
  },[display,mode,host]);
  useEffect(()=>{if(display)selectDisplay(display.displayId??display.device,display.device,caps.autoWhite)},[display,caps.autoWhite]);
  const profile=outputFor(mode,display,matchMedia('(dynamic-range: high)').matches);
  const enabled=profile.hdr && !issue && check!=='gray';
  const fallback=check==='gray'||!!issue;
  const systemOn=display?.windowsHdr??display?.active;
  const panel=display?.panelHdr===true?'显示器已确认':display?.panelHdr===false?'显示器未开启':
    check==='good'?'你已确认观感':'显示器状态未确认';
  const reason=check==='gray'?'已记住这块屏幕的发灰反馈':issue==='unsupported'?'当前输出不支持 HDR':
    issue==='panel'?'显示器未开启 HDR':issue==='metadata'?'屏幕亮度参数异常':'HDR 输出未就绪';
  const desktopHint=desktopHdrHint(display);
  const calibrated=enhancement!=='off'&&calibrate;
  const white=calibrated?calibrationFor(profile,caps.sustained,Math.min(203,Math.round(paperWhite*(1+trim*.2)))).white:profile.white;
  const message=state==='restoring'||restored||state==='failed'||controlled?states[state]:'';
  const hint=mode==='system'?'由系统处理视频颜色。':mode==='sdr'?'影院将 HDR 片源转为 SDR，系统设置保持不变。':
    controlled&&state==='idle'?'播放 HDR 片源或增强 SDR 高光时自动开启，退房时恢复。':
    enabled&&profile.peak<=white&&enhancement!=='off'?'当前屏幕没有可用的高光余量，保留原片。':
    !enabled&&enhancement!=='off'?'需要 Windows HDR 和高级颜色输出，当前保留原片。':
    enabled?(enhancement==='off'?'普通视频保留 SDR。':'等待兼容的 SDR 画面。'):display?.active?'当前窗口使用 SDR 映射。':'当前为 SDR，遇到 HDR 片源自动映射。';
  return <>
    <div className="picture-section ss-section">HDR 输出 <span>{enabled?'HDR · '+Math.round(profile.peak)+' nit':'仅本机'}</span></div>
    <div className="rp-choice hdr-mode" role="group" aria-label="HDR 输出">
      <button type="button" aria-pressed={mode!=='auto'} onClick={()=>choose('sdr')}>关闭</button>
      <button type="button" aria-pressed={!controlled&&mode==='auto'} onClick={()=>choose('auto')}>跟随系统</button>
      <button type="button" disabled={!host?.viewerHdr} aria-pressed={controlled} aria-expanded={prompt}
        onClick={()=>choose('manage')}>智能管理</button>
    </div>
    {prompt&&<div ref={consentBox} role="group" aria-label="允许自动切换 HDR" className="hdr-consent">
      <strong>允许影院切换 Windows HDR？</strong>
      <p>记住此选择。播放 HDR 片源或使用 SDR 高光增强时，影院会开启当前屏幕的 HDR，可能短暂黑屏。暂停和短暂换片时保持开启，切回普通 SDR 约 6 秒、退房或停止管理时恢复。手动更改优先。</p>
      <div>
        <button type="button" onClick={()=>setPrompt(false)}>取消</button>
        <button type="button" onClick={()=>{setPrompt(false);saveHdrManagement({managed:true})}}>允许并开启</button>
      </div>
    </div>}
    {display&&<div className="hdr-signal">
      <strong>{systemOn?'Windows HDR 已开启 · '+panel:'Windows HDR 已关闭'}</strong>
      {fallback&&<div role="status">{reason}，影院使用 SDR。{systemOn&&'若桌面也发灰，请检查显示器的 HDR 模式。'}
        {(check==='gray'||issue==='output'||issue==='metadata'||issue==='panel')&&<button type="button" onClick={()=>{
          confirmPicture('pending');setInspect(false);
          window.dispatchEvent(new Event('syncstage-hdr-retry'));
        }}>重新尝试 HDR</button>}
      </div>}
      {!fallback&&presenting!=='none'&&<button type="button" onClick={()=>setInspect(!inspect)}>{inspect?'收起':'检查画面'}</button>}
      <details><summary>显示器检测</summary><dl>
        <dt>当前银幕</dt><dd>{presenting==='native'?'原生 HDR':presenting==='enhanced'?'SDR 高光增强':'SDR / 待机'}</dd>
        <dt>输出信号</dt><dd>{display.signal?.format||'未知'} · {display.signal?.bits||display.bits} 位 · {display.signal?.range==='full'?'完整范围':display.signal?.range==='limited'?'有限范围':'范围未知'}</dd>
        <dt>显示器声明峰值</dt><dd>{display.edid?.peak?Math.round(display.edid.peak)+' nit':'未提供'}</dd>
        <dt>系统校准峰值</dt><dd>{display.icc?.peak?Math.round(display.icc.peak)+' nit':'无校准数据'}</dd>
        <dt>{systemOn?'影院峰值':'参考峰值'} / 全屏上限</dt><dd>{caps.peak?Math.round(caps.peak):'—'} / {caps.sustained?Math.round(caps.sustained):'—'} nit</dd>
        {systemOn&&display.white!=null&&<><dt>Windows 普通白位</dt><dd>{Math.round(display.white)} nit</dd>
        <dt>环境 / 控件目标上限</dt><dd>80 / 140 nit</dd></>}
        <dt>显示器控制</dt><dd>{display.ddc?.supported?'DDC/CI · '+(display.ddc.mccs||'可用'):'未确认'}</dd>
      </dl>亮度为设备和系统报告的参考值。软件无法测量面板实际发光。</details>
    </div>}
    {!fallback&&presenting!=='none'&&(inspect||check==='pending')&&<HdrCheck/>}
    {!fallback&&!prompt&&message&&<div role="status" className="hdr-state" data-state={state}>{message}</div>}
    {!fallback&&!prompt&&!message&&!status&&<p role="status" className="ss-hint">{hint}</p>}
    {!fallback&&desktopHint&&
      <div className="picture-note">
        {desktopHint}
        {host?.openDisplaySettings&&!settingsFailed&&<button type="button" className="ml-1 text-sky-300"
          onClick={()=>void host.openDisplaySettings?.().catch(()=>setSettingsFailed(true))}>打开显示设置</button>}
      </div>}
    {host?.viewerDisplay&&mode==='auto'&&!fallback&&<>
      <div className="picture-section ss-section">SDR 高光增强 <span>按屏幕记忆 · 预览</span></div>
      <div className="rp-choice" role="group" aria-label="SDR 高光增强">
        {([['off','关闭'],['smart','智能'],['spline','柔和'],['bt2446a','鲜明']] as const).map(([id,label])=>
          <button key={id} type="button" aria-pressed={enhancement===id} onClick={()=>saveEnhancement(id)}>{label}</button>)}
      </div>
      {(trueHdr||enhancement==='rtx')&&<label className="rp-toggle">RTX 视频 HDR
        <input type="checkbox" checked={enhancement==='rtx'}
          onChange={e=>saveEnhancement(e.currentTarget.checked?'rtx':'smart')}/>
      </label>}
      {enhancement==='rtx'&&<div className="picture-note">在 NVIDIA App → 系统 → 视频中开启 HDR。未检测到增强时使用智能模式。
        <button type="button" className="ml-1 text-sky-300" onClick={()=>window.dispatchEvent(new Event('syncstage-driver-retry'))}>重新检测</button>
      </div>}
      {enhancement!=='off'&&<label className="rp-toggle hdr-white">
        <span>智能亮度校准
          <small>{enabled&&calibrate&&filmWhite!=null?'影片参考白 '+Math.round(filmWhite)+' nit':
            enabled&&calibrate?'目标参考白 '+Math.round(white)+' nit':
            enabled?'沿用系统参考白 '+Math.round(profile.white)+' nit':'仅调整影片，保留桌面亮度'}</small>
        </span>
        <input type="checkbox" aria-label="智能亮度校准" checked={calibrate}
          onChange={e=>saveHdrManagement({calibrate:e.currentTarget.checked})}/>
      </label>}
      {calibrated&&<div className="rp-choice" role="group" aria-label="影片亮度">
        <button type="button" aria-pressed={automatic} onClick={()=>savePaperWhite(0)}>自动</button>
        {([[100,'自然'],[140,'电影'],[203,'明亮']] as const).map(([value,name])=>
          <button key={value} type="button" title={name+' · 目标参考白 '+value+' nit'} aria-pressed={!automatic&&paperWhite===value}
            onClick={()=>savePaperWhite(value)}>{name}</button>)}
      </div>}
      {enhancement!=='off'&&enabled&&<p>仅增强本机 SDR 画面，原生 HDR 直通。
        {enhancement==='rtx'?'低分辨率画面优先尝试同一次处理完成 RTX 超分与 HDR，压力过高时保留空间重建。':'可搭配 RTX 超分或 Gaming SR。'}</p>}
    </>}
    {!fallback&&status&&<p className="ss-hint" role="status">{status}</p>}
    <details className="picture-advanced" open={mode==='system'||!!transport.confirm}>
      <summary>高级颜色处理<span>{mode==='system'?'系统处理':'影院处理'}</span></summary>
      <label className="rp-toggle">系统处理
        <input type="checkbox" checked={mode==='system'} onChange={e=>choose(e.currentTarget.checked?'system':'sdr')}/>
      </label>
      <p className="ss-hint">交给系统处理颜色时，影院会停止管理 HDR 和增强高光。</p>
      {transport.confirm&&<label className="rp-toggle">实验 · 本次片源为 HDR
        <input type="checkbox" checked={transport.source} onChange={e=>confirmHdrSource(e.currentTarget.checked)}/>
      </label>}
      {transport.tx&&<div>发送 · {transport.tx}</div>}
      {transport.rx&&<div>接收 · {transport.rx} · {status||'等待显示确认'}</div>}
    </details>
    <button type="button" className="rp-text ss-reset" onClick={()=>{
      setPrompt(false);resetHdrManagement();saveHdr('auto');saveEnhancement('off');savePaperWhite(0);adjustPicture(0);
    }}><RotateCcw size={13}/>恢复 HDR 默认设置</button>
  </>;
}
