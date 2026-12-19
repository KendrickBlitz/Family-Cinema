import { useEffect, useRef, useState, type FormEvent } from 'react';
import { io, type Socket } from 'socket.io-client';
import { ArrowRight, Check, Copy, Loader2 } from 'lucide-react';
import type { AuthSessionBundle, FanAvatar } from '../types';
import { applyFavoriteTeam, type FavoriteTeam } from '../utils/favoriteTeams';
import { decryptJsonPayload, encryptJsonPayload, generateRandomPassphrase } from '../utils/e2eeCrypto';

// Desktop releases keep normal hosting as the default. Explicit lab builds
// can still point at a local coordinator and open that form on startup.
export const coordinator: string = import.meta.env.VITE_ROOM_COORDINATOR ??
  (window.syncstageDesktop ? 'https://cinema.superbingbing.cn:12443/lab' : '');

function invitation(raw: string) {
  try {
    const url = new URL(raw);
    if (url.origin + url.pathname.replace(/\/$/,'') !== coordinator) return;
    const code = url.searchParams.get('room');
    const secret = new URLSearchParams(url.hash.slice(1)).get('e2ee');
    if (code && /^\d{6}$/.test(code) && secret) return { code, secret };
  } catch { /* A bare room number is also supported. */ }
}

type Ticket = Pick<AuthSessionBundle,'token'|'user'|'roomCode'|'livekitToken'|'livekitUrl'>;

