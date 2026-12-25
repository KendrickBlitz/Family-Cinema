import {DeckSelect} from './MediaDeck';
import {useEffect, useState, useSyncExternalStore} from 'react';
import {ArrowUpRight, Cat, Ellipsis, Fish, Loader2, LogIn, Music2, RefreshCw, ShieldCheck,
  TvMinimalPlay, Twitch, UserRoundCheck, Youtube} from 'lucide-react';
import type {PlatformKey} from '../types';
import {PLATFORM_LABELS} from '../utils/streamSelection';
import {accounts,accountState,accountLabels,accountMessage} from '../utils/platformAccounts';
import './PlatformLoginBar.css';

export type PlatformSelection = PlatformKey | '';
const platforms=Object.keys(PLATFORM_LABELS) as PlatformKey[];
const marks={
  bilibili:[TvMinimalPlay,'#f59ab8'], huya:[Cat,'#ffc075'], douyu:[Fish,'#f19a78'],
  douyin:[Music2,'#84e0de'], youtube:[Youtube,'#ff8589'], twitch:[Twitch,'#be9af3'],
} as const;
function useAccounts() {
  const snapshot=useSyncExternalStore(accounts.subscribe,accounts.snapshot);
  useEffect(()=>{
    const refresh=()=>{if(document.visibilityState==='visible')void accounts.refresh()};
    refresh();
    window.addEventListener('focus',refresh);
    window.addEventListener('online',refresh);
    return ()=>{
      window.removeEventListener('focus',refresh);
      window.removeEventListener('online',refresh);
    };
  },[]);
  return snapshot;
}

function presentation(data:ReturnType<typeof useAccounts>,platform:PlatformKey) {
  const record=data.status?.[platform];
  const state=accountState(record);
  const pending=data.busy?.platform===platform;
  const label=pending ? (data.busy?.action==='login'?'登录窗口已打开':'处理中')
    : data.failed?'读取失败':!record?'查询中':accountLabels[state];
  const canLogin=!data.failed && !!record && (state==='none'||state==='invalid');
  const action=state==='invalid'?'重新登录':canLogin?'登录':'管理账号';
  return {state,label,pending,action,canLogin};
}

export function ViewerLoginButton({platform,manage,onNotify}:{
  platform:PlatformKey; manage:()=>void; onNotify:(message:string)=>void;
}) {
  const data=useAccounts();
  const {label,pending,state,canLogin,action}=presentation(data,platform);
  if(!window.syncstageDesktop?.openPlatformLogin)return null;
  const name=PLATFORM_LABELS[platform];
  const text=canLogin?action+' '+name:name+' · '+label;
  return <button type="button" data-cursor disabled={!!data.busy}
    title={canLogin?text:text+' · 管理平台账号'} aria-label={text}
    onClick={async()=>{
      if(!canLogin)return manage();
      const error=await accounts.run(platform,'login');
      onNotify(error??name+(platform==='bilibili'?'已登录':'登录信息已保存'));
    }}>
    {pending?<Loader2 className="animate-spin"/>:state==='verified'?<UserRoundCheck/>:<LogIn/>}
    <span>{text}</span>
  </button>;
}

