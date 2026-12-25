import {ReceiverCard,type Receiver} from './ScreenReceiver';
import {usePanelTransition} from '../hooks/usePanelTransition';
import {bindGazeRange} from '../utils/spatialAim';
import {aimPage,defaultInertia,lookResponses,type LookResponse} from '../utils/seatLook';
import type {LookTarget} from '../utils/hallFixtures';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  Armchair, RotateCcw, View, Headphones, ChevronLeft, ChevronRight, ScanLine, X, Lightbulb, LightbulbOff,
  Bell, Eclipse, Activity, Clapperboard, MonitorUp, Smile, Users, MessageCircle, Settings2, Maximize, Mic, type LucideIcon,
} from 'lucide-react';
import { cinemaDistances, cinemaHeights, type CinemaView } from '../utils/cinemaView';
import type { TheaterCameraMode } from '../types';
import type { SettingsPage } from './PersonalSettings';
import './RoomPanels.css';

// Keep small option lists on the same surface. The native summary also
// supports keyboard navigation and does not open an OS picker.
export function PanelChoice({label,value,options,change,disabled}:{
  label:string;value:string;options:{value:string;label:string}[];change:(value:string)=>void;disabled?:boolean;
}){
  const current=options.find(option=>option.value===value);
  return <details className="sc-options">
    <summary>{label}<span>{current?.label??'选择'}</span><ChevronRight size={14}/></summary>
    <div role="group" aria-label={label}>
      {options.map(option=><button type="button" key={option.value} disabled={disabled}
        aria-pressed={value===option.value} onClick={e=>{
          const list=e.currentTarget.closest('details');
          if(list){
            list.open=false;
            if(!list.closest('[data-free-look]'))list.querySelector('summary')?.focus({preventScroll:true});
          }
          change(option.value);
        }}>{option.label}</button>)}
    </div>
  </details>;
}

const titles = {
  voice: '语音通话',media:'选流与影库',picture:'银幕画质',
  chat: '聊天', sfx: '道具与音效', seats: '座位', members: '房间成员',
  room: '房间', knocks: '敲门审核', advanced: '播放与诊断', mix:'播放与混音', views:'观影视角', quick: '控制中心', share:'投屏', leave: '退出放映厅',
};
export type RoomPage = keyof typeof titles;
type Volume = { value: number; change: (v: number) => void };
export interface RoomActions {
  seat:{armControls:React.RefObject<HTMLDivElement>;number:number;height:number;closeUp:boolean;setCloseUp:(next:boolean)=>void;adjust:(value:number)=>void;inspect:(target:LookTarget)=>void};
  volume: Volume;
  friends: Volume;
  secondary?:Volume;
  mouseLook:{value:boolean;inertia:number;setInertia:(value:number)=>void;sensitivity:number;setSensitivity:(value:number)=>void;response:LookResponse;setResponse:(mode:LookResponse)=>void;change:(enabled:boolean)=>void;useG:boolean};
  spatial:{value:boolean;change:(enabled:boolean)=>void};
  mic: { active: boolean; armed: boolean; muted:boolean; deafened: boolean; ptt: boolean; key: string; toggle: () => void; resume: () => void };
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
  const replace = (next: RoomPage) => setStack(old => [...old.slice(0,-1),next]);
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
          !aimPage(page)&&!document.querySelector('dialog[open], [data-room-modal]')) close();
    };
    document.addEventListener('pointerdown', dismissOnStage);
    return () => {
      document.removeEventListener('keydown', dismiss);
      document.removeEventListener('pointerdown', dismissOnStage);
    };
  }, [page]);
  return { page, close, back, toggle, push, replace, settings, depth:stack.length, nested: stack.length > 1 };
}
export type RoomNavigation = ReturnType<typeof useRoomPanels>;

function Row({ icon: Icon, name, hint, onClick, cursor }: {
  icon: LucideIcon; name: string; hint?: string; cursor?:boolean; onClick: () => void;
}) {
  return <button type="button" className="rp-link" data-cursor={cursor} onClick={onClick}>
    <Icon size={18}/><span>{name}{hint && <small>{hint}</small>}</span><ChevronRight size={15}/>
  </button>;
}

