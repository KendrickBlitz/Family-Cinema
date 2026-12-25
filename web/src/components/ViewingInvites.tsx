import {useState} from 'react';
import {Ban,Mail,Send} from 'lucide-react';
import type {InvitationIntent,Social,ViewingInvite} from '../hooks/useCinemaFriends';
import {usePanelBack} from './SpatialPanel';

type OnGo=(intent:InvitationIntent)=>void;
export function Presence({active}:{active:boolean}){
  return <span className="fc-presence" data-active={active}>{active?'在线':'离线'}</span>;
}
export function Inbox({social,viewer,onGo,leaving}:{social:Social;viewer:string;onGo:OnGo;leaving?:'host'|'viewer'}){
  const {invites,busy,request}=social;
  const [confirm,ask]=useState('');
  const [block,setBlock]=useState('');
  usePanelBack(!!(block||confirm),()=>{setBlock('');ask('')});
  const sender=invites.find(i=>i.ref===block);
  const selected=invites.find(i=>i.ref===confirm);
  async function go(i:ViewingInvite){
    if(leaving&&!selected){ask(i.ref);return}
    const result=await request('prepareInvite',i);
    if(result?.code)onGo({viewer,ref:i.ref,code:result.code});
  }
  if(sender)return <div className="ac-confirm">
    <h3>屏蔽 <bdi>{sender.handle}</bdi>？</h3>
    <p>双方将无法互相邀请或添加好友。已有的好友关系、申请和定向邀请也会清除。</p>
    <div className="ac-line"><button disabled={busy} onClick={()=>setBlock('')}>取消</button>
      <button className="ac-primary" disabled={busy} onClick={async()=>{
        if(await request('blockInviter',sender)){setBlock('');await request('list')}
      }}>确认屏蔽</button></div></div>;
  if(selected)return <div className="ac-confirm">
    <h3>离开当前放映厅？</h3>
    <p>{leaving==='host'?'你是房主，离开将结束本场放映。':'离开后将断开本场连接。'}前往 <bdi>{selected.handle}</bdi> 的放映厅还需对方批准。</p>
    <div className="ac-line"><button disabled={busy} onClick={()=>ask('')}>取消</button>
      <button className="ac-primary" disabled={busy} onClick={()=>void go(selected)}>离开并敲门</button></div></div>;
  return <div className="fc-list">
    {!invites.length?<div className="fc-empty"><Mail/><strong>暂无观影邀请</strong><p>邀请保留 5 分钟，可在账号隐私中设置接收范围。</p></div>:<>
      <p>敲门时房主可看到你的影院 ID。入场沿用本机直连与 IP 隐私设置。忽略不会通知对方。</p>
      {invites.map(i=><div key={i.ref} className="fc-row">
        <div className="fc-identity"><span><strong dir="auto">{i.nickname}</strong>
          <small><bdi>{i.handle}</bdi> · {Math.max(0,Math.ceil((i.expires-Date.now())/60000))} 分钟内到期</small></span></div>
        <div className="fc-actions"><button disabled={busy} title="屏蔽邀请人" aria-label={'屏蔽 '+i.handle} onClick={()=>setBlock(i.ref)}><Ban/></button>
          <button disabled={busy} onClick={async()=>{if(await request('ignore',i))await request('list')}}>忽略</button>
          <button disabled={busy} onClick={()=>void go(i)}>前往敲门</button></div></div>)}
    </>}
  </div>;
}

export function SendInvites({social,initial}:{social:Social;initial:string}){
  const {entries,online,outbox,request,busy}=social;
  const [query,setQuery]=useState(initial);
  const [note,setNote]=useState('');
  const text=query.trim().toLowerCase();
  const friends=(entries??[]).filter(p=>p.state==='friend');
  const peers=friends.filter(p=>p.handle.includes(text)||p.nickname.toLowerCase().includes(text))
    .sort((a,b)=>Number(online.has(b.handle))-Number(online.has(a.handle)));
  const sent=new Map(outbox.map(i=>[i.handle,i]));
  const others=outbox.filter(i=>!friends.some(p=>p.handle===i.handle)&&i.handle.includes(text));
  const exact=/^[a-z][a-z0-9_]{3,23}$/.test(text)&&!friends.some(p=>p.handle===text)&&!sent.has(text);
  async function send(handle:string,previous?:ViewingInvite){
    setNote('');
    if(await request(previous?'retract':'invite',previous??{handle})){
      setNote(previous?'已撤回邀请':'已发出邀请，5 分钟内有效');
      await request('list');
    }
  }
  return <>
    <p>对方敲门后，仍需你批准入场。非好友需允许所有用户邀请。</p>
    <input aria-label="查找观影好友" placeholder="搜索好友或输入完整影院 ID" maxLength={40} value={query}
      onChange={e=>{setQuery(e.target.value);setNote('');social.clearError()}}/>
    {note&&<p className="fc-feedback" role="status">{note}</p>}
    <div className="fc-list">
      {exact&&<div className="fc-row"><bdi>{text}</bdi><button disabled={busy} onClick={()=>void send(text)}><Send/>按 ID 邀请</button></div>}
      {[...others,...peers].map(p=><div key={p.handle} className="fc-row">
        <div className="fc-identity"><span><strong dir="auto">{p.nickname??p.handle}</strong>
          <small>{'state' in p?<><bdi>{p.handle}</bdi><Presence active={online.has(p.handle)}/></>:'已按 ID 邀请'}</small></span></div>
        <button disabled={busy} onClick={()=>void send(p.handle,sent.get(p.handle))}>{sent.has(p.handle)?'撤回邀请':<><Send/>邀请</>}</button>
      </div>)}
      {!peers.length&&!others.length&&!exact&&<p className="fc-empty">{text?'没有匹配的好友':'暂无好友，可回大厅添加好友'}</p>}
    </div>
  </>;
}
