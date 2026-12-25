import {hiddenPaint,listenPaint,setHiddenPaint} from '../utils/avatarPreferences';
import {getMotion, listenMotion, motionDefaults, setMotion} from '../utils/animationSettings';
import {useState,useEffect,useMemo,useRef,useSyncExternalStore,type ComponentProps,type CSSProperties} from 'react';
import {Activity,Armchair,ArrowUpRight,Cast,Check,ChevronRight,
  Headphones,Mic,MonitorPlay,Package,Palette,ScreenShare,Settings2,SunMedium,UserRound,X} from 'lucide-react';
import {PicturePanel} from './PicturePanel';
import type {PaintDraft} from './FacePaintStudio';
import {AvatarSettings} from './LobbySettings';
import {VoicePreferences,type VoicePreferencesProps} from './VoiceSettingsDialog';
import {ShareSettings} from './ShareSettings';
import {LoadOption,PlaybackTools} from './PlaybackTools';
import {UpdateButton,type UpdateButtonProps} from './UpdateModal';
import {DanmakuPanel,NativeDanmakuSettings} from './DanmakuPanel';
import {Level} from './RoomPanels';
import {PlatformAccounts} from './PlatformLoginBar';
import './PersonalSettings.css';

const pages={
  picture:['银幕画质',MonitorPlay,'清晰度、视频超分与细节修复'],
  hdr:['HDR 与亮度',SunMedium,'显示模式、高光增强与亮度校准'],
  scene:['影院场景',Armchair,'场景精度、动态光照与放映效果'],
  audio:['播放与混音',Headphones,'你听到的影片、好友和道具声音'],
  microphone:['麦克风与发言',Mic,'好友听到的你的声音'],
  watch:['观看投屏',Cast,'接收画面与后台播放'],
  cast:['发起投屏',ScreenShare,'共享画面时使用的默认画质'],
  appearance:['外观与弹幕',Palette,'主队、人物、动效与弹幕显示'],
  accounts:['平台账号',UserRound,'管理本机登录与平台授权'],
  performance:['性能与网络',Activity,'资源占用、后台行为与连接诊断'],
  components:['组件与更新',Package,'桌面版本、视频组件与兼容性']
} as const;
export type SettingsPage=keyof typeof pages;
const groups: [string,SettingsPage[]][]=[
  ['观影',['picture','hdr','scene']],['声音',['audio','microphone']],
  ['投屏',['watch','cast']],['应用',['appearance','accounts','performance','components']]
];
type Volume=ComponentProps<typeof Level>['volume'];
type Switch={value:boolean;change:(value:boolean)=>void};
type Props={
  page:SettingsPage; onPage:(page:SettingsPage)=>void; close:()=>void;
  avatar:Omit<ComponentProps<typeof AvatarSettings>,"memory">; inRoom:boolean;
  animation:Switch; names:Switch; comments:Switch;
  live:ComponentProps<typeof NativeDanmakuSettings>['controls'];
  voice:VoicePreferencesProps['voice']; sharing:boolean;
  sound:{movie:Volume;second?:Volume;friends:Volume;sfx:Volume;spatial:Switch;surround:Switch;duck:Switch};
  update?:UpdateButtonProps; message:string|null; onDiagnostics?:()=>void;
  knocks:number; onReview:()=>void;
};
function Toggle({label,control,hint}:{label:string;control:Switch;hint?:string}){
  return <label className="ss-row"><span>{label}{hint&&<small>{hint}</small>}</span>
    <input type="checkbox" aria-label={label} checked={control.value} onChange={e=>control.change(e.target.checked)}/>
  </label>;
}
function Mix({sound,voice}:Pick<Props,'sound'|'voice'>){
  return <>
    <VoicePreferences page="audio" voice={voice} sharing={false}/>
    <h3 className="ss-section">本机混音</h3>
    <Level label="影片与投屏" volume={sound.movie}/>
    {sound.second&&<Level label="副路解说" volume={sound.second}/>}
    <Level label="好友语音" volume={sound.friends} max={1.5}/>
    <Level label="道具与音乐" volume={sound.sfx}/>
    <h3 className="ss-section">声场</h3>
    <Toggle label="空间语音" control={sound.spatial} hint={sound.spatial.value?'按好友的座位方向和距离播放':'普通语音，好友声音居中'}/>
    {sound.spatial.value&&<Level label="距离衰减" volume={{value:voice.settings.distance,change:distance=>voice.updateSettings({distance})}} max={1.5}/>}
    <Toggle label="影院环绕声" control={sound.surround} hint={sound.surround.value?'由影院周围的虚拟音箱播放':'影片与投屏使用立体声'}/>
    <Toggle label="有人说话时降低影片音量" control={sound.duck}/>
    <button className="ss-reset" onClick={()=>{
      sound.movie.change(.85);sound.second?.change(.9);sound.friends.change(1);sound.sfx.change(.35);
      sound.spatial.change(false);sound.surround.change(false);sound.duck.change(false);
      voice.updateSettings({output:'',distance:.75});
    }}>恢复播放与混音默认设置</button>
  </>;
}
function UpdateReporting(){
  const [enabled,setEnabled]=useState(()=>{try{return localStorage.getItem('syncstage.updateReports')==='yes'}catch{return false}});
  const [error,setError]=useState(false);
  return <Toggle label="分享更新结果" control={{value:enabled,change:value=>{
    try{localStorage.setItem('syncstage.updateReports',value?'yes':'no');setEnabled(value);setError(false)}
    catch{setError(true)}
  }}} hint={error?'未能保存，请检查本机存储。':'仅发送渠道、版本和成功或失败。不会附带账号、设备编号和日志。'}/>;
}