export function PlatformSelector({ value, onChange }: {
  value: PlatformSelection;
  onChange: (value: PlatformSelection) => void;
}) {
  return (
    <DeckSelect aria-label="直播平台" value={value}
      onValue={next=> onChange(next as PlatformSelection)}>
      <option value="">自动</option>
      {Object.entries(PLATFORM_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </DeckSelect>
  );
}

export function PlatformLoginBar({preferredPlatform,manage,onChange}:{
  preferredPlatform:PlatformSelection;
  manage:()=>void;
  onChange:(platform:PlatformKey)=>void;
}) {
  const data=useAccounts();
  const [failed,setFailed]=useState<{platform:PlatformKey;error:string}>();
  useEffect(()=>accounts.onChange(onChange),[onChange]);
  const platform=preferredPlatform||'bilibili';
  const {label,state,canLogin,action}=presentation(data,platform);
  if(!window.syncstageDesktop?.getPlatformLoginStatus)return null;
  return <div className="platform-compact" data-room-modal={data.busy?.action==='login'?'picker':undefined} aria-label="平台登录状态">
    <span>{PLATFORM_LABELS[platform]}</span>
    <span data-session={data.failed?'unknown':state}>{label}</span>
    {canLogin&&<button data-cursor type="button" disabled={!!data.busy} onClick={async()=>{
      setFailed(undefined);
      const error=await accounts.run(platform,'login');
      if(error)setFailed({platform,error});
    }}>{action}</button>}
    <button type="button" data-cursor onClick={manage}>管理账号<ArrowUpRight size={13}/></button>
    {failed?.platform===platform&&canLogin&&<small role="alert">{failed.error}</small>}
  </div>;
}

type Expanded='more'|'clear'|'import';
function AccountRow({platform,data}:{platform:PlatformKey;data:ReturnType<typeof useAccounts>}) {
  const [expanded,setExpanded]=useState<Expanded>();
  const [cookie,setCookie]=useState('');
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const api=window.syncstageDesktop;
  const [Icon,color]=marks[platform];
  const name=platform==='bilibili'?'哔哩哔哩':PLATFORM_LABELS[platform];
  const {state,label,pending}=presentation(data,platform);
  const record=data.status?.[platform];
  const timestamp=record?.updatedAt;
  function show(panel?:Expanded) {
    setCookie('');
    setMessage('');
    setError('');
    setExpanded(panel);
  }
  async function run(action:'login'|'clear'|'save') {
    setMessage('');
    setError('');
    const failure=await accounts.run(platform,action,cookie);
    setCookie('');
    if(failure) {
      setError(failure);
      return;
    }
    setExpanded(undefined);
    setMessage(action==='clear'?'已清除本机登录信息和站点数据。':action==='save'?'已保存到本机。':'登录信息已更新。');
  }
  return <section data-account={platform} aria-label={name} className="account-row">
    <div className="account-main">
      <span className="account-symbol" style={{color}}><Icon size={18}/></span>
      <div className="account-name"><strong>{name}</strong>
        <small data-session={data.failed?'unknown':state}>{label}</small>
      </div>
      <button type="button" className="ss-button" disabled={!api?.openPlatformLogin||!!data.busy}
        title="在平台页面登录或切换账号，完成后关闭窗口"
        onClick={()=>void run('login')}>
        {pending&&<Loader2 className="animate-spin" size={13}/>}
        {state==='invalid'?'重新登录':state==='none'?'登录':state==='unknown'?'管理登录':'切换账号'}
      </button>
      <button type="button" className="account-more" aria-label={name+'更多选项'}
        aria-expanded={!!expanded} onClick={()=>show(expanded?undefined:'more')}><Ellipsis size={17}/></button>
    </div>
    {expanded==='more'&&<div className="account-detail">
      <p>{data.failed?'平台状态读取失败，请刷新重试。':record?accountMessage(record):'正在查询登录状态。'}</p>
      {timestamp!=null&&<p>上次保存于 {new Date(timestamp).toLocaleString()}</p>}
      <div>
        {api?.savePlatformCookie&&<button type="button" disabled={!!data.busy} onClick={()=>show('import')}>导入 Cookie</button>}
        <button type="button" data-action="clear" disabled={!api?.clearPlatformCookie||!!data.busy}
          onClick={()=>show('clear')}>清除登录</button>
      </div>
    </div>}
    {expanded==='clear'&&<div className="account-detail">
      <p role="alert">清除影院内的{name}登录信息和站点数据？下次使用需重新登录。其他平台和默认浏览器不受影响。</p>
      <div>
        <button type="button" data-action="cancel" disabled={!!data.busy} onClick={()=>show()}>取消</button>
        <button type="button" data-action="clear" disabled={!!data.busy} onClick={()=>void run('clear')}>确认清除</button>
      </div>
    </div>}
    {expanded==='import'&&<div className="account-detail">
      <p>仅替换本机解析使用的登录信息，不切换窗口里的账号。请勿把内容发给他人。</p>
      <textarea aria-label={name+' Cookie 内容'} rows={3} autoComplete="off" spellCheck={false}
        value={cookie} onChange={e=>setCookie(e.target.value)} disabled={!!data.busy}
        placeholder="Cookie 请求头、JSON 或 cookies.txt 内容"/>
      <div>
        <button type="button" disabled={!!data.busy} onClick={()=>show()}>取消</button>
        <button type="button" disabled={!!data.busy||!cookie.trim()} onClick={()=>void run('save')}>保存到本机</button>
      </div>
    </div>}
    {error&&<p role="alert">{error}</p>}
    {message&&<p role="status">{message}</p>}
  </section>;
}

export function PlatformAccounts() {
  const data=useAccounts();
  if(!window.syncstageDesktop?.getPlatformLoginStatus)
    return <p className="ss-hint">请在 Windows 桌面版中管理平台账号。</p>;
  return <div className="platform-accounts">
    <div className="account-head">
      <span><ShieldCheck size={15}/>登录信息仅保存在本机</span>
      <button type="button" disabled={!!data.busy||data.checking} onClick={()=>void accounts.refresh(true)}>
        <RefreshCw size={13} className={data.checking?'animate-spin':''}/>刷新状态
      </button>
    </div>
    {data.failed&&<p role="alert">暂时无法读取平台状态，请稍后重试。</p>}
    {data.status?.bilibili?.verification==='unknown'&&!data.failed&&<p role="status">{accountMessage(data.status.bilibili)}</p>}
    {platforms.map(platform=><AccountRow key={platform} data={data} platform={platform}/>)}
    <p className="ss-hint">在平台页面登录或切换账号，完成后关闭窗口即可保存。若平台无法切换，可在更多选项中清除登录后重新登录。</p>
    <p className="ss-hint">“已保存”表示本机存有登录记录，账号权限以平台为准。</p>
  </div>;
}
