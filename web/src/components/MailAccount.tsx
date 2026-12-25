import {useEffect,useState,type FormEvent} from 'react';
import {ArrowRight,ChevronRight,Fingerprint,KeyRound,Mail,RefreshCw,ShieldCheck} from 'lucide-react';
import type {AccountModel} from '../hooks/useCinemaAccount';

type Purpose='keyAdd'|'emailLogin'|'recoverEmail'|'bindEmail'|'changeEmail'|'password'|'recoveryKey'|'link';
export function CodeInput({m,purpose,title='邮箱验证码',field='code'}:{
  m:AccountModel;purpose:Purpose;title?:string;field?:string
}){
  const [left,setLeft]=useState(0);
  const [sent,setSent]=useState('');
  useEffect(()=>{
    if(!left)return;
    const id=setTimeout(()=>setLeft(left-1),1000);
    return ()=>clearTimeout(id);
  },[left]);
  async function send(form:HTMLFormElement){
    const input=form.elements.namedItem('email') as HTMLInputElement|null;
    const needsInput=['bindEmail','emailLogin','recoverEmail'].includes(purpose);
    if(needsInput&&input&&!input.reportValidity())return;
    const email=needsInput?input?.value:m.user?.email;
    setSent('');
    if(await m.run('sendCode',{purpose,email})){
      setSent(email||'绑定邮箱');setLeft(60);
      (form.elements.namedItem(field) as HTMLInputElement)?.focus();
    }
  }
  return <div><label>{title}<span className="ac-code">
    <input required name={field} autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} placeholder="6 位数字"/>
    <button type="button" disabled={m.busy||left>0} onClick={e=>void send(e.currentTarget.form!)}>{left?left+' 秒':'获取验证码'}</button>
  </span></label>{sent&&<small role="status">已发至 {sent} · 5 分钟内有效</small>}</div>
}
function Email({title='邮箱地址'}:{title?:string}){
  return <label>{title}<input name="email" type="email" required maxLength={254} placeholder={import.meta.env.VITE_DEVICE_TEST==='1'?'movie@example.test':'name@example.com'} autoComplete="email" spellCheck={false}/></label>
}
export function Trust({m}:{m:AccountModel}){
  const active=m.user?.sessions.find(x=>x.id===m.user?.current);
  return <label className="ac-trust"><input type="checkbox" name="trusted" defaultChecked={!!active?.trusted}/>
    <span>信任这台电脑<small>90 天未使用需重新验证，请勿在公共电脑勾选</small></span></label>
}

