import {useEffect,useRef,useState} from 'react';
import {usePanelBack} from './SpatialPanel';
import {Portrait} from './FriendPortrait';
import {Clapperboard,Bell,BellOff,Reply,Undo2,ArrowLeft,Search,LockKeyhole,MessageCircle,RefreshCw,Send,ShieldCheck,Trash2} from 'lucide-react';
import type {Chat,Line} from '../hooks/useCinemaChat';
import type {Friend} from '../hooks/useCinemaFriends';
import './PrivateChat.css';

type Props={chat:Chat;friends:Friend[];invite?: (handle:string)=>void};
const time=(at:number)=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
const labels={sent:'已发送',pending:'等待发送',failed:'发送失败',received:'',read:'已读',delivered:'已送达',recalled:''};

export function ChatError({chat}:{chat:Chat}){
  return chat.error?<div className="fc-feedback" role="alert">{chat.error} <button onClick={()=>void chat.request('sync')}><RefreshCw/>重试</button></div>:null;
}

export function ConversationList({chat,friends}:Props){
  const {reply,open,handle}=chat;
  const [query,search]=useState('');
  const entries=new Map(friends.map(f=>[f.handle,f]));
  const contacts=reply.cards.filter(p=>
    ((entries.get(p.handle)?.nickname??'')+' '+p.handle).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b)=>(b.last??0)-(a.last??0));
  return <section className="dm" aria-label="会话列表">
    {!handle&&<ChatError chat={chat}/>}
    {reply.settings?.accept===false&&<p>已关闭私聊，可以查看本机历史。</p>}
    {reply.cards.length>0&&<div className="sp-search"><Search/><input aria-label="搜索会话" placeholder="搜索会话" value={query} maxLength={40} onChange={e=>search(e.target.value)}/></div>}
    <div className="fc-list">
      {!reply.cards.length?<div className="fc-empty"><MessageCircle/><strong>暂无可私聊的好友</strong><p>好友需先在支持私聊的播放器上登录一次。</p></div>:
        !contacts.length?<p className="fc-empty">没有匹配的会话</p>:contacts.map(p=>{
          const person=entries.get(p.handle);
          return <div className="fc-row" key={p.handle}>
            <button type="button" className="fc-identity" aria-pressed={handle===p.handle} onClick={()=>open(p.handle)}>
              {person?<Portrait person={person}/>:<MessageCircle/>}
              <span><strong dir="auto">{person?.nickname??p.handle}</strong>
                <small>{p.changed?'设备已变化':p.last?'加密消息':p.handle}</small>
              </span>
              <span className="dm-meta">{p.last?<small>{time(p.last)}</small>:null}
                {p.muted&&<BellOff aria-label="免打扰"/>}{p.unread>0&&<b className="fc-badge">{p.unread}</b>}</span>
            </button></div>
        })}
    </div>
    {!handle&&<div className="dm-caption"><LockKeyhole/>端到端加密 · {reply.settings?.offline===false?'仅在线接收':'离线代收最长 7 天'}</div>}
  </section>;
}

