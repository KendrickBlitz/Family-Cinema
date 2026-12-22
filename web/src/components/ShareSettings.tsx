import {useSyncExternalStore} from 'react';
import {setLowLoad} from '../hooks/usePlaybackBudget';
import {screenPreferenceDefaults as defaults,setScreenPreferences,useScreenPreferences} from '../hooks/useScreenWatching';
import {
  bitrates,codecs,frameRates,getShareDefaults,resolutions,saveShareDefaults,shareDefaults,
  subscribeShareDefaults,type ShareDefaults,
} from '../utils/shareDefaults';

type Page='watch'|'cast'|'performance';
const watchOptions=[
  ['autoWatch','进房自动观看投屏'],['pauseVideo','后台暂停接收画面'],
  ['keepSound','后台保留投屏声音'],['resume','返回前台自动恢复观看'],
] as const;
const castOptions=[
  ['pausePreview','投屏时后台关闭本机预览'],['standby','无人观看 5 秒后暂停视频编码'],
] as const;

function resetPage(page:Page){
  if(page==='performance'){
    setScreenPreferences({background:defaults.background});
    setLowLoad(false);
    return;
  }
  if(page==='cast')saveShareDefaults(shareDefaults());
  const fields=page==='watch'?watchOptions:castOptions;
  setScreenPreferences(Object.fromEntries(fields.map(([key])=>[key,defaults[key]])));
}

function CastDefaults(){
  const prefs=useSyncExternalStore(subscribeShareDefaults,getShareDefaults,getShareDefaults);
  return <>
    <h3 className="ss-section">下次投屏</h3>
    <p className="ss-hint">更改画质不会中断当前投屏。开始前还可以按需调整。</p>
    <div className="rp-choice" role="group" aria-label="画面类型">
      {([['motion','游戏与赛事'],['detail','文字与文档']] as const).map(([contentHint,label])=>
        <button key={contentHint} type="button" aria-pressed={prefs.contentHint===contentHint}
          onClick={()=>saveShareDefaults({contentHint})}>{label}</button>)}
    </div>
    <label className="ss-row">分辨率
      <select value={prefs.resolution} onChange={e=>saveShareDefaults({resolution:e.target.value as ShareDefaults['resolution']})}>
        {resolutions.map(r=><option key={r}>{r}</option>)}
      </select>
    </label>
    <label className="ss-row">帧率
      <select value={prefs.fps} onChange={e=>saveShareDefaults({fps:Number(e.target.value) as ShareDefaults['fps']})}>
        {frameRates.map(f=><option key={f} value={f}>{f} fps</option>)}
      </select>
    </label>
    <label className="ss-row">码率上限
      <select value={prefs.maxBitrateKbps} onChange={e=>saveShareDefaults({maxBitrateKbps:Number(e.target.value)})}>
        {bitrates.map(b=><option key={b} value={b}>{b/1000} Mbps</option>)}
      </select>
    </label>
    <label className="ss-row">视频编码
      <select value={prefs.videoCodec} onChange={e=>saveShareDefaults({videoCodec:e.target.value as ShareDefaults['videoCodec']})}>
        {Object.entries(codecs).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select>
    </label>
    <p className="ss-hint">开播时检查设备和房间支持情况。所选编码不可用时自动切换到兼容编码。</p>
  </>;
}

export function ShareSettings({page}:{page:Page}){
  const prefs=useScreenPreferences();
  const toggles=page==='watch'?watchOptions:castOptions;
  return <>
    {page==='cast'&&<CastDefaults/>}
    {page==='performance'?<>
      <h3 className="ss-section">窗口状态</h3>
      <label className="ss-row">后台判定
        <select value={prefs.background} onChange={e=>setScreenPreferences({background:e.target.value as typeof prefs.background})}>
          <option value="covered">窗口不可见</option><option value="blur">失去焦点</option>
          <option value="minimized">仅最小化</option>
        </select>
      </label>
      <p className="ss-hint">持续约 1.5 秒后，按观看和投屏设置暂停接收画面或关闭本机预览。</p>
    </>:<>
      <h3 className="ss-section">{page==='watch'?'接收投屏':'发起端节能'}</h3>
      {toggles.map(([key,title])=><label key={key} className="rp-toggle">{title}
        <input type="checkbox" checked={prefs[key]} onChange={e=>setScreenPreferences({[key]:e.target.checked})}
          disabled={!prefs.pauseVideo&&(key==='keepSound'||key==='resume')}/>
      </label>)}
      <p className="ss-hint">{page==='watch'
        ?'只影响本机观看。可在「性能与网络」中调整后台判定。'
        :'节能选项即时生效。关闭本机预览后，其他观众仍可正常观看。'}</p>
    </>}
    <button className="ss-reset" type="button" onClick={()=>resetPage(page)}>
      {page==='performance'?'重置极端流畅模式与后台判定':'恢复本页默认设置'}
    </button>
  </>;
}
