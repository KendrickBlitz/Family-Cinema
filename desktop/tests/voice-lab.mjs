// Interactive, local-only Windows QA. Keep this separate from all release builds.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {voiceLab} from '../../server/tests/helpers/voiceLab.mjs';

const root=resolve(process.argv.includes('--ui13')?'data/ui13-lab/SyncStage3D':'data/audio-lab/SyncStage3D');
const bin=join(root,'resources/bin/livekit-server.exe');
const assets=join(root,'resources/web-dist/assets');
const off=[],mailboxes=new Set();
const check=process.argv.includes('--check');
const email='movie@example.test';
const host='http://127.0.0.1:3407';
// Keep test PINs out of command lines, files, stdout and the clipboard.
function popup(message){
  const ui=spawn('powershell.exe',['-NoProfile','-NonInteractive','-STA','-Command',
    '[Console]::InputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName PresentationFramework; '+
    '[void][Windows.MessageBox]::Show([Console]::In.ReadToEnd(),"SyncStage 3D · 本机模拟收件箱","OK","Information")'],
    {windowsHide:true,stdio:['pipe','ignore','ignore']});
  mailboxes.add(ui);
  ui.on('error',()=>mailboxes.delete(ui));
  ui.on('close',()=>mailboxes.delete(ui));
  ui.stdin.on('error',()=>{});
  ui.stdin.end(message);
  return ui;
}

try{
  const js=await readFile(join(assets,(await readdir(assets)).find(f=>/^index-.*\.js$/.test(f))),'utf8');
  assert(js.includes(host)&&js.includes('模拟收件箱')&&!/window\.(avLab|fakeSources|fixtureSock|navLab|applyDemo)/.test(js));
  const ctx=await voiceLab({after:fn=>off.unshift(fn)},bin);
  ctx.enable();
  const r=await ctx.login(email,ctx.invite(),{nickname:'本机放映员'});
  assert.equal(r.statusCode,200);
  const {token}=r.json();
  const grant=ctx.grants.issue('lab');
  const link=await ctx.call('link',{invitation:grant.code,code:await ctx.code('link',email,token)},token);
  assert.equal(link.statusCode,200);
  // Age setup messages in the transient DB so the first manual login is not rate limited.
  ctx.db.exec('UPDATE account_mail_usage SET at=at-61000');
  ctx.letters.length=0;
  let pin;
  ctx.transport.accepts=to=>to===email;
  ctx.transport.send=async m=>{
    if(m.to!==email)throw Error('Test mailbox only');
    const value=m.text.match(/\b[0-9]{6}\b/)?.[0]??m.text.match(/[0-9]{6}/)?.[0];
    if(!value)return;
    if(check)pin=value;
    else popup('本机试用账号　'+email+'\n\n本次登录验证码　'+value+'\n\n仅限临时房间，关闭播放器后账号将清除。');
  };
  assert.equal(await ctx.listen(3407),host);
  if(check){
    assert.equal((await ctx.call('sendCode',{purpose:'emailLogin',email})).statusCode,200);
    assert(pin);
    const login=await ctx.call('emailLogin',{email,code:pin});
    assert.equal(login.statusCode,200);
    const room=await ctx.room(login.json().token);
    assert(room.statusCode>=200&&room.statusCode<300);
    console.log('Local inbox, login, grant and room verified');
  }else{
    const dir=await mkdtemp(join(tmpdir(),'cinema-audio-'));
    off.unshift(()=>rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:300}));
    const app=spawn(join(root,'SyncStage3D.exe'),[],{cwd:root,stdio:'ignore',env:{
      ...process.env,APPDATA:dir,LOCALAPPDATA:dir,WEBVIEW2_USER_DATA_FOLDER:join(dir,'web'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'',SYNCSTAGE_UPDATE_URL:host+'/non-update'
    }});
    const [code]=await once(app,'close');
    assert.equal(code,0);
  }
}catch{
  if(check)console.error('Local voice lab validation failed');
  else await once(popup('本机体验启动失败或已在运行。请检查本机试用目录及端口是否可用。'),'close');
  process.exitCode=1;
}finally{
  for(const ui of mailboxes)ui.kill();
  for(const clean of off)try{await clean()}catch{process.exitCode=1}
}