export function Thread({chat,name,invite}:{chat:Chat;name:string;invite?:Props['invite']}){
  const {reply,handle,card,request,open}=chat;
  const [draft,edit]=useState('');
  const [sending,setSending]=useState(false);
  const [page,show]=useState<'safety'|'clear'>();
  const [quote,replyTo]=useState<Pick<Line,'id'|'mine'>>();
  const [recall,ask]=useState('');
  const [query,search]=useState('');
  usePanelBack(!!(recall||page||quote||query),()=>{
    if(recall)ask('');
    else if(page)show(undefined);
    else if(quote)replyTo(undefined);
    else search('');
  });
  const reference=reply.lines.find(m=>m.id===quote?.id&&m.mine===quote.mine&&m.state!=='recalled');
  const list=useRef<HTMLDivElement>(null);
  const input=useRef<HTMLTextAreaElement>(null);
  const sendingRef=useRef(false);
  const latest=reply.lines.at(-1)?.id;
  const size=new TextEncoder().encode(draft.trim()).length;
  const ready=!!card&&!card.changed&&reply.enabled;
  const canSend=ready&&reply.settings?.accept!==false;
  useEffect(()=>{
    if(!ready||page||query||chat.offset||!card?.unread)return;
    const read=()=>{if(!document.hidden&&document.hasFocus())void request('read')};
    read();window.addEventListener('focus',read);document.addEventListener('visibilitychange',read);
    return ()=>{window.removeEventListener('focus',read);document.removeEventListener('visibilitychange',read)};
  },[card?.unread,handle,latest,page,ready,request,chat.offset,query]);
  useEffect(()=>{
    const box=list.current;
    if(!box||query)return;
    const frame=requestAnimationFrame(()=>{box.scrollTop=box.scrollHeight});
    return ()=>cancelAnimationFrame(frame);
  },[latest,page,chat.offset,ready,query]);
  async function send(){
    if(!canSend||size===0||size>3072||sendingRef.current)return;
    sendingRef.current=true;setSending(true);
    const r=await request('send',{text:draft.trim(),reply:reference?quote:undefined});
    if(r?.enabled){edit('');replyTo(undefined)}
    sendingRef.current=false;setSending(false);input.current?.focus();
  }
  return <section className="dm dm-thread" aria-label="好友私聊">
    <div className="dm-head">
      <button aria-label="返回消息列表" onClick={()=>open('')}><ArrowLeft/></button>
      <div><strong dir="auto">{name}</strong><small>{handle}</small></div>
      {invite&&ready&&<button className="dm-invite" title="邀请观影" aria-label="邀请观影" onClick={()=>invite(handle)}><Clapperboard/><span>邀请观影</span></button>}
      {card&&<button title={card.muted?'取消免打扰':'消息免打扰'} aria-label={card.muted?'取消免打扰':'消息免打扰'}
        onClick={()=>void request('mute',{muted:!card.muted})}>{card.muted?<BellOff/>:<Bell/>}</button>}
      <button aria-label="核对安全号码" title="核对安全号码" disabled={!card} onClick={()=>show(page==='safety'?undefined:'safety')}><ShieldCheck/></button>
      <button aria-label="清空本机记录" title="清空本机记录" onClick={()=>show('clear')}><Trash2/></button>
    </div>
    <ChatError chat={chat}/>
    {page==='clear'?<div className="ac-confirm"><h3>清空本机聊天记录？</h3><p>本机待发送消息也会取消。对方的记录和已经提交的消息不受影响。</p>
      <div className="ac-line"><button onClick={()=>show(undefined)}>取消</button><button className="ac-primary" onClick={async()=>{if(await request('clear'))show(undefined)}}>确认清空</button></div></div>:
      !card?<p className="fc-empty">当前无法私聊，请确认好友关系和对方的设备状态。</p>:
      page==='safety'||card.changed?<div className="ac-confirm">
        <h3>{card.changed?'好友的私聊设备已变化':'核对安全号码'}</h3>
        <p>请通过当面或其他可信渠道与好友比对下方号码。{card.changed?'确认一致后才能继续收发。':'首次连接自动记住设备身份。'}</p>
        <code>{card.safety}</code>
        {card.changed?<button className="ac-primary" onClick={async()=>{
          if(await request('trust',{identity:card.identity})){show(undefined);void request('sync')}
        }}>已核对，信任新设备</button>:<button className="ac-primary" onClick={()=>show(undefined)}>返回聊天</button>}
      </div>:<>
        <div className="dm-caption"><LockKeyhole/>端到端加密{card.muted?' · 已免打扰':(reply.devices?.length??0)>1?' · 设备同步':''}</div>
        {(reply.lines.length>8||query)&&<input aria-label="搜索本页消息" placeholder="搜索本页消息" value={query} onChange={e=>search(e.target.value)}/>}
        {(reply.older||chat.offset>0)&&<div className="dm-pages">
          {reply.older&&<button onClick={()=>chat.history(chat.offset+60)}>更早的消息</button>}
          {chat.offset>0&&<button onClick={()=>chat.history(chat.offset-60)}>较新的消息</button>}
          {chat.offset>0&&<button onClick={()=>chat.history(0)}>返回最新</button>}
        </div>}
        <div className="dm-lines" ref={list} role="log" aria-live="off">
          {!reply.lines.length&&<p className="fc-empty">发一条消息，约好友一起看电影。</p>}
          {reply.lines.filter(m=>m.text.toLowerCase().includes(query.trim().toLowerCase())).map(m=>
            <div className="dm-line" data-mine={m.mine} key={String(m.mine)+m.id}>
              {m.state==='recalled'?<small>{m.mine?'你':'对方'}撤回了一条消息</small>:<>
                <div dir="auto">{m.quote&&<blockquote>{m.quote.text?<><bdi>{m.quote.mine?'我':name}</bdi> · {m.quote.text}</>:'引用内容已撤回或本机不可用'}</blockquote>}{m.text}</div>
                <small>{time(m.at)} {labels[m.state]}
                  {canSend&&!chat.offset&&!['failed','pending'].includes(m.state)&&<button aria-label="引用消息" title="引用" onClick={()=>{replyTo({id:m.id,mine:m.mine});input.current?.focus()}}><Reply/></button>}
                  {m.mine&&m.recent&&['sent','delivered','read'].includes(m.state)&&<button aria-label="撤回消息" title="撤回" onClick={()=>ask(m.id)}><Undo2/></button>}
                </small></>}

            </div>)}
        </div>
        {recall&&<div className="fc-feedback"><p>仅限 24 小时内的消息。撤回会通知已连接的设备删除正文，无法保证清除截图或长期离线的副本。</p>
          <div className="fc-actions"><button onClick={()=>ask('')}>取消</button><button onClick={async()=>{
            const mid=recall;ask('');await request('recall',{mid});void request('sync')
          }}>确认撤回</button></div></div>}
        {reference&&<div className="dm-reference"><span>回复 {reference.mine?'我':name} · {reference.text}</span><button onClick={()=>replyTo(undefined)}>取消引用</button></div>}
        {!canSend&&<p>已关闭私聊，请在私聊设置中开启。</p>}
        {canSend&&chat.offset===0&&<div className="dm-compose">
          <textarea aria-label="私聊消息" rows={2} placeholder="发消息…   Shift + Enter 换行" autoComplete="off" spellCheck={false}
            ref={input} value={draft} readOnly={sending} maxLength={3072} onChange={e=>edit(e.target.value)}
            onKeyDown={e=>{e.stopPropagation();if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void send()}}}/>
          <button aria-label="发送消息" className="ac-primary" disabled={!ready||sending||!size||size>3072} onClick={()=>void send()}><Send/></button>
        </div>}
        {size>3072&&<p role="alert">消息太长，请分段发送。</p>}
      </>}
  </section>;
}
