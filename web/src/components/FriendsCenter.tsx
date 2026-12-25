import {useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,Bell,ShieldCheck,MessageCircle,Settings2,Send,Ban,Check,Copy,Loader2,RefreshCw,Search,UserPlus,UsersRound,X} from 'lucide-react';
import {useCinemaFriends,type Friend,type FriendRef,type Write} from '../hooks/useCinemaFriends';
import type {AccountModel} from '../hooks/useCinemaAccount';
import {createPortal} from 'react-dom';
import {Portrait} from './FriendPortrait';
import {SpatialPanel} from './SpatialPanel';
import type {PanelPosition} from '../utils/panelPosition';
import {InviteMenu} from './RoomShortcuts';
import {teamLabel,applyFavoriteTeam,findFavoriteTeam} from '../utils/favoriteTeams';
import {AvatarPreview} from './AvatarPreview';
import './FriendsCenter.css';

import type {InvitationIntent} from '../hooks/useCinemaFriends';
import {Inbox,Presence,SendInvites} from './ViewingInvites';

import {ChatPrivacy,PairDevice} from './ChatPrivacy';
import {ConversationList,Thread,ChatError} from './PrivateChat';
import {useCinemaChat} from '../hooks/useCinemaChat';
type Tab='friends'|'alerts'|'add'|'invite'|'chat'|'settings';
type Confirm={op:'remove'|'block'|'unblock';peer:FriendRef};
const confirmText={
  remove:['删除好友','双方将从好友列表移除。再次添加需重新申请。'],
  block:['屏蔽用户','将解除好友关系并清除申请。双方无法再互相添加，已加入的房间及游客敲门不受影响。'],
  unblock:['解除屏蔽','双方可以按当前隐私设置重新申请，原好友关系不会恢复。']
};
const messages={send:'已发送好友申请',withdraw:'已撤回申请',accept:'已成为好友',decline:'已忽略申请',
  remove:'已删除好友',block:'已屏蔽，可在账号的隐私页管理',unblock:'已解除屏蔽'};
const labels={friend:'已是好友',incoming:'对方已向你发出申请',outgoing:'等待对方确认',available:'可发送申请'};

type RoomContext={noticeOptions:import('../utils/cinemaNotices').NoticeOptions;stage?:string;room?:string;host:boolean;share:()=>void;notify:(message:string)=>void};
type OnGo=(intent:InvitationIntent)=>void;

export function RoomSocial({account,onGo,...cinema}:RoomContext&{account:AccountModel;onGo:OnGo}){
  return <FriendsCenter model={account} disabled={false} cinema={cinema} onGo={onGo}/>;
}