function useGazeRange(change:(value:number)=>void,scale=1,format?:(v:number)=>string){
  const ref=useRef<HTMLInputElement>(null);
  useLayoutEffect(()=>{
    if(ref.current)return bindGazeRange(ref.current,change,scale,format);
  });
  return ref;
}
export function VolumeRail({label,volume,max=1,step=.01,format}:{label:string;volume:Volume;max?:number;step?:number;format?:(value:number)=>string}){
  const ref=useGazeRange(volume.change,100,format);
  const pressX=useRef(0);
  const percent=Math.min(100,Math.max(0,volume.value/max*100));
  return <span className="sc-volume">
    <input ref={ref} aria-label={label} type="range" min="0" max={max} step={step} value={volume.value}
      aria-valuetext={format?format(volume.value):Math.round(volume.value*100)+'%'}
      onPointerDown={e=>{pressX.current=e.clientX;delete e.currentTarget.dataset.scrubbing}}
      onPointerMove={e=>{
        if(e.buttons===1&&Math.abs(e.clientX-pressX.current)>2&&!e.currentTarget.dataset.scrubbing)
          e.currentTarget.dataset.scrubbing='true';
      }}
      onChange={e=>volume.change(e.currentTarget.valueAsNumber)}/>
    <span className="sc-line" aria-hidden="true"><i style={{width:percent+'%'}}/></span>
  </span>;
}
export function Level({label, volume, max = 1}: {label:string; volume:Volume; max?: number}) {
  return <label className="rp-level">{label}
    <VolumeRail label={label} volume={volume} max={max}/>
    <output>{Math.round(100*volume.value)}%</output>
  </label>;
}
const cameras: [TheaterCameraMode, string][] = [
  ['seat','座位'], ['cinema','沉浸观影'], ['focus','贴屏'], ['overview','选座'], ['audience','观众席正面']
];

interface Props {
  receiver?: Receiver;
  nav: RoomNavigation; actions: RoomActions; host: boolean; children: ReactNode;
  cameraMode: TheaterCameraMode; changeCamera: (mode: TheaterCameraMode) => void;
  houseLightsOn: boolean; onToggleHouseLights: () => void; onLeaveRoom: () => void;
  quickTools:{select?:()=>void;share?:()=>void;sharing:boolean;fullscreen:boolean;toggleFullscreen:()=>void;noMedia:boolean};
  noticeOptions:import('../utils/cinemaNotices').NoticeOptions;
  quality: ReactNode; diagnostics: ReactNode; review: ReactNode; knockCount: number;
}
export function ScreenShareEntry({tools,explain}:{
  tools:Pick<Props['quickTools'],'share'|'sharing'|'noMedia'>;explain?:()=>void;
}){
  if(!explain)return tools.share?null:<div className="sc-share-info">
    <MonitorUp aria-hidden="true"/>
    {tools.noMedia?<><h3>此房间未接入音视频服务</h3><p>在支持语音和投屏的房间里，房主和获授权的成员可以分享窗口或整个屏幕。</p></>:
        <><h3>需要房主授权</h3><p>请房主在成员列表中为你开启投屏权限。授权后可以在这里选择窗口或屏幕。</p></>}
  </div>;
  return <button className="sc-share"
    onClick={tools.share??explain}>
    <MonitorUp/>{tools.sharing?'投屏导播':'投屏'}
    {!tools.share&&<small>{tools.noMedia?'本房未接入':'需房主授权'}</small>}
  </button>;
}

function LookSlider({id,label,value,min,max,reset,change}:{
  id:string;label:string;value:number;min:number;max:number;reset:number;change:(value:number)=>void;
}){
  const ref=useGazeRange(change);
  return <div className="rp-level sc-sensitivity">
    <label htmlFor={id}>{label}</label>
    <input ref={ref} id={id} aria-label={'环视'+label} type="range" min={min} max={max} step="5" value={value}
      onChange={e=>change(e.currentTarget.valueAsNumber)}/>
    <output>{value}%</output>
    <button type="button" aria-label={'重置环视'+label} title={'重置为 '+reset+'%'} onClick={()=>change(reset)}><RotateCcw size={15}/></button>
  </div>;
}