function AdvancedMotion({entry}:{entry:Switch}){
  const prefs=useSyncExternalStore(listenMotion,getMotion);
  return <details className="ss-motion">
    <summary>
      <span className="ss-eclipse" aria-hidden="true"/>
      <span>高级动画设置<small>主界面 · 进房与灯光 · 待机银幕</small></span>
      <ChevronRight size={16}/>
    </summary>
    <Toggle label="主界面背景" hint="SyncStage 字符与主队图案" control={{value:prefs.lobby,change:lobby=>setMotion({lobby})}}/>
    <Toggle label="进房与灯光动画" control={entry}/>
    <div className="ss-row"><span>待机银幕<small>{!prefs.standby?'固定海报':prefs.theme==='arc'?'RHRC · 柔和光环':prefs.theme==='resonance'?'光圈、穹顶与字符聚合':'双光轮、摆锤、光栅与光冠'}</small></span>
      <div className="rp-choice" role="group" aria-label="待机银幕">
        <button type="button" aria-pressed={!prefs.standby} onClick={()=>setMotion({standby:false})}>静态</button>
        <button type="button" aria-pressed={prefs.standby&&prefs.theme==='arc'} onClick={()=>setMotion({standby:true,theme:'arc'})}>弧光</button>
        <button type="button" aria-pressed={prefs.standby&&prefs.theme==='kinetic'} onClick={()=>setMotion({standby:true,theme:'kinetic'})}>光阵</button>
        <button type="button" aria-pressed={prefs.standby&&prefs.theme==='resonance'} onClick={()=>setMotion({standby:true,theme:'resonance'})}>共振</button>
      </div>
    </div>
    {prefs.standby&&<label className="ss-row">光影速度
      <select aria-label="光影速度" value={prefs.speed} onChange={e=>setMotion({speed:Number(e.target.value)})}>
        <option value={.65}>舒缓</option><option value={1}>标准</option><option value={1.35}>轻快</option>
      </select>
    </label>}
    <label className="rp-level">待机亮度
      <input type="range" aria-label="待机亮度" min="20" max="100" step="5" value={prefs.brightness}
        onChange={e=>setMotion({brightness:e.currentTarget.valueAsNumber})}/>
      <output>{prefs.brightness}%</output>
    </label>
    <p className="ss-hint">仅影响本机。场景性能档和极端流畅模式使用静态画面。「减弱闪光」开启时，共振和光阵改用柔和弧光。</p>
    <button type="button" className="ss-reset" onClick={()=>{entry.change(true);setMotion(motionDefaults)}}>恢复动画默认设置</button>
  </details>;
}
function SettingsContent(p:Props&Pick<ComponentProps<typeof AvatarSettings>,'memory'>){
  const {page,sharing,onPage}=p;
  const hidePaint=useSyncExternalStore(listenPaint,hiddenPaint,hiddenPaint);
  switch(page){
    case 'picture':case 'scene':case 'hdr':
      return <PicturePanel page={page} sharing={sharing} onComponents={()=>onPage('components')}/>;
    case 'microphone':return <VoicePreferences page={page} voice={p.voice} sharing={sharing}/>;
    case 'audio':return <Mix sound={p.sound} voice={p.voice}/>;
    case 'watch':case 'cast':return <ShareSettings page={page}/>;
    case 'appearance':return <>
      <AvatarSettings key={JSON.stringify([p.avatar.session.origin,p.avatar.session.viewer,p.avatar.session.sessionId,p.avatar.session.cached])}
        {...p.avatar} memory={p.memory}/>
      <Toggle label="头上显示昵称" control={p.names}/>
      <Toggle label="隐藏他人手绘" control={{value:hidePaint,change:setHiddenPaint}}
        hint="仅在本机隐藏好友头像和影院中他人的彩绘与涂鸦，恢复基础刘海。"/>
      <AdvancedMotion entry={p.animation}/>
      <h3 className="ss-section">弹幕</h3>
      <DanmakuPanel enabled={p.comments.value} onToggle={p.comments.change}/>
      {p.inRoom&&p.live.available&&<NativeDanmakuSettings controls={p.live}/>}
      <button className="ss-reset" onClick={()=>p.names.change(false)}>恢复昵称显示默认设置</button>
    </>;
    case 'accounts':return <PlatformAccounts/>;
    case 'performance':return <>
      <LoadOption/><ShareSettings page={page}/>
      <h3 className="ss-section">网络与诊断</h3>
      {p.onDiagnostics?<button className="ss-row" onClick={p.onDiagnostics}><Activity size={17}/>播放诊断与反馈<ArrowUpRight size={16}/></button>:
        <><p className="ss-hint">进入影院后，点击顶部网络状态查看连接路径、丢包和实时带宽。</p><PlaybackTools label="诊断与反馈"/></>}
      <p className="ss-hint">协助转发需要在对应房间单独允许。退出后授权失效。</p>
    </>;
    case 'components':return <>
      {p.update&&<div className="ss-row ss-update"><span>SyncStage 3D{!p.inRoom&&window.syncstageDesktop?.appVersion&&<small>v{window.syncstageDesktop.appVersion} · {{preview:'预览',pilot:'试点',stable:'正式'}[window.syncstageDesktop.updateChannel??'stable']}</small>}</span>
        <UpdateButton {...p.update}/></div>}
      {p.update&&window.syncstageDesktop?.reportUpdate&&<UpdateReporting/>}
      <PicturePanel page={page} sharing={sharing}/>
    </>;
  }
}

