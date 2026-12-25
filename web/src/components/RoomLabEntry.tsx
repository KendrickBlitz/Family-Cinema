import {clientVersion} from '../utils/clientVersion';
import {preferredCut} from '../utils/avatarPreferences';
import { inspectNetwork,profileLabels,type Profile } from '../hooks/useNetworkProfile';
import { useEffect, useRef, useState } from 'react';
import { parseRoomInvite, prepareKnock, smartEndpoint, type KnockEnvelope } from '../utils/roomInvite';
import { io, type Socket } from 'socket.io-client';
import { ArrowLeft, ArrowRight, Cloud, DoorOpen, Home, Wifi, Check, ChevronDown, KeyRound, Loader2, Plus, Settings2, ShieldCheck } from 'lucide-react';
import type { AuthSessionBundle, FanAvatar } from '../types';
import { applyFavoriteTeam, type FavoriteTeam } from '../utils/favoriteTeams';
import { decryptJsonPayload, encryptJsonPayload, generateRandomPassphrase } from '../utils/e2eeCrypto';

// Local experiments can still override the service without changing the desktop build.
const pilot = import.meta.env.VITE_ACCOUNT_PILOT==='1';
const override = import.meta.env.VITE_ROOM_COORDINATOR;
export const coordinator: string = pilot
  ? (/^https:\/\/pilot\.[a-z0-9.-]+(?::\d+)?\/lab$/.test(override||'') ? override : '')
  : override ?? (window.syncstageDesktop ? 'https://cinema.superbingbing.cn:12443/lab' : '');

const invitation = (raw:string) => parseRoomInvite(raw,coordinator);
let dismissedInvite = '';
let consuming = false;
type Ticket = Pick<AuthSessionBundle,'token'|'user'|'roomCode'|'livekitToken'|'livekitUrl'|'inviteStage'>;
type Intent=import('../hooks/useCinemaFriends').InvitationIntent;

