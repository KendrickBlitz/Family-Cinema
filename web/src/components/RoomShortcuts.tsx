import { createPortal } from 'react-dom';
import type { Socket } from 'socket.io-client';
import type { RoomStateSnapshot } from '../types';
import type { MemberPaths } from '../utils/pairMedia';
import { roomMode, routeNames, routeSummary } from '../utils/roomNetwork';
import { profileLabels, useNetworkProfile } from '../hooks/useNetworkProfile';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Copy, Link2, MonitorUp, Signal, ArrowDown, ArrowUp } from 'lucide-react';
import type { MediaPath } from '../utils/pairMedia';
import type { ExitChoice, RoomNetwork } from '../utils/roomNetwork';
import { knockFingerprint } from '../utils/roomInvite';

function Popover({title,label,children}:{title:string;label:ReactNode;children:ReactNode}){
  const box=useRef<HTMLDivElement>(null);
  const [open,setOpen]=useState(false);
  // A popover shouldn't stay up after the viewer leaves the window.
  useEffect(()=>{
    if(!open)return;
    const dismiss=()=>setOpen(false);
    window.addEventListener('blur',dismiss);
    return ()=>window.removeEventListener('blur',dismiss);
  },[open]);
  useEffect(()=>{
    if(!open)return;
    const close=(e:PointerEvent)=>{if(!box.current?.contains(e.target as Node))setOpen(false)};
    const escape=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){e.stopPropagation();setOpen(false);box.current?.querySelector('button')?.focus()}
    };
    document.addEventListener('pointerdown',close,true);
    document.addEventListener('keydown',escape,true);
    return ()=>{document.removeEventListener('pointerdown',close,true);document.removeEventListener('keydown',escape,true)};
  },[open]);
  return <div className="rp-shortcut" ref={box} onBlur={e=>{
    if(e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))setOpen(false)
  }}>
    <button type="button" onClick={()=>setOpen(!open)} aria-expanded={open} aria-label={title} title={title}>{label}</button>
    {open && <div className="rp-pop sc-glass" role="group" aria-label={title} onClick={e=>{
      if((e.target as Element).closest('button'))setOpen(false)
    }}>{children}</div>}
  </div>;
}

export function InviteMenu({room,share,notify,choose,inbox,count=0,messages,unread=0}:{room?:string;share:()=>void;notify:(text:string)=>void;choose?:()=>void;inbox?:()=>void;count?:number;messages?:()=>void;unread?:number}){
  const copy=async(value:string,message:string)=>{
    try{await navigator.clipboard.writeText(value);notify(message)}catch{notify('复制失败，请检查剪贴板权限')}
  };
  return <Popover title={'邀请好友'+(count?'，收到 '+count+' 条通知':'')+(unread?'，未读消息 '+unread:'')} label={<>{room?'房间 '+room.slice(0,3)+' '+room.slice(3):'邀请好友'} {count+unread>0&&<b className="fc-badge">{count+unread}</b>}<ChevronDown/></>}>
    <strong>邀请好友</strong>
    {choose&&<button type="button" onClick={choose}>从好友列表邀请</button>}
    {inbox&&<button type="button" onClick={inbox}>通知与观影邀请 {count>0&&<b>{count}</b>}</button>}
    {messages&&<button type="button" onClick={messages}>好友消息 <b>{unread||''}</b></button>}
    {room&&<><button type="button" onClick={()=>void copy(room,'已复制六位房间号')}><Copy/>复制房间号 <b>{room}</b></button>
    <button type="button" onClick={()=>void copy('syncstage://join/'+room,'已复制桌面邀请，好友需启用桌面邀请打开方式')}><MonitorUp/>复制桌面邀请</button></>}
    <button type="button" onClick={share}><Link2/>复制邀请链接 {room&&<small>不含密钥</small>}</button>
    <p>{room?'需房主批准。旧版好友可输入六位房间号。':'邀请链接可能包含房间暗语，请仅私发给好友。'}</p>
  </Popover>
}

export function KnockHint({value}:{value:string}){
  const [fingerprint,set]=useState('');
  useEffect(()=>{void knockFingerprint(value).then(set).catch(()=>set('无效'))},[value]);
  return <p className="rp-key-hint">房间号入场 · 核对码 <b>{fingerprint}</b><br/>批准后会加密发送房间暗语，请先确认来宾身份。</p>
}