export function MailLogin({m,nickname,password,done}:{m:AccountModel;nickname:string;password:()=>void;done:()=>void}){
  const [recover,setRecover]=useState(false);
  const [ticket,setTicket]=useState('');
  const invited=!!ticket;
  const [hint,setHint]=useState('');
  const valid=/^SSA-[A-Za-z0-9_-]{20,76}$/.test(ticket);
  function paste(value:string){
    const found=value.match(/(?:^|[^A-Za-z0-9_-])(SSA-[A-Za-z0-9_-]{20,76})(?![A-Za-z0-9_-])/g);
    setTicket(found?.length===1?found[0].slice(found[0].indexOf('SSA-')):value.trim().slice(0,80));
  }
  useEffect(()=>{
    setHint('');
    if(!valid||recover)return;
    let active=true;
    const timer=setTimeout(async()=>{
      try{
        const r=await m.inspectInvite(ticket);
        if(!active)return;
        const t=r?.ticket;
        setHint(t?((t.hostDays==null?'普通注册':t.hostDays?'含 '+t.hostDays+' 天开房权限':'含长期开房权限')+' · '+new Date(t.expires).toLocaleString('zh-CN')+' 前使用'):
          r?.ticket===null?'邀请已过期、已使用或无效。已有账号可清空后登录。':'暂时无法核对邀请，提交时将再次验证。');
      }catch{if(active)setHint('暂时无法核对邀请，提交时将再次验证。')}
    },450);
    return ()=>{active=false;clearTimeout(timer)};
  },[ticket,recover]);
  const mode=m.policy?.registration;
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const data=Object.fromEntries(new FormData(e.currentTarget));
    const profile=recover?{}:{...m.draft,nickname:nickname.trim().slice(0,20)};
    if(typeof data.nickname==='string')data.nickname=data.nickname.trim();
    if(await m.run(recover?'recoverEmail':'emailLogin',{...profile,...data,trusted:data.trusted==='on'}))done();
  }
  return <>
    {!recover&&m.policy?.passkeys&&<button className="ac-pass-login" disabled={m.busy} type="button" onClick={async e=>{
      const box=e.currentTarget.parentElement?.querySelector<HTMLInputElement>('input[name=trusted]');
      if(await m.run('keyLogin',{trusted:!!box?.checked}))done();
    }}><Fingerprint/><span>使用通行密钥登录<small>本机解锁或用手机扫码</small></span><ChevronRight/></button>}
    <div className="ac-intro"><span>{recover?<KeyRound/>:<Mail/>}</span>
      <div><strong>{recover?'使用一次性恢复码':'用邮箱继续'}</strong>
      <small>{recover?'适用于邮箱或密钥丢失。验证可用邮箱后保留人物和开房权限，原密钥、密码、恢复码和全部旧登录立即失效。':
        mode==='closed'?'仅限已绑定邮箱。新账号注册暂未开放。':
        '新用户凭邀请注册，系统分配固定影院 ID。昵称可随时修改。'}</small></div></div>
    <form key={recover?'recover':'email'} onSubmit={submit}>
      {recover&&<label>影院恢复码<input name="recovery" type="password" required placeholder="SSR-…" autoComplete="off" maxLength={64}/></label>}
      <Email title={recover?'可用邮箱 · 可沿用原邮箱':'邮箱地址'}/>
      {!recover&&mode==='invite'&&<>
        <label>注册邀请码 · 已有账号可留空<span className="ac-code"><input name="invitation" value={ticket} autoComplete="off" maxLength={80} placeholder="SSA- 开头，可粘贴邀请消息"
          onPaste={e=>{e.preventDefault();paste(e.clipboardData.getData('text'))}} onChange={e=>setTicket(e.currentTarget.value.trim())}/>
          <button type="button" onClick={async()=>{try{paste(await navigator.clipboard.readText())}catch{setHint('请在输入框内按 Ctrl + V 粘贴')}}}>粘贴</button></span>
          <small className="ac-hint" role="status">{invited&&!valid?(ticket.startsWith('SS-')?'这是开房授权码，请在登录后到设备管理绑定。':'请填写完整的 SSA- 注册邀请。'):hint||'仅新账号使用邀请。注册后请保存一次性恢复码。'}</small></label>
        {invited&&<label>影院昵称 · 可选<input name="nickname" autoComplete="nickname" maxLength={20} defaultValue={nickname.trim().slice(0,20)} placeholder="留空自动取名，可重名"/></label>}
      </>}
      <CodeInput m={m} purpose={recover?'recoverEmail':'emailLogin'}/>
      <Trust m={m}/>
      <button className="ac-primary" disabled={m.busy}>{recover?'恢复并退出其他设备':'继续'}<ArrowRight/></button>
    </form>
    <div className="ac-alternatives"><button disabled={m.busy} onClick={password}>账号密码登录</button>
      <button disabled={m.busy} onClick={()=>{setTicket('');setRecover(!recover);m.resetError()}}>{recover?'返回邮箱登录':'找回账号'}</button></div>
    {!recover&&<small className="ac-help">忘记密码？直接用已绑定邮箱登录。</small>}
  </>
}

function KeyManager({m,back}:{m:AccountModel;back:()=>void}){
  const keys=m.user!.passkeys!;
  const [notice,setNotice]=useState('');
  const [edit,set]=useState<{action:'keyAdd'|'keyRename'|'keyDelete';id?:string;label:string}>();
  const date=(t:number)=>new Date(t).toLocaleDateString('zh-CN');
  if(edit){
    const add=edit.action==='keyAdd',remove=edit.action==='keyDelete';
    return <form onSubmit={async e=>{
      e.preventDefault();
      const data=Object.fromEntries(new FormData(e.currentTarget));
      if(await m.run(edit.action,{...data,id:edit.id})){
        setNotice(add?'已绑定，可使用通行密钥登录。':remove?'已移除，其他设备已退出。':'名称已更新。');
        set(undefined);
      }
    }}>
      <h3>{add?'添加通行密钥':remove?'移除通行密钥？':'重命名通行密钥'}</h3>
      {remove?<p>移除「{edit.label}」后，其他登录设备将退出。{keys.length===1?'之后可用邮箱登录。':''}系统密码管理器中的副本需自行清理。</p>:
        <label>密钥名称<input required name="name" defaultValue={edit.label} maxLength={32} placeholder="例如 · 我的手机"/></label>}
      {add&&!keys.length?<><p>先验证绑定邮箱，再在浏览器中选择保存位置。刚收到验证码时，请间隔 60 秒再获取。请勿在共享设备上保存。</p>
        <CodeInput m={m} purpose="keyAdd"/></>:<p>请在浏览器中用已绑定的通行密钥确认。{add?'随后选择保存新密钥的位置。':''}</p>}
      <button className="ac-primary" disabled={m.busy}><Fingerprint/>{remove?'验证并移除':add?'继续到浏览器':'验证并保存'}</button>
      <button type="button" disabled={m.busy} onClick={()=>{m.resetError();set(undefined)}}>取消</button>
    </form>
  }
  return <>
    <div className="ac-intro"><span><Fingerprint/></span><div><strong>通行密钥</strong>
      <small>用电脑或手机解锁登录。建议在另一台设备上保留备用密钥，并妥善保存恢复码。</small></div></div>
    {notice&&<p className="ac-message" role="status"><ShieldCheck/>{notice}</p>}
    {keys.map(k=><div className="ac-line ac-key-row" key={k.id}><div><strong>{k.label}</strong>
      <small>{k.used?'上次使用 · '+date(k.used):'添加于 '+date(k.created)+' · 暂未使用'}</small></div>
      <button disabled={m.busy} onClick={()=>set({...k,action:'keyRename'})}>改名</button>
      <button disabled={m.busy} onClick={()=>set({...k,action:'keyDelete'})}>移除</button></div>)}
    {keys.length<8&&<button type="button" className="ac-primary ac-key-new" disabled={m.busy} onClick={()=>set({action:'keyAdd',label:''})}>添加通行密钥</button>}
    <button className="ac-quiet" onClick={back}>返回安全设置</button>
  </>
}

