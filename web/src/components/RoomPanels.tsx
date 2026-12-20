import { useScreenPreferences, setScreenPreferences } from '../hooks/useScreenWatching';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Armchair, Captions, ChevronLeft, ChevronRight, Headphones, Mic, Monitor, Shield,
  Activity, X, Lightbulb, LightbulbOff, Users, Bell, Eclipse, type LucideIcon,
} from 'lucide-react';
import { cinemaDistances, cinemaHeights, type CinemaView } from '../utils/cinemaView';
import type { TheaterCameraMode } from '../types';
import { PicturePanel } from './PicturePanel';
import { ScanLine } from 'lucide-react';
import { ScreenLightPanel } from './ScreenLightPanel';
import { LoadOption } from './PlaybackTools';
import './RoomPanels.css';

const titles = {
  settings: '设置', video: '画面与影院', audio: '声音与混音', voice: '语音通话', light: '银幕光照', picture: '画面增强',
  chat: '聊天', sfx: '道具与音效', seats: '座位与主队', members: '房间成员', danmaku: '弹幕',
  room: '房间管理', knocks: '敲门审核', advanced: '播放与诊断', quick: '快捷调整', leave: '退出放映厅',
};
export type RoomPage = keyof typeof titles;
type Volume = { value: number; change: (v: number) => void };
export interface RoomActions {
  volume: Volume;
  friends: Volume;
  mic: { active: boolean; armed: boolean; deafened: boolean; ptt: boolean; key: string; toggle: () => void; resume: () => void };
  onVoiceSettings: () => void;
  animation: boolean;
  onAnimation: (enabled: boolean) => void;
  comments: boolean;
  onComments: (enabled: boolean) => void;
  view: CinemaView;
  onView: (next: CinemaView) => void;
}
export function useRoomPanels() {
  const [stack, setStack] = useState<RoomPage[]>([]);
  const page = stack.at(-1);
  const close = () => setStack([]);
  const back = () => setStack(old => old.slice(0,-1));
  const toggle = (next: RoomPage) => setStack(old => old.at(-1) === next ? [] : [next]);
  const push = (next: RoomPage) => setStack(old => [...old,next]);
  useEffect(() => {
    if (!page) return;
    const dismiss = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== 'Escape' || document.querySelector('dialog[open], [data-room-modal]')) return;
      e.preventDefault();
      back();
    };
    document.addEventListener('keydown', dismiss);
    const dismissOnStage = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.matches('.room-stage-main canvas') &&
          !document.querySelector('dialog[open], [data-room-modal]')) close();
    };
    document.addEventListener('pointerdown', dismissOnStage);
    return () => {
      document.removeEventListener('keydown', dismiss);
      document.removeEventListener('pointerdown', dismissOnStage);
    };
  }, [page]);
  return { page, close, back, toggle, push, nested: stack.length > 1 };
}
export type RoomNavigation = ReturnType<typeof useRoomPanels>;

function Row({ icon: Icon, name, hint, onClick }: {
  icon: LucideIcon; name: string; hint?: string; onClick: () => void;
}) {
  return <button type="button" className="rp-link" onClick={onClick}>
    <Icon size={18}/><span>{name}{hint && <small>{hint}</small>}</span><ChevronRight size={15}/>
  </button>;
}

export function Level({label, volume, max = 1}: {label:string; volume:Volume; max?: number}) {
  return <label className="rp-level">{label}
    <input aria-label={label} type="range" min="0" max={max} step=".01" value={volume.value}
      onChange={e => volume.change(e.currentTarget.valueAsNumber)}/>
    <output>{Math.round(100*volume.value)}%</output>
  </label>;
}
const cameras: [TheaterCameraMode, string][] = [
  ['seat','座位'], ['cinema','沉浸观影'], ['focus','贴屏'], ['overview','选座'], ['audience','观众席正面']
];