// Never persist the invite or room key.
export function RoomLabEntry({canEnter, nickname, onNickname, onClassic, avatar, team, enter, onBusy,signedIn,accountHosting,canHost,directed,viewer,onConsume}: {
  directed?:Intent;viewer?:string;onConsume:()=>void;
  accountHosting?:boolean; canHost?:boolean;
  signedIn?:boolean;
  nickname:string; onNickname:(name:string)=>void; onClassic:(address?:string,mode?:'lan'|'home_wan'|'cloud')=>void; avatar:FanAvatar; team?:FavoriteTeam;
  canEnter?: () => boolean;
  enter:(auth:AuthSessionBundle)=>void; onBusy:(busy:boolean)=>void;
}) {
  const device = window.syncstageDesktop?.roomDevice;
  const supportsDevice = !!device && ((pilot&&!!coordinator) || coordinator === 'https://cinema.superbingbing.cn:12443/lab' ||
    (coordinator === 'http://127.0.0.1:3407' && import.meta.env.VITE_DEVICE_TEST === '1'));
  const [authorized,setAuthorized] = useState<boolean|null>(supportsDevice ? null : false);
  const [unconfirmed,setUnconfirmed] = useState(false);
  const [authorize,setAuthorize] = useState(false);
  const [legacy,setLegacy] = useState(!supportsDevice);
  const [joining,setJoining] = useState(false);
  const [forgetting,setForgetting] = useState(false);
  const [direct,setDirect] = useState(()=>localStorage.getItem('ss_direct') !== 'off');
  const remote = coordinator.startsWith('https://');
  const preferDirect = remote && direct;
  const [profile,setProfile]=useState<Profile>({});
  const [inspect,setInspect]=useState(false);
  useEffect(()=>{
    if(!inspect||!remote)return;
    let live=true;
    setProfile({pending:true});
    void inspectNetwork(coordinator,preferDirect).then(p=>{if(live)setProfile(p)});
    return ()=>{live=false};
  },[inspect,preferDirect,remote]);
  const [syncChoice,setSyncChoice] = useState<boolean>();
  const [treeBudget,setTreeBudget] = useState(0);
  const settings = useRef<HTMLDetailsElement>(null);
  const bridge = window.syncstageDesktop?.roomInvitation;
  const [protocol,setProtocol] = useState(false);
  const [suggestion,setSuggestion] = useState('');
  const [challenge,setChallenge] = useState('');
  const [legacyKey,setLegacyKey] = useState(false);
  const [clipboard,setClipboard] = useState(()=>localStorage.getItem('ss_invite_clipboard')!=='off');
  const [treeRole,setTreeRole] = useState<import('../utils/videoTree').TreeRole>('viewer');
  const [adaptiveRate,setAdaptiveRate] = useState(true);
  const sync=remote && (syncChoice??true);
  const [access,setAccess] = useState('');
  const [initial] = useState(() => invitation(location.href));
  const [secret,setSecret] = useState(initial?.secret || '');
  const [code,setCode] = useState(initial?.code || '');
  const [joinOpen,setJoinOpen] = useState(!!initial);
  const codeInput = useRef<HTMLInputElement>(null);
  useEffect(()=>{if(joinOpen)codeInput.current?.focus()},[joinOpen]);
  const [fromLink,setFromLink] = useState(!!initial?.secret);
  const inFlight = useRef(false);
  const [error,setError] = useState('');
  const [status,setStatus] = useState('');
  useEffect(()=>{
    if(accountHosting){
      setAuthorize(false);setUnconfirmed(false);setAuthorized(!!canHost);setLegacy(false);setAccess('');setError('');
      return;
    }
    if(!supportsDevice) return;
    let active = true;
    void device!({action:'status',origin:coordinator}).then(result=>{
      if(active){setAuthorized(!!result.ready || !!result.pending);setUnconfirmed(!!result.pending);setError(result.error||'');}
    }).catch(()=>{if(active)setAuthorized(false);});
    return ()=>{active=false;};
  },[device,supportsDevice,accountHosting,canHost,signedIn]);
  const pending = useRef<Socket|null>(null);
  useEffect(()=>()=>{ const socket=pending.current;pending.current=null;socket?.disconnect(); },[]);
  function busy(text:string) {
    setStatus(text);
    onBusy(Boolean(text));
  }
  function stop(message='') {
    inFlight.current=false;
    setChallenge('');
    const socket = pending.current;
    pending.current = null;
    socket?.disconnect();
    busy('');
    setError(message);
  }
  function paste(raw:string) {
    setJoinOpen(true);
    setAuthorize(false);
    setAccess('');
    setLegacyKey(false);
    const link = invitation(raw.trim());
    setError('');
    if (link) {
      setFromLink(!!link.secret);
      setCode(link.code);
      setSecret(link.secret);
    } else {
      setFromLink(false);
      setSecret('');
      setCode(raw);
    }
  }
  const launch = useRef<(value:string)=>void>(()=>{});
  launch.current = value => {
    const link = invitation(value);
    if(!link || directed || inFlight.current) return;
    if(settings.current)settings.current.open=false;
    setSuggestion('');dismissedInvite=value;
    paste(value);
    void submit(false,link);
  };
  useEffect(()=>{
    if(!bridge || !supportsDevice) return;
    let active=true;
    void bridge('status').then(r=>{if(active)setProtocol(!!r.enabled)}).catch(()=>{});
    async function scan(){
      if(!active || consuming || inFlight.current) return;
      consuming=true;
      try {
        const {code}=await bridge!('take');
        if(code && active){ launch.current('syncstage://join/'+code);return; }
        if(!remote || !clipboard || !active) return;
        const {invite}=await bridge!('clipboard');
        if(active)setSuggestion(invite && invite!==dismissedInvite && invitation(invite)?invite:'');
      }catch { /* Manual paste remains available. */ }
      finally {consuming=false}
    }
    // Defer until React has committed the mounted lobby.
    const timer=setTimeout(scan,80);
    window.addEventListener('syncstage-invite',scan);
    window.addEventListener('focus',scan);
    return ()=>{active=false;clearTimeout(timer);window.removeEventListener('focus',scan);window.removeEventListener('syncstage-invite',scan)};
  },[bridge,remote,clipboard,supportsDevice]);
  useEffect(()=>{
    if(!directed)return;
    const timer=setTimeout(()=>{
      onConsume();
      if(directed.viewer!==viewer||inFlight.current)return setError('账号或房间状态已变化，请重新打开邀请。');
      paste('');
      setSuggestion('');
      void submit(false,{code:directed.code,secret:''},directed);
    },0);
    return ()=>clearTimeout(timer);
  },[directed,viewer]);
  async function submit(host:boolean,link?:{code:string;secret:string},intent?:Intent) {
    if (inFlight.current || (host && authorized===null) || canEnter?.() === false) return;
    const roomCode = link?.code || code.replace(/\s/g,'');
    if (!host && !/^\d{6}$/.test(roomCode)) {
      try {
        const address = new URL(code.trim());
        if (/^https?:$/.test(address.protocol) && !address.username && !address.password &&
            !code.trim().startsWith(coordinator)) return onClassic(code.trim());
      } catch { /* show a local validation message */ }
      return setError('请粘贴完整邀请链接，或输入六位房间号。');
    }
    if(!smartEndpoint(coordinator))return setError('智能房连接地址不安全，请检查服务设置。');
    if(host&&accountHosting&&!signedIn)return setError('请点击右上角「账号」登录。加入房间无需注册。');
    if (host && !accountHosting && (remote || supportsDevice) && !authorized && !authorize) {
      setAuthorize(true);setError('');return;
    }
    if (host && !accountHosting && (remote || supportsDevice) && !authorized && !access.trim()) return setError(legacy?'请输入旧开房码。':'请输入一次性设备邀请码。');
    if (host && !accountHosting && supportsDevice && !authorized && !legacy && !/^SS-[a-zA-Z0-9_-]{22}$/.test(access.trim()))
      return setError('请填写 SS- 开头的设备邀请码。旧开房码请切换到「仅本次使用旧开房码」。');
    const nick = nickname.trim() || (host ? '房主' : '来宾');
    let key = host ? generateRandomPassphrase() : (link?.secret ?? secret.trim());
    if ((key || host) && key.length < 6) return setError('请输入至少 6 位暗语。');
    try { if (!signedIn && nickname.trim()) localStorage.setItem('syncstage_nick',nick); } catch { /* session only */ }
    if(remote)void inspectNetwork(coordinator,preferDirect);
    inFlight.current=true;
    setJoining(!host);
    const casualAvatar = {...avatar,hairStyle:signedIn?avatar.hairStyle:preferredCut(nick),badgeText:avatar.badgeText || nick.slice(0,8)};
    const profile = {nickname:nick,avatar:applyFavoriteTeam(casualAvatar,team)};
    const finish = (bundle:Ticket) => {
      if((bundle.livekitToken||bundle.livekitUrl)&&(!bundle.livekitToken||!smartEndpoint(bundle.livekitUrl,true,!remote)))
        return stop('无法安全连接音视频服务，请检查服务设置。');
      stop();
      enter({token:bundle.token, user:bundle.user, roomCode:bundle.roomCode, preferDirect:remote && preferDirect, syncPlayout:sync, adaptiveRate:sync && adaptiveRate, treeBudget, treeRole:remote && preferDirect ? treeRole : 'off', serverUrl:coordinator,
        inviteStage:host?bundle.inviteStage:undefined,e2eePassphrase:key, casualAvatar, livekitToken:bundle.livekitToken, livekitUrl:bundle.livekitUrl});
    };
    setError('');
    if (host) {
      busy('正在创建…');
      try {
        const keyCheck = await encryptJsonPayload(key, { lab:1 });
        if (supportsDevice && !legacy) {
          const result = await device!({origin:coordinator,action:accountHosting?'createAccountRoom':'create',...profile,keyCheck,
            invitation:authorized ? undefined : access.trim()});
          if(result.error || !result.token || !result.roomCode || !result.user) {
            if(result.reason==='authorization') {
              setUnconfirmed(false);setAuthorized(false);setAuthorize(true);setAccess('');
            }
            return stop(result.error || '创建失败');
          }
          setAccess('');
          finish(result as Ticket);
          return;
        }
        const res = await fetch(coordinator+'/api/rooms',{method:'POST',redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json','X-SyncStage-Version':clientVersion},
          body:JSON.stringify({...profile,keyCheck,access:access.trim()}),signal:AbortSignal.timeout(8000)});
        const result = await res.json();
        if (!res.ok) return stop(result.error || '创建失败');
        finish(result);
      } catch { stop('创建失败，请检查网络后重试。也可在网络设置中使用常规开房。'); }
      return;
    }
    busy('正在连接…');
    const s = io(new URL(coordinator).origin+'/lobby',{path:new URL(coordinator).pathname.replace(/\/$/,'')+'/socket.io',auth:{clientVersion,roomCode},transports:['websocket'],forceNew:true,
      reconnection:false,autoConnect:false,timeout:8000});
    pending.current = s;
    let offer:Awaited<ReturnType<typeof prepareKnock>>|undefined;
    let boundInvite=false;
    let checkText='';
    s.once('lobby:status',async ({keyCheck,numberJoin,host:owner,count,capacity})=>{
      checkText=keyCheck;
      if(!key){
        if(!numberJoin){
          setLegacyKey(true);
          return stop('房主暂不支持房间号加入，请等房主上线或使用旧版含暗语的链接。');
        }
        try {
          offer=await prepareKnock(roomCode);
          if(s!==pending.current)return;
          if(intent){
            const bound=await window.syncstageDesktop?.cinemaFriends?.({origin:coordinator,viewer:intent.viewer,
              op:'bindInvite',ref:intent.ref,socketId:s.id,joinKey:offer.guest});
            if(s!==pending.current)return;
            if(!bound?.ok)return stop(bound?.error||'观影邀请已失效，请重新获取。');
            boundInvite=true;
          }
          setChallenge((owner ? owner+' · '+count+'/'+capacity+' 人 · ' : '')+'敲门核对码 '+offer.fingerprint);
          s.emit('lobby:knock',{...profile,joinKey:offer.guest,directed:!!intent});
        } catch { if(s===pending.current)stop(intent?'无法确认观影邀请，请重新打开邀请。':'无法生成加密请求，请重新敲门。'); }
        return;
      }
      const check = await decryptJsonPayload<{lab:number}>(key,keyCheck);
      if (s !== pending.current) return;
      if (check?.lab !== 1) {
        if(numberJoin){setSecret('');setFromLink(false)}
        return stop(numberJoin?'旧邀请密钥已失效，请再次点击加入房间重新敲门。':'暗语不匹配，请向房主确认。');
      }
      s.emit('lobby:knock',profile);
    });
    s.once('lobby:waiting',({hostOnline})=>busy(hostOnline?'正在等待房主批准…':'房主暂时离线，等待重连…'));
    s.once('lobby:approved',async (ticket:Ticket & {sealed?:KnockEnvelope})=>{
      if(s!==pending.current)return;
      if(intent&&(!boundInvite||!offer))return stop('观影邀请验证失败，请重新获取。');
      if(!offer) return finish(ticket);
      // The coordinator closes the lobby socket immediately after approval.
      s.off('disconnect');
      try {
        if(!ticket.sealed || ticket.roomCode!==roomCode)throw Error();
        key=await offer.open(ticket.sealed);
        if((await decryptJsonPayload<{lab:number}>(key,checkText))?.lab!==1)throw Error();
        if(s===pending.current)finish(ticket);
      } catch {if(s===pending.current)stop('邀请验证失败，请重新申请或使用完整链接。')}
    });
    s.once('lobby:error',e=>stop(e.message));
    s.once('lobby:rejected',e=>stop(e.reason));
    s.once('connect_error',(err:Error)=>stop(err.message.startsWith('请先更新 SyncStage')?err.message:'无法连接智能开房服务。'));
    s.once('disconnect',()=>{if(s===pending.current) stop('连接已断开，请重新敲门。')});
    s.connect();
  }
  const needsKey = legacyKey && !fromLink && /^\d{6}$/.test(code.replace(/\s/g,''));
  return <form className="lobby-form smart-room" data-room-lab onKeyDown={e=>{
    if (e.key!=='Enter' || e.nativeEvent.isComposing || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    if(settings.current?.open) {settings.current.open=false;return}
    void submit(!joinOpen);
  }} onSubmit={e=>{
    e.preventDefault();
    if(!settings.current?.open) void submit(!joinOpen);
  }}>
    <fieldset className="lobby-form-fields" disabled={!!status}>
      <div className="smart-room-title">
        {joinOpen ? <button id="smart-back" className="smart-back" type="button" onClick={()=>{
          setJoinOpen(false);setCode('');setSecret('');setLegacyKey(false);setFromLink(false);setError('');
        }}><ArrowLeft size={16}/>返回</button> : <strong>智能开房</strong>}
        {joinOpen ? <span>加入朋友的房间</span> : supportsDevice && <span><ShieldCheck size={15}/>{accountHosting?(signedIn?(canHost?'账号已授权':'账号未授权'):'登录后开房'):authorized===null?'检查本机授权…':authorized?(unconfirmed?'本机授权待确认':'本机已授权'):'首次开房需授权'}</span>}
      </div>
      <label className="lobby-field">你的昵称
        <input id="lab-name" autoComplete="nickname" value={nickname} placeholder="选填，朋友会看到这个名字" maxLength={20}
          onChange={e=>onNickname(e.target.value)}/>
      </label>
      {!accountHosting && authorize && !authorized && <section className="smart-grant">
        <label className="lobby-field"><KeyRound size={15}/> {legacy?'旧开房码':'一次性设备邀请码'}
          <input id="lab-access" type="password" autoComplete="off" autoFocus maxLength={160} value={access}
            placeholder={legacy?'只用于本次开房':'SS- 开头，仅需输入一次'}
            onChange={e=>{setAccess(e.target.value);setError('');}}/>
        </label>
        <p className="lobby-muted">{legacy?'旧开房码不会保存在本机。':'请向管理员索取。授权保存在这个 Windows 用户下，加入别人的房间无需授权。'}</p>
        <div className="smart-grant-actions">
          {supportsDevice && <button type="button" onClick={()=>{setLegacy(!legacy);setAccess('');setError('');}}>
            {legacy?'改用设备邀请码':'仅本次使用旧开房码'}</button>}
          <button type="button" onClick={()=>{setAuthorize(false);setAccess('');setError('');setLegacy(!supportsDevice);}}>取消</button>
        </div>
      </section>}
      <div className="smart-actions">
        {!joinOpen && <button type="button" className="lobby-submit" id="smart-create" disabled={authorized===null}
        onClick={()=>void submit(true)}>
        {status&&!joining?<Loader2 size={18} className="lobby-spin"/>:<Plus size={18}/>}
        {status&&!joining?status:authorized&&unconfirmed?'重试授权并创建房间':authorize&&!legacy&&!authorized?'授权并创建房间':'创建房间'}
        </button>}
        {!authorize && !joinOpen && <button type="button" className="lobby-button" id="smart-open-join"
          onClick={()=>{setError('');setJoinOpen(true)}}><DoorOpen size={18}/>加入房间</button>}
      </div>
      {suggestion && !code && !status && <div className="invite-suggestion">
        <button type="button" onClick={()=>launch.current(suggestion)}><span>检测到邀请 · {invitation(suggestion)?.code}</span>申请加入 <ArrowRight size={14}/></button>
        <button type="button" aria-label="忽略邀请" onClick={()=>{dismissedInvite=suggestion;setSuggestion('')}}>×</button>
      </div>}
      <div className="smart-join" hidden={!joinOpen}>
        <input ref={codeInput} id="lab-code" autoComplete="off" aria-label="房间号或邀请链接" value={code}
          placeholder="输入六位房间号或粘贴邀请链接" onChange={e=>paste(e.target.value)}/>
        <button type="button" className="lobby-submit" id="smart-join" onClick={()=>void submit(false)}>
          加入房间 <ArrowRight size={15}/>
        </button>
      </div>
      {fromLink && <span className="smart-ready"><Check size={15}/>已读取邀请及加密暗语</span>}
      {needsKey && <label className="lobby-field">房间加密暗语
        <input id="lab-key" type="password" autoComplete="off" value={secret} maxLength={128}
          placeholder="请向房主索取，或直接粘贴完整链接" onChange={e=>setSecret(e.target.value)}/>
      </label>}
    </fieldset>
    {challenge && <span className="smart-ready" data-challenge>{challenge}</span>}
    {status && joining && <div className="lobby-waiting" role="status">{status}
      <button type="button" className="lobby-button" onClick={()=>stop()}>取消请求</button>
    </div>}
    {error && <p role="alert" className="lobby-message lobby-message--error">{error}</p>}
    {remote && <p className="lobby-muted smart-privacy">{preferDirect?'优先直连，网络不稳时转中继。直连双方可见 IP。':'仅使用服务器中继。'}默认每房 6 人。</p>}
    <details onToggle={e=>setInspect(e.currentTarget.open)} ref={settings} className="lobby-disclosure smart-network" onKeyDown={e=>{
      if(e.key==='Escape')e.currentTarget.open=false
    }}>
      <summary onClick={e=>{if(status)e.preventDefault()}}><Settings2 size={16}/>高级网络设置 <small>{remote?(preferDirect?'自动选路':'仅中继'):'手动配置'}</small><ChevronDown size={15}/></summary>
      <fieldset className="lobby-disclosure__body" disabled={!!status}>
        {remote&&<div className="smart-scan">
          <strong>{preferDirect?'自动选路':'服务器中继'}<small>{profile.pending?'检测中…':'自建节点协调'}</small></strong>
          <p>{preferDirect?'为每位好友单独选路，直连恢复稳定后自动切回。':'已关闭好友直连。'}</p>
          {!profile.pending&&profileLabels(profile,preferDirect).map(([label,value])=><div key={label}>{label}<span>{value}</span></div>)}
        </div>}
        <div className="smart-modes" role="group" aria-label="手动开房">
          <button type="button" className="lobby-button" onClick={()=>onClassic(undefined,'lan')}><Wifi size={17}/>局域网</button>
          <button type="button" className="lobby-button" onClick={()=>onClassic(undefined,'home_wan')}><Home size={17}/>家庭公网</button>
          <button type="button" className="lobby-button" onClick={()=>onClassic(undefined,'cloud')}><Cloud size={17}/>云服务器</button>
        </div>
        {remote && <>
          <label className="smart-choice">
            <span>隐藏我的 IP<small>仅使用服务器中继，关闭好友直连</small></span>
            <input id="lab-private" type="checkbox" checked={!direct} onChange={e=>{
              setDirect(!e.target.checked);localStorage.setItem('ss_direct',e.target.checked?'off':'on');
            }}/>
          </label>
          {preferDirect && <>
            <label className="smart-choice">
              <span>允许协助好友转发<small>仅本次入房有效，会额外占用上传带宽</small></span>
              <input type="checkbox" id="lab-assist" checked={treeRole==='auto'||treeRole==='branch'}
                onChange={e=>setTreeRole(e.target.checked?'auto':'viewer')}/>
            </label>
            {treeRole==='auto' && <label className="smart-choice">
              <span>转发上传上限</span>
              <select id="lab-budget" value={treeBudget} onChange={e=>setTreeBudget(Number(e.target.value))}>
                <option value={0}>自动估算</option>
                {[6,12,18,24,36,48,72].map(v=><option key={v} value={v}>{v} Mbps</option>)}
              </select>
            </label>}
          </>}
          {bridge && <>
            <label className="smart-choice"><span>识别剪贴板邀请<small>仅在大厅打开或重新获得焦点时检查</small></span>
              <input type="checkbox" checked={clipboard} onChange={e=>{setClipboard(e.target.checked);setSuggestion('');localStorage.setItem('ss_invite_clipboard',e.target.checked?'on':'off')}}/>
            </label>
            <label className="smart-choice"><span>用本程序打开桌面邀请<small>点击 syncstage:// 链接会自动敲门</small></span>
              <input id="lab-protocol" type="checkbox" checked={protocol} onChange={e=>{
                void bridge(e.target.checked?'enable':'disable').then(r=>setProtocol(!!r.enabled)).catch(()=>setError('无法更改桌面邀请设置，请检查打开方式。'));
              }}/>
            </label>
          </>}
        </>}
        <details className="smart-advanced">
          <summary>投屏与加密 <ChevronDown size={14}/></summary>
          {remote && preferDirect && <label className="lobby-field">投屏分发方式
            <select id="lab-tree" value={treeRole} onChange={e=>setTreeRole(e.target.value as typeof treeRole)}>
              <option value="viewer">智能选择 · 不协助转发</option>
              <option value="auto">智能选择 · 允许协助转发</option>
              <option value="off">关闭两跳分发</option>
              <option value="branch">固定转发 · 开发测试</option>
            </select>
          </label>}
      {remote && <label className="lobby-muted" style={{display:'flex',gap:8,alignItems:'center',cursor:'pointer'}}>
        <input id="lab-sync" type="checkbox" checked={sync} onChange={e=>setSyncChoice(e.target.checked)}/>
        <span>同步观影 · 单次硬编 H.264、H.265 和 AV1 缓冲约 85–200 毫秒，补偿投屏伴音。投屏者和观众都需开启。</span>
      </label>}
      {sync && window.syncstageDesktop?.setCaptureBitrate && <label className="lobby-muted" style={{display:'flex',gap:8,alignItems:'center',cursor:'pointer'}}>
        <input id="lab-rate" type="checkbox" checked={adaptiveRate} onChange={e=>setAdaptiveRate(e.target.checked)}/>
        <span>动态码率 · 我投屏时按上行拥塞调整画质，最高不超过设置值。</span>
      </label>}
        <p className="lobby-muted">每次开房自动生成加密密钥。邀请链接仅含房间号，房主批准后加密交付密钥。</p>
        </details>
        {!accountHosting && supportsDevice && authorized && <button type="button" className="lobby-button lobby-button--danger"
          onClick={async()=>{
            if(!forgetting){setForgetting(true);return;}
            try {
              await device!({action:'forget',origin:coordinator});
              setAuthorized(false);setForgetting(false);setAuthorize(false);setAccess('');setError('');
            } catch {setError('无法清除本机授权。');}
          }}>{forgetting?'确认清除？下次开房需要新邀请码':'清除本机授权'}</button>}
      </fieldset>
      <button type="button" className="lobby-submit" onClick={()=>{if(settings.current)settings.current.open=false}}>完成</button>
    </details>
  </form>;
}
