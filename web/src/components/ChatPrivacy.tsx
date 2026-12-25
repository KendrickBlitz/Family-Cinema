import {useState} from 'react';
import {usePanelBack} from './SpatialPanel';
import {ArrowLeft,Monitor,ShieldCheck} from 'lucide-react';
import type {Chat} from '../hooks/useCinemaChat';

export function PairDevice({chat}:{chat:Chat}){
  const [busy,setBusy]=useState(false);
  const code=chat.reply.other?.code;
  return <div className="ac-confirm">
    <h3>连接这台电脑</h3>
    <p>在已启用的电脑打开「好友 → 消息 → 私聊设置 → 设备」，输入本机核对码。两台电脑完成核对后同步新消息，旧记录留在原机。</p>
    {code?<><code>{code}</code><p>10 分钟内有效。请勿将核对码发给其他人。</p>
      <button className="ac-primary" onClick={()=>void chat.request('sync')}>已在另一台电脑批准</button></>:
      <button className="ac-primary" disabled={busy} onClick={async()=>{setBusy(true);await chat.request('join');setBusy(false)}}>申请连接</button>}
    <p>若原设备已丢失，请先在账号设备管理中退出丢失设备，再重新登录。</p>
  </div>;
}

export function ChatPrivacy({chat,close}:{chat:Chat;close:()=>void}){
  const {reply:r,request}=chat;
  const [tab,select]=useState<'privacy'|'devices'>(r.unverified||r.pending?.length?'devices':'privacy');
  const [busy,setBusy]=useState(false);
  const [note,setNote]=useState('');
  const [revoke,ask]=useState('');
  const [code,input]=useState('');
  const [accept,allow]=useState(r.settings?.accept??true);
  const [offline,store]=useState(r.settings?.offline??true);
  const [receipt,choose]=useState(r.settings?.receipt??'none');
  const [revision,update]=useState(r.settings?.revision);
  const [local,change]=useState(r.local??{quiet:false,cinema:true,days:0});
  const [confirm,warn]=useState(false);
  usePanelBack(!!(revoke||confirm||busy),()=>{
    if(!busy){ask('');warn(false)}
  });
  async function run(...args:Parameters<typeof request>){
    if(busy)return;
    setBusy(true);setNote('');
    try{return await request(...args)}finally{setBusy(false)}
  }
  async function save(){
    if(revision!==r.settings?.revision){setNote('其他设备已更新设置，请重新打开私聊设置后再保存。');return}
    if(!confirm&&((!accept&&r.settings?.accept)||(!offline&&r.settings?.offline)||local.days>0&&local.days!==r.local?.days)){warn(true);return}
    if(accept!==r.settings?.accept||offline!==r.settings?.offline||receipt!==r.settings?.receipt){
      const res=await run('preferences',{accept,offline,receipt,revision});
      if(!res||res.error)return;
      update(res.settings?.revision);
    }
    if(await run('local',{local})){warn(false);setNote('私聊偏好已保存')}
  }
  return <div className="dm-settings">
    <div className="dm-head">
      {!r.unverified&&<button aria-label="返回私聊" onClick={close}><ArrowLeft/></button>}
      <div><strong>私聊设置</strong></div>
      {!r.unverified&&<button className="dm-invite" aria-pressed={tab==='privacy'} onClick={()=>select('privacy')}>隐私</button>}
      <button className="dm-invite" aria-pressed={tab==='devices'} onClick={()=>select('devices')}>设备 {r.devices?.length}</button>
    </div>
    {tab==='privacy'&&!r.unverified?<fieldset disabled={busy} onChange={()=>{warn(false);setNote('')}}>
      <label>谁可以私聊我<select value={accept?'friends':'none'} onChange={e=>allow(e.target.value==='friends')}>
        <option value="friends">仅好友</option><option value="none">关闭私聊</option></select></label>
      <label>允许离线代收<input type="checkbox" checked={offline} disabled={!accept} onChange={e=>store(e.target.checked)}/></label>
      <label>发送回执<select value={receipt} disabled={!accept} onChange={e=>choose(e.target.value)}>
        <option value="none">不发送</option><option value="delivered">仅送达</option><option value="read">送达和已读</option></select></label>
      <p>以上设置跟随账号。{r.settings?.hidden?'当前已隐身，回执已暂停。':'隐身时暂停回执。'}关闭离线代收后，仅在设备连接时短时尝试投递。</p>
      <h3>仅本机</h3>
      <label>私聊免打扰<input type="checkbox" checked={local.quiet} onChange={e=>change({...local,quiet:e.target.checked})}/></label>
      <label>观影期间免打扰<input type="checkbox" checked={local.cinema} onChange={e=>change({...local,cinema:e.target.checked})}/></label>
      <p>免打扰隐藏提醒和外部角标，消息列表仍显示未读数。允许观影提醒时只显示“有新私信”，不显示名字和内容。</p>
      <label>记录保留时间<select value={local.days} onChange={e=>change({...local,days:Number(e.target.value)})}>
        {[0,7,30,90].map(n=><option key={n} value={n}>{n?n+' 天':'长期保存'}</option>)}</select></label>
      {confirm&&<p className="fc-feedback">关闭私聊或离线代收会清理待收消息。缩短保留时间会删除本机过期记录，无法恢复。</p>}
      {note&&<p role="status">{note}</p>}
      <button className="ac-primary" onClick={()=>void save()}>{confirm?'确认保存':'保存私聊设置'}</button>
    </fieldset>:<>
      {r.unverified&&<div className="ac-confirm">
        <h3>核对本人的设备组</h3><p>收发已暂停。检查下方设备，在每台电脑上比对相同号码。发现陌生设备请先移除。</p>
        <code>{r.deviceCode?.match(/.{8}/g)?.join(' ')}</code>
        <button className="ac-primary" disabled={busy} onClick={async()=>{const out=await run('verifyDevices',{identity:r.deviceCode});if(out?.enabled&&!out.unverified){close();void request('sync')}}}>号码一致，继续同步</button>
      </div>}
      <p>最多 4 台，仅同步连接后的新消息。移除后停止投递，原机已有内容仍保留。设备丢失时，请同时在账号中心退出该设备。</p>
      {r.devices?.map(d=><div className="fc-row" key={d.curve}>
        <div className="fc-identity"><Monitor/><span>{d.label||'Windows 电脑'}<small>{d.current?'本机':d.ready?'已启用':'等待连接'} · {d.curve.slice(-7)}</small></span></div>
        {!d.current&&(revoke===d.curve?<div className="fc-actions"><button onClick={()=>ask('')}>取消</button>
          <button disabled={busy} onClick={()=>void run('revoke',{target:d.curve})}>确认移除</button></div>:
          <button onClick={()=>ask(d.curve)}>移除</button>)}
      </div>)}
      {!r.unverified&&r.devices&&r.devices.length>1&&<details><summary>查看设备组号码</summary><code>{r.deviceCode?.match(/.{8}/g)?.join(' ')}</code></details>}
      {r.pending?.map(d=><div key={d.ref} className="ac-confirm">
        <h3>新设备申请 · {d.label||'Windows 电脑'}</h3>
        <p>只批准你手中的设备。请直接查看新设备上的 8 位号码。</p>
        <input aria-label="设备核对码" inputMode="numeric" autoComplete="off" maxLength={8} value={code} onChange={e=>input(e.target.value.replace(/\D/g,''))}/>
        <div className="fc-actions"><button disabled={busy} onClick={()=>void run('reject',{ref:d.ref})}>拒绝</button>
          <button disabled={busy||code.length!==8} onClick={async()=>{await run('approve',{ref:d.ref,code});input('')}}><ShieldCheck/>批准连接</button></div>
      </div>)}
    </>}
  </div>;
}