export function PersonalSettings(props:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const {page,onPage,avatar}=props;
  // Display names are not identities. Never transfer a draft across logins.
  const {origin,viewer,cached,sessionId}=avatar.session;
  const memory=useMemo<{current:PaintDraft|undefined}>(()=>({current:undefined}),[origin,viewer,cached,sessionId]);
  const prompt=useRef<HTMLDialogElement>(null);
  function close(){
    const draft=memory.current;
    if(draft&&draft.history[draft.index]!==draft.saved)prompt.current?.showModal();
    else props.close();
  }
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  const [title,,subtitle]=pages[page];
  return <dialog className="ss-settings" ref={dialog} aria-label="个人设置"
    style={{'--ss-team':avatar.team?.accentColor??'#76debc'} as CSSProperties}
    data-motion={props.animation.value} data-room={props.inRoom}
    onCancel={e=>{if(e.target===e.currentTarget){e.preventDefault();close()}}}
    onClick={e=>{if(e.target===e.currentTarget)close()}}>
    <dialog className="art-confirm" ref={prompt} aria-label="未应用的彩绘">
      <strong>彩绘草稿还没应用</strong>
      <p>关闭设置会丢弃草稿。可以返回「涂鸦」继续编辑。</p>
      <button type="button" onClick={()=>prompt.current?.close()}>保留并继续</button>
      <button type="button" onClick={()=>{prompt.current?.close();props.close()}}>丢弃并关闭</button>
    </dialog>
    <div className="ss-layout">
      <header className="ss-header"><Settings2 size={18}/><strong>个人设置</strong>
        {props.knocks>0&&<button className="ss-button" onClick={props.onReview}>有人敲门 · {props.knocks}</button>}
        <button className="ss-close" aria-label="关闭设置" onClick={close}><X size={18}/></button>
      </header>
      <nav className="ss-nav" aria-label="个人设置分类">{groups.map(([name,keys])=>
        <section key={name}><div>{name}</div>{keys.map(key=>{
          const [label,Icon]=pages[key];
          return <button type="button" key={key} data-page={key} aria-current={key===page?'page':undefined}
            onClick={()=>onPage(key)}><Icon size={16}/>{label}{key===page&&<ChevronRight size={14}/>}</button>
        })}</section>)}</nav>
      <label className="ss-small"><select aria-label="设置分类" value={page} onChange={e=>onPage(e.target.value as SettingsPage)}>
        {groups.map(([name,keys])=><optgroup key={name} label={name}>{keys.map(k=><option key={k} value={k}>{pages[k][0]}</option>)}</optgroup>)}
      </select></label>
      <section className="ss-main" aria-labelledby="ss-page-title">
        <div className="ss-page-title">
          <div><h2 id="ss-page-title">{title}</h2><p>{subtitle}</p></div>
          <span><Check size={12}/>{page==='appearance'&&props.inRoom?'造型同步至房间':
            page==='appearance'&&avatar.session.viewer?(avatar.session.blocked?'造型等待同步':'账号造型'):page==='hdr'?'当前屏幕':page==='cast'?'投屏偏好':'本机偏好'}</span>
        </div>
        <div key={page} className="ss-content" data-view={page}><SettingsContent {...props} memory={memory}/></div>
        {props.message&&<div className="ss-message" role="status">{props.message}</div>}
      </section>
    </div>
  </dialog>;
}