export type Sample=(probe?:number,exit?:ExitChoice)=>Promise<RoomNetwork>;
type NetworkBadgeProps={
  detailTarget:HTMLDivElement|null;
  sample:Sample;path:MediaPath;relay:string;connected:boolean;screen:boolean;more:()=>void;assisting:boolean;
  room:RoomStateSnapshot|null;smart:boolean;url:string;direct:boolean;socket:Socket|null;
  self:string;paths:MemberPaths;publishing:boolean;
};
export function NetworkBadge({detailTarget,sample,path,relay,connected,screen,more,assisting,room,smart,url,direct,socket,
  self,paths,publishing}:NetworkBadgeProps){
  const [stats,set]=useState<RoomNetwork>({});
  const [exit,setExit]=useState('auto');
  const [uplink,setUplink]=useState('');
  useEffect(()=>{setExit('auto');setUplink('')},[url,self,socket]);
  const profile=useNetworkProfile(url,direct,smart,socket,publishing||!!room?.screenSharerIdentity);
  useEffect(()=>{set({})},[connected,url,self]);
  useEffect(()=>{
    if(!connected)return;
    let live=true,reading=false;
    const poll=async()=>{
      if(reading || document.hidden && !assisting && !publishing)return;
      reading=true;
      try {const data=await sample(profile.throughput,smart&&direct?{
        shared:exit==='auto'?undefined:exit==='shared',uplink:Number(uplink)||undefined
      }:undefined);if(live)set(data)}catch{if(live)set({})}
      finally{reading=false}
    };
    void poll();
    const timer=setInterval(poll,2000);
    return ()=>{live=false;clearInterval(timer)};
  },[sample,connected,assisting,path,publishing,profile.throughput,smart,direct,exit,uplink]);
  const mode=roomMode(smart,room?.deployMode,room?.publicMode);
  const members=room?.members||[];
  const peers=members.filter(m=>m.userId!==self);
  const nickname=(id:string)=>id===self?'我':members.find(m=>m.userId===id)?.nickname||'好友';
  const routes=peers.map(m=>{
    const id=m.userId;
    const via=paths[id];
    const data=via==='direct'?stats.links?.[id]:undefined;
    const kind=via==='direct' ? data?.kind||'direct' : via||'checking';
    return {id,kind,data};
  });
  const overall=routeSummary(routes.map(r=>r.kind));
  const summary=smart ? !connected?'媒体离线':!peers.length?'智能房':routeNames[overall] : mode;
  const rttLabel=(ms?:number)=>ms===undefined?'—':ms<1?'<1 ms':Math.round(ms)+' ms';
  const rtt=smart && peers.length && routes.every(r=>r.data?.rtt!==undefined)
    ? Math.max(...routes.map(r=>r.data!.rtt!)) : stats.rtt;
  const poor=(rtt??0)>180||(stats.loss??0)>3;
  const value=(n?:number,unit='',digits=1)=>n===undefined?'—':n.toFixed(digits)+' '+unit;
  const v=stats.video;
  const server=stats.server;
  const localProfile={...profile,ipv6Host:profile.ipv6Host || routes.some(r=>r.data?.family==='IPv6')};
  const publicGuest=members.some(m=>m.role!=='host'&&m.isLan===false);
  const parts=[server?.family,server?.protocol].filter(Boolean).join(' · ');
  const stream=room?.screenSharerIdentity;
  const via=v?.via && v.from===stream ? nickname(v.via):undefined;
  return <>
    <div className="rp-shortcut">
      <button type="button" title="连接状态" aria-label="连接状态" aria-expanded={!!detailTarget}
        aria-controls="room-side-panel" onClick={more}>
        <span className="rp-latency" data-quality={!connected?'idle':poor?'weak':'good'}>
    <Signal/><span data-route-summary>{summary}</span>{rtt!==undefined&&<em>{rttLabel(rtt)}</em>}</span>
      </button>
    </div>
    {detailTarget&&createPortal(<div className="rp-routes">
      <strong>连接路径<small>{mode} · {smart?'自建节点协调':'房间服务'}</small></strong>
      <div className="rp-net-grid">
        <div>往返延迟<b>{rttLabel(rtt)}</b></div><div>接收丢包 · RTP<b>{value(stats.loss,'%',1)}</b></div>
        <div><ArrowDown/>下行<b>{value(stats.down,'Mbps',2)}</b></div><div><ArrowUp/>上行<b>{value(stats.up,'Mbps',2)}</b></div>
      </div>
      <div className="rp-route-head"><i/>{smart?'我 · '+(connected?routeNames[overall]:'媒体未连接'):'我 → 房间媒体服务'}
        <span>{smart?peers.length+' 位好友':parts}</span></div>
      {smart&&connected&&routes.map(({id,kind,data})=>{
        const parent=v?.parents.find(([child])=>child===id)?.[1];
        const rate=data?.down!==undefined&&data.up!==undefined&&(data.down+data.up)>.05
          ? '↓ '+value(data.down,'Mbps',2)+'  ↑ '+value(data.up,'Mbps',2):'';
        const detail=[data?.family,data?.protocol,data?.rtt!==undefined?rttLabel(data.rtt):null].filter(Boolean).join(' · ');
        return <div className="rp-route-line" key={id} data-route={kind} title={data?.evidence}>
          <b>{nickname(id)}</b><span>{routeNames[kind]}</span>
          {stats.recovery?.[id]&&<em className="rp-recovery">{stats.recovery[id]}</em>}
          {detail&&<em>{detail}</em>}{rate&&<em>{rate}</em>}
          {publishing&&parent&&<em>投屏经 {nickname(parent)} 转发</em>}
          {publishing&&v?.relayed.includes(id)&&<em>投屏走服务器</em>}
        </div>
      })}
      {!smart&&<>
        {peers.map(m=><div className="rp-route-line" key={m.userId}>
          <b>{m.nickname}</b><span>{m.role==='host'?'房主':m.isLan?'内网接入':'外网接入'}</span>
        </div>)}
        <p>{!connected?'媒体未连接。':mode==='家庭公网'
          ?publicGuest?'房间服务已收到外网来宾连接。':'家庭公网模式已开启，异地入站尚未验证。'
          :'语音与投屏由房间的媒体服务分发。'}
          {server&&'本机到媒体节点 · '+(server.kind==='relay'?'TURN 中继':server.kind==='local'?'本机':server.kind==='lan'?'内网路径':'已连通')}</p>
      </>}
      {((screen&&smart)||relay)&&<div className="rp-video-path">
        <b>投屏</b> {screen&&value(stats.fps,'fps')}<br/>
        {via&&stream?nickname(stream)+' → '+via+' → 我':relay||(stream && paths[stream]==='relay'?'经服务器中继':'跟随媒体连接')}
        {!!v?.children.length&&' → '+v.children.map(nickname).join('、')}
      </div>}
      {publishing && stats.viewers && Object.keys(stats.viewers).length>0 &&
        <details><summary>观众画面 · 接收 / 解码 / 银幕 FPS</summary>
          {Object.entries(stats.viewers).map(([id,s])=><p key={id}>{nickname(id)} · {s.received} / {s.decoded} / {s.screen} · 解码 {s.decodeMs} ms · 排队 {s.queue}</p>)}
        </details>}
      {publishing && stats.sourceBudget!=null && <p>{stats.sharedExit?'共用出口 · 视频总预算':'可用视频上行估计'} · {stats.sourceBudget} Mbps</p>}
      {stats.budget!=null && <p>{!assisting?'已停止协助转发':stats.budget===0?'暂不分担 · 可用上行不足或尚未测得':(stats.automatic?'自动估算':'手动限制')+' · 转发上限 '+stats.budget+' Mbps'}</p>}
      {smart&&<details className="rp-probe">
        <summary>网络检测<span>{profile.pending?'检测中':profile.latency!==undefined?'节点 '+value(profile.latency,'ms',0):'本机环境'}</span></summary>
        {server?.protocol&&<div>本机到媒体节点<span>{parts}</span></div>}
        {[...profileLabels(localProfile,direct),
          ['协调进程忙碌度',value(profile.busy,'%',0)],['房间配额使用',value(profile.occupancy,'%',0)],
          ['至节点短测上行',value(profile.throughput,'Mbps')],
          ['直连发送估计',value(stats.bandwidth!=null?stats.bandwidth/1e6:undefined,'Mbps')]]
          .map(([label,result])=><div key={label}>{label}<span>{result}</span></div>)}
        {direct&&publishing&&<>
          <div>服务器出口<select aria-label="服务器出口" value={exit} onChange={e=>setExit(e.target.value)}>
            <option value="auto">自动{stats.sharedExit?' · 共用':''}</option>
            <option value="shared">共用宽带</option><option value="separate">独立宽带</option>
          </select></div>
          {(exit==='shared'||(exit==='auto'&&stats.sharedExit))&&<>
            <div>总上行 Mbps<input aria-label="宽带总上行 Mbps" type="number" min="1" step="any" placeholder="自动" value={uplink}
              onChange={e=>setUplink(e.target.value)}/></div>
            <p>共用出口时不采用内网测速。可填实测公网总上行，系统会为语音等流量预留余量。</p>
          </>}
        </>}
        <p>节点短测含往返延迟，仅供参考。内网可能包含虚拟网卡。地址隐藏时不推测网络类型。</p>
      </details>}
    </div>,detailTarget)}
  </>
}