type Props={model:AccountModel;disabled:boolean;blocksOnly?:boolean;onGo?:OnGo;onDevices?:()=>void;cinema?:RoomContext};
export function FriendsCenter({model,disabled,blocksOnly=false,onGo,onDevices,cinema}:Props){
  const position=useRef<PanelPosition>();
  const [target,setTarget]=useState('');
  const [open,show]=useState(false);
  const [tab,setTab]=useState<Tab>('friends');
  const [query,search]=useState('');
  const [visible,limit]=useState(25);
  const [handle,input]=useState('');
  const [selected,select]=useState<string>();
  const [match,found]=useState<Friend>();
  const [confirm,ask]=useState<Confirm>();
  const [note,notify]=useState('');
  const social=useCinemaFriends(model,open,blocksOnly,!!cinema,cinema?.stage);
  const chat=useCinemaChat(model,blocksOnly,cinema?.noticeOptions.notices);
  const {entries,blocked,busy,error,incoming,request,clearError,online,count}=social;
  const active=model.user?.friendActivity&&onGo;
  const friends=(entries??[]).filter(x=>x.state==='friend').sort((a,b)=>Number(online.has(b.handle))-Number(online.has(a.handle))||a.nickname.localeCompare(b.nickname,'zh-CN')||a.handle.localeCompare(b.handle));
  const received=entries?.filter(x=>x.state==='incoming')??[];
  const sent=entries?.filter(x=>x.state==='outgoing')??[];
  const detail=friends.find(x=>x.handle===selected);
  const team=findFavoriteTeam(detail?.teamId);
  const viewer=model.user!.handle;
  const locked=busy||model.offline;
  const reset=()=>{select(undefined);ask(undefined);found(undefined);notify('');clearError()};
  const change=(next:Tab)=>{reset();chat.open('');setTab(next);search('');input('');limit(25)};
  const close=()=>{show(false);change('friends')};
  const back=()=>{
    if(confirm)ask(undefined);
    else if(detail)select(undefined);
    else if(chat.handle)chat.open('');
    else if(tab==='add'||tab==='invite')change('friends');
    else if(tab==='settings')change('chat');
    else return false;
    return true;
  };
  const launch=(next:Tab)=>{
    change(next);
    show(true);
    if(next==='chat')void chat.request('sync');
  };
  const talk=(name:string)=>{change('chat');chat.open(name);void chat.request('sync')};
  const invite=active&&cinema?.host&&cinema.stage?(name:string)=>{setTarget(name);launch('invite')}:undefined;
  useEffect(()=>{if(open&&disabled)close()},[disabled,open]);
  useEffect(()=>{
    if(!entries){found(undefined);ask(undefined);select(undefined);return}
    if(selected&&!detail)select(undefined);
    if(confirm&&![...entries,...blocked].some(x=>x.ref===confirm.peer.ref))ask(undefined);
    if(match?.ref&&!entries.some(x=>x.ref===match.ref))found(undefined);
  },[entries,blocked]);
  async function apply(op:Write,peer:FriendRef){
    notify('');
    const result=await request(op,peer);
    if(!result)return;
    const requests=(op==='send'&&result.existing!=='friend')||op==='withdraw'||op==='decline';
    change(blocksOnly?'friends':requests?'alerts':'friends');
    notify(result.existing?labels[result.existing]:messages[op]);
  }
  async function copy(){
    try{await navigator.clipboard.writeText(viewer);notify('已复制影院 ID')}
    catch{notify('复制失败，请选中影院 ID 手动复制')}
  }
  function row(person:Friend){
    const {state}=person;
    const who=<><Portrait person={person}/><span><strong dir="auto">{person.nickname}</strong><small dir="ltr">{person.handle}
      {active&&state==='friend'&&<Presence active={online.has(person.handle)}/>}</small></span></>;
    return <div className="fc-row" key={person.handle}>
      {state==='friend'?<button type="button" className="fc-identity" onClick={()=>{notify('');select(person.handle)}}>{who}<ArrowRight/></button>
        :<div className="fc-identity">{who}</div>}
      {state==='friend'&&chat.available&&<button className="fc-talk" aria-label={'发消息给 '+person.nickname} title="发消息" onClick={()=>talk(person.handle)}><MessageCircle/></button>}
      {state!=='friend'&&<div className="fc-actions">
        {state==='available'&&<button disabled={locked} onClick={()=>void apply('send',person)}><UserPlus/>发送申请</button>}
        {state==='incoming'&&<>
          <button disabled={locked} onClick={()=>void apply('accept',person)}><Check/>同意</button>
          <button disabled={locked} onClick={()=>void apply('decline',person)}>忽略</button>
          <button aria-label={'屏蔽 '+person.handle} title="屏蔽" disabled={locked} onClick={()=>ask({op:'block',peer:person})}><Ban/></button>
        </>}
        {state==='outgoing'&&<button disabled={locked} onClick={()=>void apply('withdraw',person)}>撤回</button>}
      </div>}
    </div>;
  }
  const results=friends.filter(x=>(x.nickname+' '+x.handle).toLowerCase().includes(query.trim().toLowerCase()));
  const more=(length:number)=>length>visible&&<button className="ac-quiet" onClick={()=>limit(n=>n+25)}>显示更多 · 还有 {length-visible} 人</button>;
  const inChat=chat.available&&(tab==='chat'||tab==='settings');
  const settings=tab==='settings'||!!chat.reply.unverified;
  const title=confirm?confirmText[confirm.op][0]:blocksOnly?'已屏蔽用户':detail?'好友资料':
    ({chat:'消息',settings:'消息',friends:'好友',alerts:'通知',add:'添加好友',invite:'邀请好友观影'})[tab];
  const resolved=match&&(entries?.find(x=>x.handle===match.handle)??match);
  const pairing=chat.available&&chat.reply.enabled?(chat.reply.pending?.length??0):0;
  const newDevice=onDevices&&model.user?.logins?.some(login=>login.unfamiliar&&login.sid!==model.user?.current&&
    model.user?.sessions.some(s=>s.id===login.sid));
  const security=!!onDevices&&(model.noticeFailed||newDevice);
  const alerts=incoming+(active?count:0)+pairing+Number(!!security);
  const unread=cinema?chat.roomBadge:chat.badge;
  const sections=[
    {id:'friends',label:'好友',icon:UsersRound,badge:0},
    {id:'chat',label:'消息',icon:MessageCircle,badge:unread},
    {id:'alerts',label:'通知',icon:Bell,badge:alerts}
  ] as const;
  const links=sections.filter(item=>item.id!=='chat'||chat.available);
  const nav=!blocksOnly&&!confirm&&<nav aria-label="社交导航" className="sp-dock sp-glass">
    {links.map(({id,label,icon:Icon,badge})=>{
      const n=id==='chat'?chat.unread:badge;
      const selected=(inChat?'chat':tab==='add'||tab==='invite'?'friends':tab)===id;
      return <button key={id} aria-pressed={selected} disabled={busy} onClick={()=>launch(id)}>
        <Icon/>{label}{n>0&&<b className="fc-badge">{n}</b>}
      </button>
    })}
  </nav>;
  const trigger=blocksOnly?<button aria-haspopup="dialog" type="button" disabled={disabled} className="ac-access" onClick={()=>launch('friends')}>
    <Ban/>已屏蔽用户<ArrowRight/></button>:cinema?
    <InviteMenu room={cinema.room} share={cinema.share} notify={cinema.notify} count={cinema.noticeOptions.hideSocial?0:alerts}
      choose={invite?()=>invite(''):undefined} inbox={()=>launch('alerts')} messages={chat.available?()=>launch('chat'):undefined} unread={cinema.noticeOptions.hideSocial?0:unread}/>:
    <div className="sp-tools sp-glass" role="group" aria-label="社交">
      {links.map(({id,icon:Icon,label,badge})=><button key={id} type="button" title={label} aria-haspopup="dialog"
        aria-label={label+(badge?' · '+badge:'')} disabled={disabled} className={'fc-trigger fc-'+id} onClick={()=>launch(id)}>
        <Icon/>{badge>0&&<b>{badge}</b>}</button>)}
      <button className="fc-trigger fc-compact" aria-label="社交" aria-haspopup="dialog" disabled={disabled}
        onClick={()=>launch(alerts?'alerts':unread?'chat':'friends')}><UsersRound/>{alerts+unread>0&&<b>{alerts+unread}</b>}</button>
    </div>;
  if(!open)return trigger;
  const side=inChat&&chat.handle&&!settings&&chat.reply.enabled&&!chat.reply.other?
    <Thread key={chat.handle} chat={chat} invite={invite} name={friends.find(f=>f.handle===chat.handle)?.nickname??chat.handle}/>:undefined;
  const actions=<>
    {detail||confirm||tab==='add'||tab==='invite'?<button disabled={busy} onClick={back} aria-label="返回" title="返回"><ArrowLeft/></button>:<>
      {tab==='friends'&&!blocksOnly&&<>
        {invite&&<button title="邀请好友观影" aria-label="邀请好友观影" onClick={()=>invite('')}><Send/></button>}
        <button title="添加好友" aria-label="添加好友" onClick={()=>change('add')}><UserPlus/></button>
      </>}
      {inChat&&chat.reply.enabled&&!settings&&<button title="私聊设置" aria-label="私聊设置" onClick={()=>change('settings')}>
        <Settings2/>{!!chat.reply.pending?.length&&<i/>}</button>}
    </>}
    {!detail&&!confirm&&<button disabled={locked&&!inChat||busy} onClick={()=>{
      notify('');
      if(!model.offline)void request('list');
      if(inChat)void chat.request('sync');
    }} aria-label="刷新" title="刷新"><RefreshCw className={busy?'ac-spin':''}/></button>}
  </>;
  const panel=<SpatialPanel title={title} position={position} busy={busy} room={!!cinema} side={side}
      motion={document.documentElement.dataset.uiMotion!=='false'} onClose={close} onBack={back} actions={actions} navigation={nav}>
    {inChat?<div className="sp-page" key="chat">
      {chat.reply.other||chat.loading||!chat.reply.enabled||settings?<section className="dm">
        <ChatError chat={chat}/>
        {chat.reply.other?<PairDevice chat={chat}/>:chat.loading?<p className="fc-empty" role="status">正在建立加密连接…</p>:
          chat.reply.enabled?<ChatPrivacy chat={chat} close={()=>change('chat')}/>:null}
      </section>:<ConversationList chat={chat} friends={friends}/>}
    </div>:model.offline?<p className="fc-feedback" role="status">账号暂时离线，联网后将重新获取好友资料。</p>:
    <div className="sp-page" key={title}>
        {error&&<div className="fc-feedback" role="alert">{error} <button disabled={busy} onClick={()=>void request('list')}>刷新</button></div>}
        {note&&!error&&<p role="status" className="fc-feedback">{note}</p>}
        {!entries?!error&&<p className="fc-empty" role="status"><Loader2 className="ac-spin"/>正在获取好友资料…</p>:
          confirm?<div className="ac-confirm"><h3 dir="ltr">{confirm.peer.handle}</h3><p>{confirmText[confirm.op][1]}</p>
            <div className="ac-line"><button disabled={busy} onClick={back}>取消</button>
              <button disabled={busy} className="ac-primary" onClick={()=>void apply(confirm.op,confirm.peer)}>确认{confirmText[confirm.op][0]}</button></div></div>:
          blocksOnly?<div className="fc-list">{blocked.slice(0,visible).map(peer=><div className="fc-row" key={peer.handle}><strong dir="ltr">{peer.handle}</strong>
            <button disabled={busy} onClick={()=>ask({op:'unblock',peer})}>解除屏蔽</button></div>)}
            {more(blocked.length)}
            {!blocked.length&&<p className="fc-empty">没有已屏蔽的用户</p>}</div>:
          detail?<div className="ac-profile fc-detail">
            <AvatarPreview portrait identity={detail.nickname} avatar={applyFavoriteTeam(detail.avatar,team)}/>
            <div><h3 dir="auto">{detail.nickname}</h3><strong dir="ltr" className="ac-id">{detail.handle}</strong>
              <p>{detail.signature||'还没有填写个性签名'}</p>
              <div className="ac-team">{team&&<img src={team.logoUrl} alt=""/>}{team?teamLabel(team):'未选择主队'}</div>
              <div className="fc-actions">
                {chat.available&&<button onClick={()=>talk(detail.handle)}>发消息</button>}
                <button disabled={busy} onClick={()=>ask({op:'remove',peer:detail})}>删除好友</button>
                <button disabled={busy} onClick={()=>ask({op:'block',peer:detail})}><Ban/>屏蔽</button></div>
            </div></div>:<>
            {tab==='invite'&&invite&&<SendInvites social={social} initial={target}/>}
            {tab==='friends'&&<>
              {active&&model.user?.profile.privacy?.presence==='none'&&<p>你已隐身，好友会看到你离线。</p>}
              {!!friends.length&&<div className="sp-search"><Search/><input aria-label="搜索好友" placeholder="搜索好友昵称或影院 ID" value={query} maxLength={40} onChange={e=>{search(e.target.value);limit(25)}}/></div>}
              <div className="fc-list">
                {friends.length>0&&<h3>{query?'搜索结果 · '+results.length:active?'在线 '+friends.filter(x=>online.has(x.handle)).length+' / '+friends.length:'全部好友 · '+friends.length}</h3>}
                {results.slice(0,visible).map(row)}{more(results.length)}
                {!friends.length?<div className="fc-empty"><UsersRound/><strong>还没有好友</strong><p>分享影院 ID，邀请朋友一起看电影。</p>
                  <button onClick={()=>change('add')}>添加第一位好友<ArrowRight/></button></div>:!results.length&&<p className="fc-empty">没有匹配的好友</p>}
              </div>
            </>}
            {tab==='alerts'&&<div className="sp-alerts">
              {!alerts&&!sent.length&&<div className="fc-empty"><Bell/><strong>暂无通知</strong><p>好友申请{active?'和观影邀请':''}会显示在这里。</p></div>}
              {security&&<button className="ac-access" onClick={()=>{close();onDevices?.()}}>
                <ShieldCheck/>{model.noticeFailed?'请检查账号安全提醒':'有新登录设备，请核对'}<ArrowRight/></button>}
              {pairing>0&&<button className="ac-access" onClick={()=>change('settings')}>
                <ShieldCheck/>私聊设备连接申请 · {pairing}<ArrowRight/></button>}
              {active&&count>0&&<><h3>观影邀请 · {count}</h3>
                <Inbox social={social} viewer={viewer} onGo={intent=>{close();onGo(intent)}} leaving={cinema?(cinema.host?'host':'viewer'):undefined}/></>}
              {received.length>0&&<><h3>收到的申请 · {received.length}</h3>{received.slice(0,visible).map(row)}{more(received.length)}</>}
              {sent.length>0&&<><h3>已发送 · {sent.length}</h3>{sent.slice(0,visible).map(row)}{more(sent.length)}</>}
            </div>}
            {tab==='add'&&<>
              <form onSubmit={async e=>{e.preventDefault();found(undefined);notify('');
                const r=await request('lookup',{handle:handle.trim()});if(r?.match)found(r.match)}}>
                <label>朋友的固定影院 ID<input placeholder="输入完整影院 ID" autoComplete="off" spellCheck={false} value={handle} maxLength={32}
                  disabled={busy} required onChange={e=>{input(e.target.value);found(undefined);clearError()}}/></label>
                <button className="ac-primary" disabled={busy||!handle.trim()}><Search/>查找用户</button>
              </form>
              {resolved&&<><p>{labels[resolved.state]}</p>{row(resolved)}</>}
            </>}
            {(tab==='add'||tab==='friends')&&<div className="ac-foot fc-foot"><div><small>我的影院 ID</small><strong className="ac-id" dir="ltr">{viewer}</strong></div>
              <button onClick={()=>void copy()}><Copy/>复制 ID</button></div>}
          </>}
    </div>}
  </SpatialPanel>;
  return <>{trigger}{cinema?createPortal(panel,document.body):panel}</>;
}