export function RoomPanels({ nav, actions, receiver, host, cameraMode, changeCamera, houseLightsOn, onToggleHouseLights,
  children, quickTools, quality, diagnostics, review, knockCount, noticeOptions, onLeaveRoom }: Props) {
  const {page,push} = nav;
  const {preferences,change,hideSocial}=noticeOptions;
  const waiting=host&&!hideSocial?knockCount:0;
  const {view,onView} = actions;
  const {sheet,scroll,capture,onScroll}=usePanelTransition(page,nav.depth);
  const link = (key:RoomPage, icon:LucideIcon, hint?:string) =>
    <Row name={titles[key]} icon={icon} hint={hint} onClick={()=>push(key)}/>;
  const lights = <button type="button" className="rp-action" aria-pressed={houseLightsOn} onClick={onToggleHouseLights}>
    {houseLightsOn ? <LightbulbOff size={16}/> : <Lightbulb size={16}/>}{houseLightsOn ? '关灯' : '开灯'} · 全房
  </button>;
  const seat=actions.seat;
  const mainVolume=receiver?'投屏音量':'影片音量';
  const height=<div className="rp-choice" role="group" aria-label="本机座椅眼高">
    <span>眼高</span>{([[-.025,'低'],[0,'标准'],[.06,'高']] as const).map(([value,label])=>
      <button type="button" key={value} aria-pressed={seat.height===value} onClick={()=>seat.adjust(value)}>{label}</button>)}
  </div>;
  const interactive = page === 'chat' || page === 'voice' || page === 'sfx';
  return <>
  <div ref={seat.armControls} className="sc-arm-panel sc-glass" role="group" aria-label="座椅控制">
    <div className="sc-arm-head">
      <span className="sc-seat-id"><Armchair size={17}/>{String(seat.number).padStart(2,'0')} 号座</span>
      {lights}
    </div>
    {height}
    <Level label={mainVolume} volume={actions.volume}/>
    <div className="sc-grid sc-arm-actions">
      <button type="button" onClick={()=>nav.toggle('views')}><View/>观影视角</button>
      <button type="button" onClick={()=>seat.inspect('screen')}><ScanLine/>回到银幕</button>
    </div>
  </div>
  <aside ref={sheet} onClickCapture={capture} id="room-side-panel" className="rp-sheet" data-center={aimPage(page)} data-page={page} aria-label={page ? titles[page] : '房间侧栏'} hidden={!page}>
    <div className="rp-heading">
      {nav.nested && <button type="button" onClick={nav.back} aria-label="返回"><ChevronLeft size={19}/></button>}
      <h2>{page && titles[page]}</h2>
      <small className="sc-aim-close">右键收起</small>
      {page==='quick'&&<button type="button" className="sc-seat-id" aria-label="选择座位" onClick={()=>push('seats')}>
        <Armchair size={15}/>{seat.number?String(seat.number).padStart(2,'0')+' 号座':'选座'}<ChevronRight size={13}/>
      </button>}
      {page && page === 'advanced' && <small>仅本机</small>}
      {page === 'room' && <small>{host?'房主':'来宾'}</small>}
      <button type="button" onClick={nav.close} aria-label="收起侧栏"><X size={18}/></button>
    </div>
    {interactive && <div className="rp-choice" aria-label="房间互动">
      {(['chat','voice','sfx'] as const).map((key,i)=><button type="button" key={key} aria-pressed={page===key}
        onClick={()=>{if(page!==key) nav.replace(key)}}>{['聊天','语音','道具'][i]}</button>)}
    </div>}
    <div className="rp-scroll" ref={scroll} onScroll={onScroll}>
      {page==='quick'&&<>
        <div className="sc-onstage"><button onClick={()=>push('views')}><View/>{cameras.find(([mode])=>mode===cameraMode)?.[1]}<ChevronRight/></button>{lights}</div>
        {receiver?<ReceiverCard key={receiver.owner} receiver={receiver}>
          <Level label={mainVolume} volume={actions.volume}/>
        </ReceiverCard>:<Level label={mainVolume} volume={actions.volume}/>}
        <div className="sc-grid sc-launch">
        <button onClick={()=>push('mix')}><Headphones/>播放与混音</button>
        {quickTools.select&&<button onClick={quickTools.select}><Clapperboard/>选流与影库</button>}
        <ScreenShareEntry tools={quickTools} explain={()=>push('share')}/>
        <button aria-pressed={actions.comments} onClick={()=>actions.onComments(!actions.comments)}><MessageCircle/>{actions.comments?'弹幕已开':'弹幕已关'}</button>
        <button onClick={()=>push('sfx')}><Smile/>道具与音效</button>
        <button onClick={()=>push('room')} aria-label={waiting?'房间管理，'+waiting+' 人等待入场':undefined}>
          <Users/>房间管理{waiting>0&&<span className="cn-waiting" aria-hidden="true">{waiting>99?'99+':waiting}</span>}
        </button>
        <button onClick={()=>push('picture')}><ScanLine/>银幕画质</button>
        <button onClick={()=>push('chat')}><MessageCircle/>房内聊天</button>
        {!quickTools.noMedia&&<button onClick={()=>push('voice')}><Mic/>语音通话</button>}
        <button onClick={quickTools.toggleFullscreen}><Maximize/>{quickTools.fullscreen?'退出全屏':'全屏'}</button>
        <button data-cursor onClick={()=>nav.settings()}><Settings2/>个人设置</button>
      </div></>}
      {page==='quick'&&quality}
      {page==='share'&&<ScreenShareEntry tools={quickTools}/>}
      {page==='views' && <>
        <div className="rp-choice rp-cameras">
          {cameras.map(([mode,title])=><button type="button" key={mode} aria-pressed={cameraMode===mode}
            onClick={()=>{
              if(mode==='overview'){push('seats');return}
              changeCamera(mode);
              if(mode==='focus')nav.close();
            }}>{title}</button>)}
        </div>
        {cameraMode==='audience'&&!!seat.number&&<>
          <button type="button" className="rp-action" onClick={()=>{seat.setCloseUp(!seat.closeUp);nav.close()}}>
            <ScanLine size={16}/>{seat.closeUp?'看全场':'近看自己'}
          </button>
          <p className="sc-pose-hint">拖动画面空白处查看转头动作，同厅观众也能看到你的转向。</p>
        </>}
        {cameraMode==='cinema' && <>
          <div className="rp-choice"><span>距离</span>{cinemaDistances.map(distance =>
            <button type="button" key={distance} aria-pressed={view.distance===distance} onClick={()=>onView({...view,distance})}>{distance}</button>)}</div>
          <div className="rp-choice"><span>高度</span>{cinemaHeights.map(height =>
            <button type="button" key={height} aria-pressed={view.height===height} onClick={()=>onView({...view,height})}>{height}</button>)}</div>
        </>}
        {cameraMode==='seat'&&<>
          {height}
          <div className="sc-grid sc-inspect">
            {!!seat.number&&<button onClick={()=>seat.inspect('arm')}><Armchair/>看向右扶手</button>}
            <button onClick={()=>seat.inspect('screen')}><ScanLine/>视角回正</button>
          </div>
        </>}
        {cameraMode==='seat'&&<label className="rp-toggle">
          <span>鼠标环视<small className="block">{actions.mouseLook.value
            ? actions.mouseLook.useG?'G 切换 · Esc 显示光标':'点击银幕环视 · Esc 显示光标'
            :'按住左键拖动视角'}</small></span>
          <input type="checkbox" aria-label="鼠标环视" checked={actions.mouseLook.value}
            onChange={e=>actions.mouseLook.change(e.currentTarget.checked)}/>
        </label>}
        {cameraMode==='seat'&&actions.mouseLook.value&&<>
        <LookSlider id="look-sensitivity" label="灵敏度" min={25} max={200} reset={100}
          value={actions.mouseLook.sensitivity} change={actions.mouseLook.setSensitivity}/>
        <div className="rp-choice" role="group" aria-label="环视响应">
          <span>环视响应</span>
          {lookResponses.map(mode=><button key={mode} type="button"
            aria-pressed={actions.mouseLook.response===mode}
            onClick={()=>actions.mouseLook.setResponse(mode)}>{mode}</button>)}
        </div>
        {actions.mouseLook.response==='柔和'&&<LookSlider id="look-inertia" label="惯性" min={0} max={100} reset={defaultInertia}
          value={actions.mouseLook.inertia} change={actions.mouseLook.setInertia}/>}
        <small className="sc-mouse-note">{actions.mouseLook.response==='柔和'?'惯性越低越跟手，越高起停越舒缓':
          actions.mouseLook.response==='直接'?'直接采用鼠标位移':'自动过滤细微的往返抖动'}</small>
        </>}
        {link('seats', Armchair,'换座 · 显示昵称')}
      </>}
      {page==='mix'&&<>
        <Level label={mainVolume} volume={actions.volume}/>
        {actions.secondary&&<Level label="副路解说" volume={actions.secondary}/>}
        {!quickTools.noMedia&&<>
          <Level label="好友音量" volume={actions.friends} max={1.5}/>
          <label className="rp-toggle">空间语音<input type="checkbox" checked={actions.spatial.value} onChange={e=>actions.spatial.change(e.target.checked)}/></label>
        </>}
        <Row cursor name="更多声音设置" icon={Settings2} onClick={()=>nav.settings('audio')}/>
      </>}
      {page==='quick'&&<>
        <Row cursor name="HDR 与亮度" icon={Eclipse} onClick={()=>nav.settings('hdr')}/>
      </>}
      {page==='room' && <>
        {host && link('knocks', Bell, knockCount ? knockCount+' 人等待入场' : '暂无申请')}
        {lights}
        {link('seats',Armchair,'换座 · 显示昵称')}
        {link('advanced',Activity,'连接路径 · 播放统计与反馈')}
        <hr/>
        <h3>影院提醒 · 本机</h3>
        <label className="rp-toggle"><span>观影隐私模式<small className="block">隐藏社交提醒和角标，投屏时自动隐藏</small></span>
          <input type="checkbox" checked={preferences.privateMode}
            onChange={e=>change({...preferences,privateMode:e.target.checked})}/></label>
        {host&&<label className="rp-toggle"><span>敲门提示音<small className="block">{hideSocial?'当前已暂停':'每 10 秒最多一次'}</small></span>
          <input type="checkbox" checked={preferences.bell}
            onChange={e=>change({...preferences,bell:e.target.checked})}/></label>}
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
      {page==='seats'&&<button type="button" className="rp-action sc-overview"
        onClick={()=>{changeCamera('overview');nav.close()}}><View size={17}/>全景选座</button>}
    </div>
  </aside></>;
}