// Never persist the invite or room key.
export function RoomLabEntry({task, avatar, team, enter, onBusy}: {
  task:'host'|'guest'; avatar:FanAvatar; team?:FavoriteTeam;
  enter:(auth:AuthSessionBundle)=>void; onBusy:(busy:boolean)=>void;
}) {
  const host = task === 'host';
  const remote = coordinator.startsWith('https://');
  const [preferDirect,setPreferDirect] = useState(true);
  const [syncChoice,setSyncChoice] = useState<boolean>();
  const [treeBudget,setTreeBudget] = useState(24);
  const [treeRole,setTreeRole] = useState<import('../utils/videoTree').TreeRole>('off');
  const [adaptiveRate,setAdaptiveRate] = useState(true);
  const sync=remote && (syncChoice??(preferDirect && treeRole!=='off'));
  const [access,setAccess] = useState('');
  const [initial] = useState(() => !host ? invitation(location.href) : undefined);
  const [secret,setSecret] = useState(() => host ? generateRandomPassphrase() : initial?.secret || '');
  const [code,setCode] = useState(initial?.code || '');
  const [nickname,setNickname] = useState('');
  const [error,setError] = useState('');
  const [status,setStatus] = useState('');
  const [copied,setCopied] = useState(false);
  const pending = useRef<Socket|null>(null);
  useEffect(()=>()=>{ pending.current?.disconnect(); },[]);
  function busy(text:string) {
    setStatus(text);
    onBusy(Boolean(text));
  }
  function stop(message='') {
    const socket = pending.current;
    pending.current = null;
    socket?.disconnect();
    busy('');
    setError(message);
  }
  function paste(raw:string) {
    const link = invitation(raw.trim());
    setError('');
    if (link) {
      setCode(link.code);
      setSecret(link.secret);
    } else if (/^[\d ]*$/.test(raw)) {
      setCode(raw.replace(/ /g,'').slice(0,6));
    } else setError('请使用当前实验节点的完整链接，或输入六位房间号。');
  }
  async function submit(e:FormEvent) {
    e.preventDefault();
    if (status) return;
    const nick = nickname.trim() || (host ? '房主' : '来宾');
    if (!host && !/^\d{6}$/.test(code)) return setError('请输入六位房间号或粘贴邀请链接。');
    const key = secret.trim();
    if (key.length < 6) return setError('请输入至少 6 位暗语。');
    const casualAvatar = {...avatar,badgeText:avatar.badgeText || nick.slice(0,8)};
    const profile = {nickname:nick,avatar:applyFavoriteTeam(casualAvatar,team)};
    const finish = (bundle:Ticket) => {
      stop();
      enter({token:bundle.token, user:bundle.user, roomCode:bundle.roomCode, preferDirect:remote && preferDirect, syncPlayout:sync, adaptiveRate:sync && adaptiveRate, treeBudget, treeRole:remote && preferDirect ? treeRole : 'off', serverUrl:coordinator,
        e2eePassphrase:key, casualAvatar, livekitToken:bundle.livekitToken, livekitUrl:bundle.livekitUrl});
    };
    setError('');
    if (host) {
      busy('正在创建…');
      try {
        const keyCheck = await encryptJsonPayload(key, { lab:1 });
        const res = await fetch(coordinator+'/api/rooms',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({...profile,keyCheck,access:access.trim()}),signal:AbortSignal.timeout(8000)});
        const result = await res.json();
        if (!res.ok) return stop(result.error || '创建失败');
        finish(result);
      } catch { stop('无法创建房间，请检查实验服务是否启动。'); }
      return;
    }
    busy('正在连接…');
    const s = io(new URL(coordinator).origin+'/lobby',{path:new URL(coordinator).pathname.replace(/\/$/,'')+'/socket.io',auth:{roomCode:code},transports:['websocket'],forceNew:true,
      reconnection:false,autoConnect:false,timeout:8000});
    pending.current = s;
    s.once('lobby:status',async ({keyCheck})=>{
      const check = await decryptJsonPayload<{lab:number}>(key,keyCheck);
      if (s !== pending.current) return;
      if (check?.lab !== 1) return stop('暗语不匹配，请重新粘贴邀请链接。');
      s.emit('lobby:knock',profile);
    });
    s.once('lobby:waiting',({hostOnline})=>busy(hostOnline?'正在等待房主批准…':'房主暂时离线，等待重连…'));
    s.once('lobby:approved',finish);
    s.once('lobby:error',e=>stop(e.message));
    s.once('lobby:rejected',e=>stop(e.reason));
    s.once('connect_error',()=>stop('无法连接实验服务。'));
    s.once('disconnect',()=>{if(s===pending.current) stop('连接已断开，请重新敲门。')});
    s.connect();
  }
  return <form className="lobby-form" onSubmit={submit} data-room-lab>
    <fieldset className="lobby-form-fields" disabled={!!status}>
      <p className="lobby-muted">{remote ? '云端实验 · 默认每房 6 人，支持同步选流、语音和投屏。' : '本机实验 · 支持敲门、聊天和同步选流。暂不支持语音、投屏与文件分享。'}</p>
      {remote && <label className="lobby-muted" style={{display:'flex',gap:8,alignItems:'center',cursor:'pointer'}}>
        <input id="lab-direct" type="checkbox" checked={preferDirect} onChange={e=>setPreferDirect(e.target.checked)}/>
        <span>优先与每位成员 P2P 直连 · 对方可获知你的 IP。取消勾选只走中继。</span>
      </label>}
      {remote && preferDirect && <label className="lobby-field">H.265 / AV1 两跳投屏实验
        <select id="lab-tree" value={treeRole} onChange={e=>setTreeRole(e.target.value as typeof treeRole)}>
          <option value="off">关闭 · 保持原来的直连</option>
          <option value="viewer">普通成员 · 可投屏或接收</option>
          <option value="auto">自动选择 · 允许我协助转发给最多 2 人</option>
          <option value="branch">固定转发 · 仅用于旧版实验</option>
        </select>
        <span className="lobby-muted">投屏者选普通成员。观众愿意分担上行时选自动，网络变差会改道。</span>
      </label>}
      {remote && preferDirect && treeRole==='auto' && <label className="lobby-field">协助转发的视频上行预算
        <select id="lab-budget" value={treeBudget} onChange={e=>setTreeBudget(Number(e.target.value))}>
          {[6,12,18,24,36,48,72].map(v=><option key={v} value={v}>{v} Mbps</option>)}
        </select>
        <span className="lobby-muted">按可用上行填写，另留语音和协议开销。只在本次进房生效。</span>
      </label>}
      {remote && <label className="lobby-muted" style={{display:'flex',gap:8,alignItems:'center',cursor:'pointer'}}>
        <input id="lab-sync" type="checkbox" checked={sync} onChange={e=>setSyncChoice(e.target.checked)}/>
        <span>同步观影 · H.265 / AV1 缓冲约 85–200 毫秒，补偿投屏伴音。投屏者和观众都需开启。</span>
      </label>}
      {sync && window.syncstageDesktop?.setCaptureBitrate && <label className="lobby-muted" style={{display:'flex',gap:8,alignItems:'center',cursor:'pointer'}}>
        <input id="lab-rate" type="checkbox" checked={adaptiveRate} onChange={e=>setAdaptiveRate(e.target.checked)}/>
        <span>动态码率 · 我投屏时按上行拥塞调整画质，最高不超过设置值。</span>
      </label>}
      {remote && host && <label className="lobby-field">实验开房码
        <input id="lab-access" type="password" autoComplete="off" required value={access} placeholder="仅房主需要，切勿随邀请发出"
          onChange={e=>setAccess(e.target.value)}/>
      </label>}
      <label className="lobby-field">你的昵称
        <input id="lab-name" value={nickname} placeholder={host?'房主':'来宾'} maxLength={20}
          onChange={e=>setNickname(e.target.value)}/>
      </label>
      {!host && <label className="lobby-field">房间号或邀请链接
        <input id="lab-code" autoComplete="off" value={code} placeholder="输入六位房间号，或粘贴完整链接"
          onChange={e=>paste(e.target.value)}/>
      </label>}
      <label className="lobby-field">加密暗语
        <span className="lobby-secret-input">
          <input id="lab-key" type="password" autoComplete="off" value={secret} maxLength={128}
            placeholder="粘贴邀请链接可自动填写" onChange={e=>{setSecret(e.target.value);setCopied(false)}}/>
          {host && <button type="button" className="lobby-button" onClick={async()=>{
            try {await navigator.clipboard.writeText(secret.trim());setCopied(true)}
            catch {setError('无法复制，请进房后分享邀请链接。')}
          }}>{copied?<Check size={15}/>:<Copy size={15}/>} {copied?'已复制':'复制暗语'}</button>}
        </span>
      </label>
      <p className="lobby-muted">{host?'已自动生成暗语。进房后点「分享链接」即可邀请，退出会关闭房间。':'输入房间号时，请另填房主发来的暗语。'}</p>
    </fieldset>
    {error && <p role="alert" className="lobby-message lobby-message--error">{error}</p>}
    {status && !host ? <div className="lobby-waiting" role="status">{status}
      <button type="button" className="lobby-button" onClick={()=>stop()}>取消请求</button>
    </div> : <button type="submit" disabled={!!status} className="lobby-submit">
      {status || (host?'创建实验房间':'敲门申请加入')}{status?<Loader2 size={17}/>:<ArrowRight size={17}/>}
    </button>}
  </form>;
}