export function Safety({m,pass,done}:{m:AccountModel;pass:()=>void;done:()=>void}){
  const u=m.user!;
  const [flow,set]=useState<'changeEmail'|'recoveryKey'|'keys'>();
  function go(next?:typeof flow){m.resetError();set(next)}
  if(flow==='keys')return <KeyManager m={m} back={()=>go()}/>;
  if(!flow)return <>
    <div className="ac-intro"><span><ShieldCheck/></span><div><strong>{u.email||'尚未绑定邮箱'}</strong>
    <small>登录、换绑与安全提醒</small></div></div>
    <div className="ac-line"><Mail/><div><strong>登录邮箱</strong><small>{u.email?'换绑需要验证新旧邮箱':'使用当前密码验证身份'}</small></div><button onClick={()=>go('changeEmail')}>{u.email?'更换':'绑定'}<ChevronRight/></button></div>
    {u.email&&u.passkeys&&<div className="ac-line"><Fingerprint/><div><strong>通行密钥</strong><small>{u.passkeys.length?'已绑定 '+u.passkeys.length+' 把 · 可免验证码登录':'用电脑或手机解锁，免输验证码'}</small></div>
      <button className="ac-keys" disabled={m.busy} onClick={()=>go('keys')}>{u.passkeys.length?'管理':'设置'}<ChevronRight/></button></div>}
    {u.email&&<div className="ac-line"><RefreshCw/><div><strong>一次性恢复码</strong><small>丢失邮箱时可用，换发后旧码失效</small></div><button onClick={()=>go('recoveryKey')}>{u.hasRecovery?'换发':'生成'}</button></div>}
    <div className="ac-line"><KeyRound/><div><strong>账号密码</strong><small>可选，邮箱登录无需设置</small></div><button onClick={pass}>{u.hasPassword?'更改':'设置'}</button></div>
  </>;
  const swap=flow==='changeEmail';
  return <form onSubmit={async e=>{
    e.preventDefault();const data=Object.fromEntries(new FormData(e.currentTarget));
    if(await m.run(flow,{...data,trusted:data.trusted==='on'}))done();
  }}>
    <h3>{swap?(u.email?'更换登录邮箱':'绑定登录邮箱'):'换发恢复码'}</h3>
    <p>确认后其他设备将退出，原恢复码作废。请离线保存新码。</p>
    {u.email?<CodeInput m={m} purpose={flow} title="当前邮箱验证码"/>:
      <label>当前密码<input required name="password" type="password" autoComplete="current-password"/></label>}
    {swap&&<><Email title="新邮箱"/><CodeInput m={m} purpose="bindEmail" field="newCode" title="新邮箱验证码"/></>}
    {!!u.passkeys?.length&&<small>提交后还需在浏览器验证已绑定的通行密钥。</small>}
    <Trust m={m}/>
    <button className="ac-primary" disabled={m.busy}>确认并生成新恢复码</button>
    <button type="button" disabled={m.busy} onClick={()=>go()}>取消</button>
  </form>
}

export function RecoverySecret({m}:{m:AccountModel}){
  return <div className="ac-secret"><KeyRound/><h3>保存你的影院恢复码</h3>
    <p>失去邮箱时，持有这串代码的人可以将账号转到新邮箱。请存入个人密码管理器，切勿分享或截图发给他人。</p>
    <code>{m.recovery}</code>
    <small>仅显示这一次。使用或换发后失效，不能用于开房。</small>
    {m.user?.passkeys?.length===0&&<p>保存后，可在「安全 → 通行密钥」绑定电脑或手机，下次免输验证码。</p>}
    <button className="ac-primary" onClick={m.ackRecovery}>我已妥善保存</button>
  </div>
}
