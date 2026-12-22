import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Armchair, ChevronLeft, ChevronRight, ScanLine, X, Lightbulb, LightbulbOff,
  Bell, Eclipse, Activity, type LucideIcon,
} from 'lucide-react';
import { cinemaDistances, cinemaHeights, type CinemaView } from '../utils/cinemaView';
import type { TheaterCameraMode } from '../types';
import type { SettingsPage } from './PersonalSettings';
import './RoomPanels.css';

const titles = {
  voice: '语音通话',
  chat: '聊天', sfx: '道具与音效', seats: '座位', members: '房间成员',
  room: '房间', knocks: '敲门审核', advanced: '播放与诊断', quick: '快捷调整', leave: '退出放映厅',
};
export type RoomPage = keyof typeof titles;
type Volume = { value: number; change: (v: number) => void };
export interface RoomActions {
  volume: Volume;
  friends: Volume;
  mic: { active: boolean; armed: boolean; deafened: boolean; ptt: boolean; key: string; toggle: () => void; resume: () => void };
  comments: boolean;
  onComments: (enabled: boolean) => void;
  view: CinemaView;
  onView: (next: CinemaView) => void;
}
export function useRoomPanels(settings: (page?: SettingsPage) => void) {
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
  return { page, close, back, toggle, push, settings, nested: stack.length > 1 };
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
  nav: RoomNavigation; actions: RoomActions; host: boolean; children: ReactNode;
  cameraMode: TheaterCameraMode; changeCamera: (mode: TheaterCameraMode) => void;
  houseLightsOn: boolean; onToggleHouseLights: () => void; onLeaveRoom: () => void;
  quality: ReactNode; diagnostics: ReactNode; review: ReactNode; knockCount: number;
}
export function RoomPanels({ nav, actions, host, cameraMode, changeCamera, houseLightsOn, onToggleHouseLights,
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
      {page && page === 'advanced' && <small>仅本机</small>}
      {page === 'room' && <small>{host?'房主':'来宾'}</small>}
      <button type="button" onClick={nav.close} aria-label="收起侧栏"><X size={18}/></button>
    </div>
    {interactive && <div className="rp-choice" aria-label="房间互动">
      {(['chat','voice','sfx'] as const).map((key,i)=><button type="button" key={key} aria-pressed={page===key}
        onClick={()=>{if(page!==key) nav.toggle(key)}}>{['聊天','语音','道具'][i]}</button>)}
    </div>}
    <div className="rp-scroll" ref={scroll}>
      {page==='quick' && <>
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
        <hr/>
        <Level label="影片音量" volume={actions.volume}/>
        <Level label="好友音量" volume={actions.friends} max={1.5}/>
        <label className="rp-toggle">显示弹幕<input type="checkbox" checked={actions.comments} onChange={e=>actions.onComments(e.target.checked)}/></label>
        {lights}
        <hr/>
        {link('seats', Armchair,'换座 · 显示昵称')}
        <Row name="银幕画质" icon={ScanLine} hint="超分 · 锐化 · 降噪" onClick={()=>nav.settings('picture')}/>
        <Row name="HDR 与亮度" icon={Eclipse} onClick={()=>nav.settings('hdr')}/>
      </>}
      {page==='room' && <>
        {host && link('knocks', Bell, knockCount ? knockCount+' 人等待入场' : '暂无申请')}
        {lights}
        {link('seats',Armchair,'换座 · 显示昵称')}
        {link('advanced',Activity,'连接路径 · 播放统计与反馈')}
        <hr/>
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