interface Props {
  nav: RoomNavigation; sharing:boolean; actions: RoomActions; host: boolean; children: ReactNode;
  cameraMode: TheaterCameraMode; changeCamera: (mode: TheaterCameraMode) => void;
  houseLightsOn: boolean; onToggleHouseLights: () => void; onLeaveRoom: () => void;
  quality: ReactNode; diagnostics: ReactNode; review: ReactNode; knockCount: number;
}
export function RoomPanels({ nav, sharing, actions, host, cameraMode, changeCamera, houseLightsOn, onToggleHouseLights,
  children, quality, diagnostics, review, knockCount, onLeaveRoom }: Props) {
  const {page,push} = nav;
  const {view,onView} = actions;
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!page || !scroll.current) return;
    scroll.current.scrollTop = 0;
    const animation = scroll.current.animate?.([{opacity:.45, transform:'translateX(5px)'},{opacity:1, transform:'none'}],
      {duration:window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 145, easing:'ease-out'});
    return () => animation?.cancel();
  },[page]);
  const link = (key:RoomPage, icon:LucideIcon, hint?:string) =>
    <Row name={titles[key]} icon={icon} hint={hint} onClick={()=>push(key)}/>;
  const lights = <button type="button" className="rp-action" aria-pressed={houseLightsOn} onClick={onToggleHouseLights}>
    {houseLightsOn ? <LightbulbOff size={16}/> : <Lightbulb size={16}/>}{houseLightsOn ? '关灯' : '开灯'} · 全房
  </button>;
  const interactive = page === 'chat' || page === 'voice' || page === 'sfx';
  return <aside id="room-side-panel" className="rp-sheet" aria-label={page ? titles[page] : '房间侧栏'} hidden={!page}>
    <div className="rp-heading">
      {nav.nested && <button type="button" onClick={nav.back} aria-label="返回"><ChevronLeft size={19}/></button>}
      <h2>{page && titles[page]}</h2>
      {page && ['audio','light','picture','danmaku','advanced'].includes(page) && <small>仅本机</small>}
      {page === 'room' && <small>全房同步</small>}
      <button type="button" onClick={nav.close} aria-label="收起侧栏"><X size={18}/></button>
    </div>
    {interactive && <div className="rp-choice" aria-label="房间互动">
      {(['chat','voice','sfx'] as const).map((key,i)=><button type="button" key={key} aria-pressed={page===key}
        onClick={()=>{if(page!==key) nav.toggle(key)}}>{['聊天','语音','道具'][i]}</button>)}
    </div>}
    <div className="rp-scroll" ref={scroll}>
      {page==='settings' && <>
        {link('video', Monitor,'画质与线路 · 视角 · 银幕光照')}
        {link('audio', Headphones,'影片 · 好友 · 空间语音')}
        <Row icon={Mic} name="麦克风" hint="设备 · 降噪 · 按键说话" onClick={actions.onVoiceSettings}/>
        {link('danmaku', Captions,'显示范围 · 密度 · 速度')}
        {link('seats', Armchair,'选座 · 昵称 · 主队')}
        <hr/>
        {host && link('room', Shield,'入场审核 · 投屏权限 · 道具')}
        {link('advanced', Activity,'统计 · 故障恢复 · 反馈')}
      </>}
      {(page==='quick' || page==='video') && <>
        <h3>观影视角 <small>仅本机</small></h3>
        <div className="rp-choice rp-cameras">
          {cameras.map(([mode,title])=><button type="button" key={mode} aria-pressed={cameraMode===mode}
            onClick={()=>{changeCamera(mode); if(mode==='overview' || mode==='focus') nav.close()}}>{title}</button>)}
        </div>
        {cameraMode==='cinema' && <>
          <div className="rp-choice"><span>距离</span>{cinemaDistances.map(distance =>
            <button type="button" key={distance} aria-pressed={view.distance===distance} onClick={()=>onView({...view,distance})}>{distance}</button>)}</div>
          <div className="rp-choice"><span>高度</span>{cinemaHeights.map(height =>
            <button type="button" key={height} aria-pressed={view.height===height} onClick={()=>onView({...view,height})}>{height}</button>)}</div>
        </>}
        {quality}
        {page==='quick' ? <>
          <hr/><Level label="影片音量" volume={actions.volume}/><Level label="好友音量" volume={actions.friends} max={1.5}/>
          <label className="rp-toggle">显示弹幕<input type="checkbox" checked={actions.comments} onChange={e=>actions.onComments(e.target.checked)}/></label>
          {lights}
        </> : <>
          <hr/><LoadOption/><ScreenOptions/>
          <label className="rp-toggle">进房与灯光动画<input type="checkbox" checked={actions.animation} onChange={e=>actions.onAnimation(e.target.checked)}/></label>
        </>}
        {link('picture',ScanLine,'缩放 · 锐化 · 降噪 · 去色带')}
        {link('light',Eclipse)}
      </>}
      {page==='picture' && <PicturePanel sharing={sharing}/>}
      {page==='light' && <ScreenLightPanel/>}
      {page==='room' && host && <>
        {lights}{link('knocks', Bell, knockCount ? knockCount+' 人等待入场' : '暂无申请')}
        {link('members',Users,'管理投屏权限 · 移出成员')}
      </>}
      {page==='knocks' && host && review}
      {page==='advanced' && <div className="rp-diagnostics">{diagnostics}</div>}
      {page==='leave' && <div className="rp-leave">
        <p>{host ? '确定退出放映厅？最后一位房主退出后，所有来宾将自动返回大厅。' : '确定退出放映厅？下次加入需要重新审核。'}</p>
        <button type="button" className="rp-action" onClick={nav.back}>留在房间</button>
        <button type="button" className="rp-action text-rose-300" onClick={onLeaveRoom}>确认退出</button>
      </div>}
      {children}
    </div>
  </aside>;
}

function ScreenOptions() {
  const prefs = useScreenPreferences();
  return <>
    <h3>投屏与性能 <small>仅本机</small></h3>
    {([['autoWatch','进房自动观看投屏'],['pauseVideo','后台暂停接收画面'],
      ['keepSound','后台保留投屏声音'],['resume','返回前台自动恢复观看'],
      ['pausePreview','投屏时后台关闭本机预览'],['standby','无人观看 5 秒后暂停视频编码']] as const)
      .map(([key, title]) => <label key={key} className="rp-toggle">{title}
        <input type="checkbox" checked={prefs[key]} onChange={e => setScreenPreferences({[key]:e.target.checked})}
          disabled={!prefs.pauseVideo && (key === 'keepSound' || key === 'resume')} />
      </label>)}
    <label className="rp-toggle">后台判定
      <select value={prefs.background} onChange={e => setScreenPreferences({background:e.target.value as typeof prefs.background})}>
        <option value="covered">窗口不可见</option><option value="blur">失去焦点</option>
        <option value="minimized">仅最小化</option>
      </select>
    </label>
  </>;
}
