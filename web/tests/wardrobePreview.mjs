import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
// Isolated Windows preview. No real room, device access, installation or HDR switch.
const root=path.resolve(process.env.SETTINGS_RESULTS||'data/wardrobe-preview');
fs.mkdirSync(root,{recursive:true});
assert.ok(process.env.SRE_APP,'Set SRE_APP to an isolated build targeting loopback port 3407');
const app=path.resolve(process.env.SRE_APP);
import {fixture} from '../../server/tests/helpers/accountFixture.mjs';
const callbacks=[],children=[],sockets=[];
const f=await fixture({after:c=>callbacks.push(c)},{friendsMode:'off',privateChat:false});
const email='wardrobe-13@example.test',origin='http://127.0.0.1:3407';
async function client(){
  const dir=fs.mkdtempSync(path.join(root,'hall-'));
  const server=net.createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  await new Promise(done=>server.close(done));
  const child=spawn(path.join(app,'SyncStage3D.exe'),[],{cwd:app,windowsHide:true,stdio:'ignore',env:{
    ...process.env,LOCALAPPDATA:dir,APPDATA:dir,WEBVIEW2_USER_DATA_FOLDER:path.join(dir,'user'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --mute-audio --remote-debugging-port='+port}});
  children.push(child);
  let socket;
  let page;
  for(let i=0;i<120&&!page;i++){
    await sleep(100);
    try{page=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.type==='page'&&p.url!=='about:blank')}catch{}
  }
  if(!page)throw Error('Test shell did not open');
  socket=new WebSocket(page.webSocketDebuggerUrl);
  await once(socket,'open');sockets.push(socket);
  let seq=0;
  const js=(expression,method='Runtime.evaluate',params)=>new Promise((resolve,reject)=>{
    const id=++seq;
    const timer=setTimeout(()=>reject(Error('CDP timeout')),45000);
    function read(e){
      const msg=JSON.parse(e.data);
      if(msg.id!==id)return;
      clearTimeout(timer);socket.removeEventListener('message',read);
      if(msg.error||msg.result.exceptionDetails)reject(Error(msg.result?.exceptionDetails?.exception?.description||JSON.stringify(msg.error)));
      else resolve(msg.result.result?.value??msg.result);
    }
    socket.addEventListener('message',read);
    socket.send(JSON.stringify({id,method,params:params??{expression,returnByValue:true,awaitPromise:true}}));
  });
  const resize=async(width,height,deviceScaleFactor=1)=>{
    await js(null,'Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor,mobile:false});
    await sleep(130);
  };
  const click=async selector=>{
    await js('document.querySelector('+JSON.stringify(selector)+').click()');await sleep(90);
  };
  const capture=async tag=>{
    const clip=await js('(()=>{const {x,y,width,height}=document.querySelector(".ss-settings").getBoundingClientRect();return {x,y,width,height,scale:1}})()');
    const shot=await js(null,'Page.captureScreenshot',{format:'png',clip});
    fs.writeFileSync(path.join(root,tag+'.png'),Buffer.from(shot.data,'base64'));
  };
  await resize(1280,900);
  await sleep(1500);
  const code=await f.code('emailLogin',email);
  const done=await js('window.syncstageDesktop.cinemaAccount('+JSON.stringify({action:'emailLogin',email,code,origin})+').then(r=>r.account?.wardrobeVersion===1)');
  assert.equal(done,true,'loopback login');
  await js(null,'Page.reload',{});
  await sleep(2300);
  await click('.lobby-toolbar-button[aria-label=设置]');
  await sleep(250);await click('.ss-nav [data-page=appearance]');
  await sleep(200);await click('[data-wardrobe]');
  const wait=async(selector)=>{
    for(let i=0;i<50;i++){if(await js('!!document.querySelector('+JSON.stringify(selector)+')'))return;await sleep(100)}
    throw Error('Element missing: '+selector)
  };
  const label=async name=>{
    await wait('.wardrobe input[type=text]');
    await js('(()=>{const input=document.querySelector(".wardrobe input[type=text]"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,'+JSON.stringify(name)+');input.dispatchEvent(new Event("input",{bubbles:true}))})()');
    await click('.wardrobe [type=submit]');await sleep(180);
  };
  await wait('.wa-head button:not(:disabled)');await sleep(260);
  assert.equal(await js('document.querySelector(".wa-head").textContent.includes("账号存档")'),true);
  return {js,click,label,capture,wait};
}
try{
  await f.listen(3407);f.enable();
  const spec=JSON.parse(fs.readFileSync(new URL('../../tests/fixtures/avatar-v1.json',import.meta.url),'utf8'));
  const a={...spec.base,...spec.samples.AV12,headForm:0,irisColor:2,hairColor:2,eyes:1};
  const first=(await f.login(email,f.invite(),{avatar:{...a,accessory:'none',glowstickColor:'#22d3ee',schema:2}})).json();
  assert.ok(first.account?.wardrobeVersion===1);
  const A=await client();
  await A.wait('.wa-library .wa-main:not(:disabled)');
  await A.click('.wa-library .wa-main');await A.label('秋日发夹');
  await A.wait('[data-slot="1"]');
  const B=await client();
  await B.wait('[data-slot="1"]');
  await B.click('[data-slot="1"]');await B.click('.wa-edit button:first-child');
  await A.click('.wa-edit button:first-child');await A.label('晚场 · 秋日发夹');
  await B.label('另一台的修改');await B.wait('.wa-library [role=alert]');
  await B.capture('conflict');
  await B.click('.wa-library>.wa-line button:last-child');await B.label('秋日副本');
  await A.click('.wa-head button');await A.wait('[data-slot="2"]');
  await A.click('[data-slot="1"]');await A.capture('account');
  assert.equal(await A.js('document.querySelector("[data-slot=\\\"1\\\"] strong").textContent'),'晚场 · 秋日发夹');
  await A.click('.wa-edit button:last-child');await A.click('.wa-library button[type=submit]');
  await B.click('.wa-head button');await sleep(300);
  assert.equal(await B.js('document.querySelectorAll(".wa-grid button").length'),1);
  const state=(await f.call('wardrobe',{viewer:first.account.id,op:'list'},first.token)).json().wardrobe;
  assert.equal(state.rows[1].avatar.art,a.art);
  assert.equal(state.rows[0].avatar,null);
  await A.click('[data-wardrobe]');
  await A.click('[data-part=face]');
  await A.click('.av-tools .av-set:first-child button:nth-child(2)');
  await sleep(1860);
  const profile=(await f.call('me',{},first.token)).json().account.profile;
  assert.equal(profile.avatar.headForm,1);
  await B.click('.wa-head button');await B.wait('.wa-attention button');
  await B.click('.wa-attention button');await B.click('.wa-library [type=submit]');
  await sleep(300);await B.click('[data-wardrobe]');
  await B.click('[data-part=face]');
  assert.equal(await B.js('document.querySelector(".av-tools .av-set:first-child [aria-pressed=true]").textContent'),'宽圆');
  console.log('Active profile reload passed');
  await A.click('[data-wardrobe]');await A.wait('[data-slot="2"]');
  await A.click('[data-slot="2"]');await A.click('.wa-edit button:first-child');
  await B.click('[data-wardrobe]');await B.wait('[data-slot="2"]');
  await B.click('[data-slot="2"]');await B.click('.wa-edit button:first-child');
  f.db.prepare('UPDATE account_looks SET label=? WHERE owner=? AND slot=2').run('已恢复',first.account.id);
  await f.restart();
  await B.label('离线重命名');await B.wait('.wa-library [role=alert]');
  assert.equal(await B.js('document.querySelector(".wa-title strong").textContent'),'秋日副本');
  assert.equal(await B.js('document.querySelectorAll(".wa-edit").length'),0);
  await f.listen(3407);
  await B.click('.wa-head button');await B.wait('[data-slot="2"]');
  assert.equal(await B.js('document.querySelector(".wa-grid strong").textContent'),'已恢复');
  assert.equal(await B.js('document.querySelectorAll(".wa-edit").length'),0);
  await A.label('旧修改');await A.wait('.wa-library [role=alert]');await A.wait('.wa-attention button');
  assert.equal(await A.js("document.querySelector('[data-slot=\"2\"] strong').textContent"),'已恢复');
  assert.equal(await A.js('document.querySelector(".wa-title strong").textContent'),'秋日副本');
  await A.capture('restore');
  await A.click('.wa-library>.wa-line button:last-child');await A.label('保留本机');await A.wait('[data-slot="1"]');
  await A.click('.wa-attention button');await A.click('.wa-library [type=submit]');
  await sleep(480);
  assert.equal(await A.js('!!document.querySelector(".wa-attention")'),false);
  f.db.prepare('INSERT INTO account_looks VALUES(?,3,1,1,?,?)').run(first.account.id,'新版',JSON.stringify({...state.rows[1].avatar,futureField:1}));
  f.db.prepare('INSERT INTO account_looks VALUES(?,4,1,1,?,?)').run(first.account.id,'损坏','{');
  await A.click('.wa-head button');await A.wait('.wa-locked');await A.click('[data-slot="1"]');
  assert.equal(await A.js('document.querySelectorAll(".wa-locked:disabled").length'),2);await A.capture('protected');
  console.log('Restore, stale save, recovery copy, protected rows passed');
  const filename=path.join(root,'临时造型.json');
  fs.writeFileSync(filename,JSON.stringify({format:spec.format,version:spec.version,avatar:a}));
  const {root:doc}=await A.js(null,'DOM.getDocument',{});
  const {nodeId}=await A.js(null,'DOM.querySelector',{nodeId:doc.nodeId,selector:'.wardrobe input[type=file]'});
  await A.js(null,'DOM.setFileInputFiles',{nodeId,files:[filename]});
  await sleep(250);
  assert.equal(await A.js('document.querySelector(".wa-title strong").textContent'),'导入预览');
  assert.equal(await A.js('document.querySelectorAll(".wa-grid button").length'),4);
  await A.click('[data-wardrobe]');await A.click('[data-part=doodle]');await sleep(250);
  await A.click('[data-layer="2"]');
  await A.js('document.querySelector(".art-board").scrollIntoView({block:"center"})');
  await sleep(320);
  const r=await A.js('document.querySelector(".art-board").getBoundingClientRect().toJSON()');
  for(const type of ['mousePressed','mouseReleased']){
    await A.js(null,'Input.dispatchMouseEvent',{type,x:r.left+r.width*.48,y:r.top+r.height*.28,
      button:'left',buttons:type==='mousePressed'?1:0,clickCount:1});
  }
  await A.wait('.art-classic:disabled');
  // Switch accounts with the very same nickname and saved drawing while
  // the settings window stays mounted. The previous draft must not follow.
  const other='wardrobe-switch@example.test';
  const otherLogin=(await f.login(other,f.invite(),{avatar:a})).json();
  assert.equal(first.account.profile.nickname,otherLogin.account.profile.nickname);
  const code=await f.code('emailLogin',other);
  assert.equal(await A.js('window.syncstageDesktop.cinemaAccount('+JSON.stringify({
    action:'emailLogin',email:other,code,origin})+').then(r=>r.account?.wardrobeVersion===1)'),true);
  await A.js("window.dispatchEvent(new Event('online'))");
  await A.wait('.art-classic:not(:disabled)');
  await A.click('[data-wardrobe]');await A.wait('.wa-empty');
  assert.equal(await A.js('document.querySelectorAll(".wa-grid button").length'),0);
  console.log('Isolated account switch, draft reset and on-disk import passed');
}finally{
  for(const s of sockets)s.close();for(const c of children)c.kill();
  for(const task of callbacks)await task();
}
