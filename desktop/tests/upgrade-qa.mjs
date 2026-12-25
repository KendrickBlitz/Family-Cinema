// QA1. Run in the repository root after staging archives under data/releases.
// No public listener, no private signing key access, no changes to the installed app.
import fs from 'node:fs';
import path from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createHash,randomUUID,verify,createPublicKey} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';

const qa=path.resolve('data/qa1rc');
const mismatch=process.argv.includes('--mismatch');
const trial=mismatch||process.argv.includes('--trial');
const candidate=process.argv.includes('--signed-candidate');
assert(!(candidate&&trial),'Signed upgrades require the unmodified archived client');
function closeCopy(){
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    'Get-Process -Name SyncStage3D -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $env:QA_EXE} | ForEach-Object {if(-not $_.CloseMainWindow() -or -not $_.WaitForExit(4500)){$_.Kill()}};exit 0'],
    {windowsHide:true,env:{...process.env,QA_EXE:exe},stdio:'ignore'});
}
const after=candidate?'5.4.0':trial?'5.3.1':'5.3.0', before=trial||candidate?'5.3.0':'5.2.0';
const files=trial?path.join(qa,mismatch?'mismatch':'candidate'):path.resolve('data/releases/v'+after+'/hosted');
const manifest=JSON.parse(fs.readFileSync(path.join(files,'latest.json'),'utf8').replace(/^\uFEFF/,''));
assert.equal(manifest.version,after);
const zip=fs.readFileSync(path.join(trial?files:path.dirname(files),'SyncStage3D-patch-'+after+'.zip'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
assert.equal(hash(zip),manifest.patch.sha256);
if(trial){
  const key=fs.readFileSync(path.join(files,'test-public.txt'),'utf8').trim();
  const pub=createPublicKey({type:'spki',format:'der',key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),Buffer.from(key,'base64')])});
  assert(verify(null,Buffer.from(hash(zip),'hex'),pub,Buffer.from(manifest.patch.signature,'base64')));
  process.env.SYNCSTAGE_UPDATE_PUBKEY_B64=key;
}
fs.mkdirSync(qa,{recursive:true});
const run=fs.mkdtempSync(path.join(qa,'upgrade-')),base=path.join(run,'copy'),exe=path.join(base,'SyncStage3D.exe');
fs.cpSync(path.resolve('data/releases/v'+before+'/slim/SyncStage3D'),base,{recursive:true});
if(trial)fs.copyFileSync(path.join(qa,'old/desktop/target/debug/SyncStage3D.exe'),exe);
const profile=path.join(run,'profile');
fs.mkdirSync(profile);
const nonce=randomUUID();
let interrupted=false, downloads=0;
const server=createServer((req,res)=>{
  if(req.url==='/latest.json')return res.end(JSON.stringify(manifest));
  if(req.url!=='/patch.zip'){res.writeHead(404);return res.end()}
  downloads++;
  res.writeHead(200,{'Content-Length':zip.length});
  if(!interrupted){
    interrupted=true;
    res.write(zip.subarray(0,65536));
    setTimeout(()=>res.destroy(),100);
  }else res.end(zip);
});
const reserve=createServer().listen(0,'127.0.0.1');
await once(reserve,'listening');
const port=reserve.address().port;
reserve.close();
server.listen(0,'127.0.0.1');
await once(server,'listening');
const url='http://127.0.0.1:'+server.address().port;
manifest.patch.url=url+'/patch.zip';
let child,ws,seq=0;
async function until(label,fn,ms=22000){
  const end=Date.now()+ms;
  while(Date.now()<end){if(await fn())return;await wait(150)}
  throw Error('Timeout: '+label);
}
async function connect(version){
  await until('startup '+version,async()=>{
    try{
      const pages=await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(900)}).then(r=>r.json());
      const page=pages.find(p=>p.type==='page'&&p.url.startsWith('http://127.0.0.1:'));
      if(!page)return false;
      ws=new WebSocket(page.webSocketDebuggerUrl);
      await once(ws,'open',{signal:AbortSignal.timeout(1500)});
      if((await js('window.syncstageDesktop?.appVersion'))===version)return true;
      ws.close();
    }catch{ws?.close()}
    return false;
  });
  if(mismatch&&version===after){
    await until('mismatched UI rejected',()=>js("document.body.innerText.includes('版本不匹配')"));
    return;
  }
  await until('lobby '+version,()=>js("!!document.querySelector('.lobby-home, .lobby, .ac-trigger, [data-entry-stage]')||document.body.innerText.includes('加入')"));
}
async function js(expression){
  const id=++seq;
  ws.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));
  for(;;){
    const [msg]=await once(ws,'message',{signal:AbortSignal.timeout(20000)});
    const r=JSON.parse(msg.data);
    if(r.id!==id)continue;
    if(!r.result||r.result.exceptionDetails)throw Error('WebView command failed #'+id);
    return r.result.result.value;
  }
}
try{
  const initial=hash(fs.readFileSync(exe));
  const env={...process.env,APPDATA:profile,LOCALAPPDATA:profile,WEBVIEW2_USER_DATA_FOLDER:path.join(profile,'web'),
    SYNCSTAGE_UPDATE_URL:url+'/latest.json',HTTPS_PROXY:url,NO_PROXY:'127.0.0.1,localhost',
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--mute-audio --disable-background-networking --remote-debugging-port='+port};
  child=spawn(exe,[],{cwd:base,windowsHide:true,stdio:'ignore',env});
  await connect(before);
  console.log('Lobby ready',before);
  const update=await js('syncstageDesktop.checkForUpdate()');
  assert(update.ok&&update.available&&update.latestVersion===after,'Local manifest rejected');
  await js("localStorage.setItem('qa1-marker','"+nonce+"');localStorage.setItem('syncstage_look_sensitivity','112')");
  const hasPrepare=await js('!!syncstageDesktop.prepareUpdate');
  const prepare=hasPrepare?"syncstageDesktop.prepareUpdate('"+after+"')":"syncstageDesktop.downloadAndInstallUpdate()";
  assert.equal(await js(prepare+'.then(()=>false,()=>true)'),true);
  assert(interrupted&&hash(fs.readFileSync(exe))===initial);
  console.log('Interrupted download left old executable intact');
  if(hasPrepare)await js(prepare);
  const install=hasPrepare?"syncstageDesktop.installPreparedUpdate('"+after+"',true)":prepare;
  const start=Date.now();
  await js("window.qaFailed=false;"+install+".catch(()=>window.qaFailed=true);true");
  await until('old process exit',()=>child.exitCode!==null);
  assert.equal(child.exitCode,0);
  ws.close();await connect(after);
  if(mismatch){
    assert(fs.existsSync(path.join(base,'.syncstage-starting')));
    ws.close();closeCopy();
    child=spawn(exe,[],{cwd:base,windowsHide:true,stdio:'ignore',env});
    await connect(before);
    console.log('Mismatched UI rejected, prior lobby restored');
  }
  await wait(3200);
  const markers=['.syncstage-pending','.syncstage-starting','.syncstage-swapping'];
  assert(markers.every(f=>!fs.existsSync(path.join(base,f))));
  const persisted=await js("[localStorage.getItem('qa1-marker')==='"+nonce+"',localStorage.getItem('syncstage_look_sensitivity')==='112']");
  assert.deepEqual(persisted,[true,true]);
  if((trial&&!mismatch)||candidate){
    const backup=await js("syncstageDesktop.profileUpgrade('read').then(x=>[x.values.syncstage_look_sensitivity==='112',!('qa1-marker' in x.values),localStorage.getItem('syncstage_local_schema')==='2'])");
    assert.deepEqual(backup,[true,true,true]);
    console.log('Native backup, field filter and local schema verified');
  }
  const expected=trial?path.join(qa,'next/desktop/target/release/SyncStage3D.exe'):path.resolve('data/releases/v'+after+'/slim/SyncStage3D/SyncStage3D.exe');
  assert.equal(hash(fs.readFileSync(exe)),mismatch?initial:hash(fs.readFileSync(expected)));
  if(candidate){
    const dist=path.join(base,'resources/web-dist');
    const stamp=JSON.parse(fs.readFileSync(path.join(dist,'player-build.json'),'utf8'));
    assert.equal(stamp.version,after);
    for(const [name,digest] of Object.entries(stamp.files))assert.equal(hash(fs.readFileSync(path.join(dist,name))),digest);
    console.log('Installed web files verified',Object.keys(stamp.files).length);
  }
  assert.equal(downloads,2);
  console.log(JSON.stringify({before,after,trial,mismatch,persisted,downloads,confirmedMs:Date.now()-start}));
}finally{
  ws?.close();
  server.closeAllConnections();server.close();
  // The updater spawns a detached successor. Only close this isolated copy.
  closeCopy();
  if(child?.exitCode===null)child.kill();
}
