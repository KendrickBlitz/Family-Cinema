// Top-level browser only. No third-party scripts, cookies, analytics or session tokens.
export function passkeyPage(nonce:string){
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SyncStage · 通行密钥</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;font:15px/1.7 system-ui,"Microsoft YaHei",sans-serif;color:#202733;background:radial-gradient(ellipse at 20% 8%,#dbece9,transparent 60%),#ebecf1}
main{width:min(410px,92vw);padding:32px;border-radius:26px;background:#ffffffb8;box-shadow:0 22px 70px #23324814;border:1px solid #ffffff99}
small{display:flex;align-items:center;gap:10px;font:600 11px system-ui;letter-spacing:.16em}svg{width:30px;height:30px}
h1{font-size:23px;margin:30px 0 6px}p{opacity:.73;margin:0 0 25px;font-size:14px;overflow-wrap:anywhere}
button{width:100%;border:none;color:inherit;cursor:pointer;padding:12px;border-radius:12px;background:none;font:inherit}
button:first-of-type{background:#23303c;color:white;font-weight:600}button:disabled{opacity:.55;cursor:wait}
@media(prefers-color-scheme:dark){body{background:radial-gradient(ellipse at 20% 8%,#1b2b35,transparent 60%),#101216;color:#eef2f7}main{background:#21252cdb;border-color:#ffffff20}button:first-of-type{background:#e1eaf3;color:#202733}}
#phone{background:#7388a71c;border:1px solid #8293a743;display:flex;align-items:center;justify-content:center;gap:8px;margin-top:10px}
#phone[hidden]{display:none}#phone svg{width:18px;height:18px}
#help{font-size:12px;margin:14px 3px 3px;line-height:1.65}#cancel{font-size:13px;opacity:.78}
button:focus-visible{outline:3px solid #4a99bc;outline-offset:3px}
</style>
<main><small><svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="2" y="5" width="28" height="22" rx="6"/><path d="M8 16h4l3-6 3 12 3-6h3"/></svg> SYNCSTAGE　/　ACCOUNT</small>
<h1>通行密钥</h1><p role="status">正在准备安全验证…</p><button disabled>继续验证</button><button id="phone" hidden><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18h4"/></svg><span>用手机扫码</span></button>
<p id="help" hidden>电脑和手机都请开启蓝牙并联网。选择「其他设备」或手机选项，用系统相机扫描系统显示的二维码。仅扫描自己发起的请求。</p>
<button id="cancel">取消并返回</button></main>
<script nonce="${nonce}">
'use strict';
const [id,port,state]=location.hash.slice(1).split('.');
history.replaceState(null,'',location.pathname);
const title=document.querySelector('h1'),note=document.querySelector('p'),go=document.querySelector('button'),cancel=document.querySelector('#cancel');
const phone=document.querySelector('#phone'),help=document.querySelector('#help');
const valid=/^[a-f0-9]{64}$/;
const ready=valid.test(id)&&valid.test(state)&&/^[1-9][0-9]{3,4}$/.test(port)&&+port>1023&&+port<=65535;
function finish(ticket){
 if(!ready)return;
 location.replace('http://127.0.0.1:'+port+'/complete#'+state+'.'+ticket);
}
let stopped=false;
cancel.onclick=()=>{stopped=true;finish('cancel')};
async function call(action,params){
 const r=await fetch(location.pathname+'/browser',{method:'POST',credentials:'omit',redirect:'error',
  headers:{'Content-Type':'application/json'},body:JSON.stringify({id,action,...params})});
 if(!r.ok)throw Error();
 return r.json();
}
async function start(){
 if(!ready){cancel.hidden=true;throw Error()}
 const o=await call('options');
 const names={keyLogin:'登录影院账号',keyAdd:'添加通行密钥',keyDelete:'移除通行密钥',keyRename:'重命名通行密钥',changeEmail:'更换邮箱',recoveryKey:'换发恢复码',link:'绑定开房权限',password:'更新密码'};
 title.textContent=names[o.purpose];
 if(!window.PublicKeyCredential?.parseCreationOptionsFromJSON||!PublicKeyCredential.parseRequestOptionsFromJSON){
  note.textContent='当前浏览器不支持此功能。请更新默认浏览器，登录也可使用邮箱。';go.hidden=true;return;
 }
 note.textContent=(o.name?'密钥「'+o.name+'」。':'')+(o.create&&o.get?'先验证已绑定的密钥，再选择保存新密钥的位置。':o.create?'选择此设备或手机保存通行密钥。':'可按系统提示使用本机解锁、手机或安全密钥。')+' 仅确认你刚在本机影院发起的操作。';
 go.disabled=false;phone.hidden=false;help.hidden=false;
 let auth;
 function options(data,mobile,create){
  const options=create?PublicKeyCredential.parseCreationOptionsFromJSON(data):PublicKeyCredential.parseRequestOptionsFromJSON(data);
  // The browser owns the QR and proximity check. Keep other authenticators available.
  if(mobile)options.hints=['hybrid'];
  return options;
 }
 async function verify(mobile){
  if(go.disabled||stopped)return;
  go.disabled=true;phone.disabled=true;
  const adding=!!o.create&&(!o.get||!!auth);
  const caption=adding?'保存到手机':'用手机扫码';
  try{
   if(o.get&&!auth){
    auth=(await navigator.credentials.get({publicKey:options(o.get,mobile,false)})).toJSON();
    if(stopped)return;
    if(o.create){
     note.textContent='请选择新密钥的保存位置，原密钥和新密钥会一起提交验证。';
     go.textContent='创建新密钥';phone.querySelector('span').textContent='保存到手机';
     go.disabled=false;phone.disabled=false;return;
    }
   }
   const registration=o.create?(await navigator.credentials.create({publicKey:options(o.create,mobile,true)})).toJSON():undefined;
   if(stopped)return;
   const r=await call('answer',{auth,registration});
   if(!valid.test(r.ticket))throw Error();
   if(!stopped)finish(r.ticket);
  }catch(e){
   if(stopped)return;
   if(e.name==='NotAllowedError'||e.name==='AbortError'||e.name==='InvalidStateError'){
    note.textContent=e.name==='InvalidStateError'?'此设备已有密钥，请选择其他设备。':'验证已取消或设备不可用。可重试或改用其他设备。若已超时，请返回影院重新发起。';
    go.disabled=false;phone.disabled=false;phone.querySelector('span').textContent=caption;return;
   }
   go.hidden=true;phone.hidden=true;help.hidden=true;
   note.textContent='未能完成验证，请返回影院确认结果。若密钥未保存到账号，请在系统中清理本次创建的副本后重试。';
  }
 }
 if(o.create&&!o.get)phone.querySelector('span').textContent='保存到手机';
 go.onclick=()=>verify(false);phone.onclick=()=>verify(true);
}
start().catch(()=>{note.textContent='请求无效或已过期，请从影院重新发起。';go.hidden=true});
</script></html>`;
}
