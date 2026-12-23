import {useEffect,useRef,useState,type FormEvent} from 'react';
import {ArrowRight,Check,ChevronRight,CircleUserRound,Cloud,KeyRound,Link2,Loader2,LogOut,Monitor,RefreshCw,ShieldCheck,Unlink,X} from 'lucide-react';
import type {AccountModel} from '../hooks/useCinemaAccount';
import {applyFavoriteTeam,findFavoriteTeam} from '../utils/favoriteTeams';
import {AvatarPreview} from './AvatarPreview';
import {MailLogin,RecoverySecret,Safety,Trust,CodeInput} from './MailAccount';
import './AccountCenter.css';

type Page='login'|'profile'|'devices'|'password'|'link'|'security';
type Confirm={action:'logout'|'dismiss'|'unlink'|'forget'|'me';title:string;note:string;id?:string};
const date=(ms:number)=>new Date(ms).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
function Password({title='密码',field='password',fresh=false}:{title?:string;field?:string;fresh?:boolean}){
  return <label>{title}<input required type="password" autoComplete={fresh?'new-password':'current-password'} name={field} maxLength={256}
    placeholder={fresh?'至少 15 个字符，可使用多个词':'输入当前密码'}/></label>
}

export function AccountCenter({model:m,nickname,disabled}:{model:AccountModel;nickname:string;disabled:boolean}){
  const ref=useRef<HTMLDialogElement>(null);
  const [open,setOpen]=useState(false);
  const [page,setPage]=useState<Page>('login');
  const [note,message]=useState('');
  const [confirm,ask]=useState<Confirm>();
  const {user,busy}=m;
  const registered=!!user;
  const team=findFavoriteTeam(m.draft.teamId);
  const [legacy,setLegacy]=useState(false);
  const byMail=user?.mailEnabled&&user?.email;
  function tab(p:Page){
    m.resetError();message('');ask(undefined);setPage(p);
  }
  function close(){if(m.recovery||m.busy)return;ref.current?.close();setOpen(false);ask(undefined);message('')}
  useEffect(()=>{if(disabled&&open)close()},[disabled,open]);
  useEffect(()=>{if(open)ref.current?.showModal()},[open]);
  useEffect(()=>{if(!registered){setPage('login');ask(undefined)}},[registered]);
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(page==='devices'||page==='security')return;
    const form=e.currentTarget;
    const values=Object.fromEntries(new FormData(form));
    message('');
    if(page==='password' && values.again!==values.next){
      message('两次输入的密码不一致。');return;
    }
    delete values.again;
    const payload=page==='profile'?{...m.draft,revision:user?.revision,...values}:values;
    if(await m.run(page,{...payload,trusted:values.trusted==='on'})){
      if(page==='profile')message('个人资料已保存。');
      else {form.reset();tab(page==='link'?'devices':'profile');message(page==='password'?'密码已更改，其他设备已退出。':page==='link'?'开房授权已绑定。':'个人资料已载入。')}
    }
  }
  async function accept(){
    if(!confirm)return;
    message('');
    if(await m.run(confirm.action,{id:confirm.id})){
      if(confirm.action==='logout'||confirm.action==='forget')close();
      else {ask(undefined);message('已更新。')}
    }else ask(undefined);
  }
  const primary=(label:string,blocked=false)=><button className="ac-primary" type="submit" disabled={blocked||busy}>
    {busy?<Loader2 className="ac-spin"/>:label}<ArrowRight/></button>;
  return <>
    <button type="button" disabled={disabled||busy&&!user} className="lobby-toolbar-button ac-trigger" aria-haspopup="dialog" aria-label="影院账号"
      onClick={()=>{setLegacy(false);tab(user?'profile':'login');setOpen(true);if(!user)void m.run('policy')}}>
      <CircleUserRound size={17}/><span>{user?.profile.nickname||'账号'}</span>{(m.blocked||m.offline)&&<i/>}
    </button>
    {open&&<dialog ref={ref} className="ac-panel" data-user={registered} aria-labelledby="ac-title" onCancel={e=>{e.preventDefault();close()}}
      onClick={e=>{if(e.target===ref.current){const a=e.currentTarget.getBoundingClientRect();if(e.clientX<a.left||e.clientX>a.right||e.clientY<a.top||e.clientY>a.bottom)close()}}}>
      <div className="ac-top"><div><small>SYNCSTAGE　/　{registered?'PROFILE':'ACCOUNT'}</small>
        <h2 id="ac-title">{registered?'我的账号':'影院账号'}</h2></div>
        <button type="button" disabled={!!m.recovery||busy} className="ac-close" onClick={close} aria-label="关闭账号面板"><X/></button></div>
      {import.meta.env.VITE_ACCOUNT_PILOT==='1'&&<p className="ac-pilot">账号试点 · 仅限受邀邮箱，账号与开房授权独立于正式服。</p>}
      {m.noticeFailed&&<p role="alert">操作已生效，但未能确认所有安全提醒已发出。请检查收件箱和垃圾邮件，无需重复操作。</p>}
      {m.verifying&&<div className="ac-verifying" role="status"><Loader2 className="ac-spin"/><div>请在默认浏览器中验证<small>完成后会自动返回。也可在此取消。</small></div><button type="button" onClick={()=>void m.cancel()}>取消</button></div>}
      {m.recovery?<RecoverySecret m={m}/>:confirm?<div className="ac-confirm"><h3>{confirm.title}</h3><p>{confirm.note}</p>
        <div className="ac-line"><button onClick={()=>ask(undefined)}>取消</button><button className="ac-primary" disabled={busy} onClick={accept}>确认</button></div></div>:<>
      {!user?<>{import.meta.env.VITE_DEVICE_TEST==='1'&&import.meta.env.VITE_ROOM_COORDINATOR==='http://127.0.0.1:3407'&&
        <p>本机体验 · 验证码见模拟收件箱</p>}
        {m.policy?.mailEnabled&&!legacy?<MailLogin m={m} nickname={nickname} done={()=>tab('profile')} password={()=>{setLegacy(true);tab('login')}}/>:
        <>{m.policy?.mailEnabled?<button className="ac-quiet" onClick={()=>{setLegacy(false);tab('login')}}>返回邮箱登录</button>:
          <p>已有账号请使用密码登录。当前节点暂未开放邮箱注册。</p>}
        <form key={page} onSubmit={submit}>
          <label>影院 ID<input name="handle" autoComplete="username" required maxLength={24} pattern="[a-zA-Z][a-zA-Z0-9_]{3,23}" placeholder="输入固定 ID，不含 @"/></label>
          <Password/>
          <label>设备备注（可选）<input name="label" maxLength={32} placeholder="例如 · 宿舍电脑" autoComplete="off"/></label>
          <Trust m={m}/>
          {primary('登录')}
        </form></>}
        <button className="ac-quiet" onClick={close}>继续以游客身份使用 <ChevronRight/></button>
      </>:<>
        <div className="ac-tabs">{([['profile','个人资料'],['devices','设备管理'],[user.mailEnabled?'security':'password','安全']] as const).map(([p,label])=>
          <button key={p} aria-pressed={page===p||p==='security'&&page==='password'||p==='devices'&&page==='link'} disabled={busy} onClick={()=>tab(p as Page)}>{label}</button>)}</div>
        {page==='profile'&&<div className="ac-profile"><AvatarPreview identity={user.profile.nickname} avatar={applyFavoriteTeam(m.draft.avatar,team)} portrait/>
          <form key={user.id} onSubmit={submit}>
            <div className="ac-user"><small>固定影院 ID</small><small><Cloud/>{m.blocked?'等待同步':m.dirty?'正在同步':'已同步'}</small></div>
            <strong className="ac-id" dir="ltr">{user.handle}</strong>
            <label>影院昵称<input key={user.profile.nickname} name="nickname" maxLength={20} defaultValue={user.profile.nickname} required placeholder="可重名，最多 20 个字符"/></label>
            <div className="ac-team">{team?<img src={team.logoUrl} alt=""/>:<CircleUserRound/>}{team?.name||'未选择主队'}</div>
            <p>昵称可以重复，改名不影响 ID 和开房权限。进房可临时改名，主队和造型自动同步。</p>
            {primary('保存个人资料')}
            <button className="ac-quiet" type="button" onClick={()=>ask({action:'me',title:'载入已同步的资料？',note:'会替换本机未保存的昵称和造型。'})}><RefreshCw/>重新载入资料</button>
          </form></div>}
        {page==='devices'&&<><h3>登录设备</h3>
          {user.sessions.map(s=><div className="ac-line" key={s.id}><Monitor/><div><strong>{s.label}{!!s.trusted?' · 已信任':''}</strong><small>最近使用 · {date(s.seen)}</small></div>
            {s.id===user.current?<small>本机</small>:<button disabled={busy} onClick={()=>ask({action:'dismiss',id:s.id,title:'退出这台设备？',note:s.label+' 下次访问账号时需要重新登录。'})}>退出</button>}</div>)}
          <h3>智能开房权限</h3><p>{user.mailEnabled?'权限跟随账号，换电脑登录即可使用。注册邀请码不含开房权限。':'关联只用于管理现有授权，不会授予、转移或撤销开房资格。'}</p>
          {user.links.map(d=><div className="ac-line" key={d.id}><KeyRound/><div><strong>{d.active?'已授权':'已失效'} · {d.id.slice(-6)}</strong><small>关联于 {date(d.linked)}</small></div>
            {!user.mailEnabled&&<button disabled={busy} onClick={()=>ask({action:'unlink',id:d.id,title:'解除关联？',note:'原设备仍可按现有授权开房。'})}><Unlink/>解绑</button>}</div>)}
          <button className="ac-quiet" disabled={busy} onClick={()=>tab('link')}><Link2/>{user.mailEnabled?'绑定开房授权':'关联本机开房授权'}</button>
        </>}
        {page==='security'&&<Safety m={m} pass={()=>tab('password')} done={()=>tab('profile')}/>}
        {page==='link'&&<form onSubmit={submit}>{user.mailEnabled?<><h3>绑定开房授权</h3><p>填写管理员发放的开房授权码。已有旧版授权的电脑可留空，确认后原授权将转到当前账号。</p>
            <label>开房授权码<input name="invitation" maxLength={40} placeholder="SS- 开头，区别于账号邀请码" autoComplete="off"/></label></>:<h3>关联本机开房授权</h3>}
          {byMail?<CodeInput m={m} purpose="link"/>:<Password title="确认账号密码"/>}{!!user.passkeys?.length&&<small>提交后需在浏览器中验证通行密钥。</small>}{primary('确认关联')}</form>}
        {page==='password'&&<form onSubmit={submit}><p>修改后其他设备将退出登录。影院账号与视频平台、管理中心的密码互相独立。</p>
          {byMail?<CodeInput m={m} purpose="password"/>:<Password/>}<Password field="next" title="新密码" fresh/><Password field="again" title="确认新密码" fresh/><Trust m={m}/>{!!user.passkeys?.length&&<small>提交后需在浏览器中验证通行密钥。</small>}{primary('更新密码')}</form>}
        <button className="ac-quiet" disabled={busy} onClick={()=>ask({action:'logout',title:'退出影院账号？',note:'退出后恢复本机原有的游客资料。未同步的改动将丢失。'})}><LogOut/>退出登录</button>
      </>}
      {m.error?<p role="alert">{m.error}</p>:note&&<p className="ac-message" role="status"><Check/>{note}</p>}
      {(m.offline||m.error&&m.sessionError)&&<button className="ac-quiet" onClick={()=>ask({action:'forget',title:'清除本机登录记录？',note:'仅清除本机凭据。服务端会话仍可能有效，可在另一台设备上退出此会话。'})}>清除本机登录记录</button>}
      {!user&&<small className="ac-foot"><ShieldCheck/>仅信任的电脑会由 Windows 加密保存登录凭据</small>}
      </>}
    </dialog>}
  </>
}
