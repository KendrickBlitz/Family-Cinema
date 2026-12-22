import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
// Isolated Windows preview. No real room, device access, installation or HDR switch.
const root=path.resolve(process.env.SETTINGS_RESULTS||'data/settings41');
fs.mkdirSync(root,{recursive:true});
const app=path.resolve(process.env.SRE_APP||path.join(root,'SyncStage3D'));
const dir=fs.mkdtempSync(path.join(root,'hall-'));
const server=net.createServer().listen(0,'127.0.0.1');
await once(server,'listening');
const port=server.address().port;
await new Promise(done=>server.close(done));
const child=spawn(path.join(app,'SyncStage3D.exe'),[],{cwd:app,windowsHide:true,stdio:'ignore',env:{
  ...process.env,LOCALAPPDATA:dir,APPDATA:dir,WEBVIEW2_USER_DATA_FOLDER:path.join(dir,'user'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --mute-audio --remote-debugging-port='+port}});
let socket;
try{
  let page;
  for(let i=0;i<120&&!page;i++){
    await sleep(100);
    try{page=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.type==='page'&&p.url!=='about:blank')}catch{}
  }
  if(!page)throw Error('Test shell did not open');
  socket=new WebSocket(page.webSocketDebuggerUrl);
  await once(socket,'open');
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
  const resize=async(width,height)=>{
    await js(null,'Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await sleep(130);
  };
  const click=async selector=>{
    await js('document.querySelector('+JSON.stringify(selector)+').click()');await sleep(90);
  };
  const key=async key=>{
    for(const type of ['keyDown','keyUp'])await js(null,'Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:27});
    await sleep(130);
  };
  const capture=async tag=>{
    const clip=await js('(()=>{const {x,y,width,height}=document.querySelector(".ss-settings").getBoundingClientRect();return {x,y,width,height,scale:1}})()');
    const shot=await js(null,'Page.captureScreenshot',{format:'png',clip});
    fs.writeFileSync(path.join(root,tag+'.png'),Buffer.from(shot.data,'base64'));
  };
  await resize(1280,800);
  await sleep(1600);
  const lobbyShot=async tag=>{
    const shot=await js(null,'Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(root,tag+'.png'),Buffer.from(shot.data,'base64'));
  };
  await lobbyShot('lobby');
  await sleep(3300);
  await lobbyShot('lobby-vault');
  assert.equal(await js("fetch('./standby/arc-v1.bin').then(r=>r.arrayBuffer()).then(b=>b.byteLength)"),442368);
  await click('.lobby-toolbar-button[aria-label=设置]');
  await sleep(340);
  const nav=await js('[...document.querySelectorAll(".ss-nav [data-page]")].map(el=>el.dataset.page)');
  assert.equal(new Set(nav).size,11);
  const result=[];
  const select=async(page,small)=>{
    if(!small)await click('.ss-nav [data-page='+page+']');
    else await js('(()=>{const el=document.querySelector(".ss-small select");el.value='+JSON.stringify(page)+';el.dispatchEvent(new Event("change",{bubbles:true}))})()');
    await sleep(180);
    assert.equal(await js('document.querySelector(".ss-content").dataset.view'),page);
  };
  for(const [width,height] of [[1280,800],[720,480],[320,510]]){
    await resize(width,height);
    for(const page of nav){
      await select(page,width<680);
      if(width===1280||width===320&&['cast','hdr','picture','accounts'].includes(page))await capture(page+'-'+width);
      if(page==='accounts'){
        assert.equal(await js('document.querySelectorAll("[data-account]").length'),6);
        await click('[data-account=bilibili] button[aria-expanded]');
        await click('[data-account=bilibili] button[data-action=clear]');
        assert.ok(await js('!!document.querySelector("[data-account=bilibili] [role=alert]")'));
        await click('[data-account=bilibili] button[data-action=cancel]');
      }
      if(page==='appearance'){
        assert.ok(await js('document.querySelector(".ss-avatar > .av-team button").getBoundingClientRect().width>0'));
        await click('.ss-motion summary');
        await js('document.querySelector(".ss-motion").scrollIntoView({block:"start"})');
        if(width===1280||width===320)await capture('motion-'+width);
      }
      if(page==='picture'||page==='hdr')await js('document.querySelector(".ss-content details")?.setAttribute("open","")');
      const metrics=await js(`(()=>{
        const box=document.querySelector('.ss-content'),d=document.querySelector('.ss-settings');
        const clipped=[...box.querySelectorAll('button,input,select,textarea')].filter(el=>{
          const rect=el.getBoundingClientRect(),parent=box.getBoundingClientRect();
          return rect.width>0&&(rect.left<parent.left-1||rect.right>parent.right+1);
        }).map(el=>el.outerHTML.slice(0,75));
        return {controls:box.querySelectorAll('button,input,select').length,overflow:Math.max(box.scrollWidth-box.clientWidth,d.scrollWidth-d.clientWidth),clipped};
      })()`);
      result.push({width,page,...metrics});
    }
  }
  await resize(1280,800);
  await select('appearance',false);
  await click('.ss-motion summary');
  const option='.ss-motion .rp-choice button';
  assert.equal(await js('document.querySelector(".ss-motion .rp-choice [aria-pressed=true]").textContent'),'共振');
  await click(option+':nth-child(2)');
  assert.equal(await js('JSON.parse(localStorage.getItem("syncstage_motion_v1")).theme'),'arc');
  await click(option+':nth-child(3)');
  assert.equal(await js('JSON.parse(localStorage.getItem("syncstage_motion_v1")).theme'),'kinetic');
  await click(option+':last-child');
  assert.equal(await js('JSON.parse(localStorage.getItem("syncstage_motion_v1")).theme'),'resonance');
  await js(`(()=>{
    const wordmark=document.querySelector('.lobby-ascii-wordmark');
    const gl=wordmark.getContext('webgl2');
    if(!gl)throw Error('Missing GPU wordmark');
    window.lobbyDraws=0;
    const clear=gl.clear.bind(gl);
    gl.clear=bits=>{window.lobbyDraws++;return clear(bits)};
  })()`);
  await click('.ss-motion input[aria-label=主界面背景]');
  await click('.ss-motion .rp-choice button:first-child');
  assert.equal(await js('document.querySelector(".lobby-home").dataset.backgroundMotion'),'false');
  assert.equal(await js('!!document.querySelector(".ss-motion select")'),false);
  const stopped=await js('window.lobbyDraws');
  await sleep(300);
  assert.equal(await js('window.lobbyDraws'),stopped);
  await click('.ss-close');
  await click('.lobby-toolbar-button[aria-label=设置]');
  await click('.ss-motion summary');
  assert.equal(await js('document.querySelector(".ss-motion .rp-choice button").getAttribute("aria-pressed")'),'true');
  await click('.ss-motion button.ss-reset');
  await sleep(250);
  assert.ok(await js('window.lobbyDraws')>stopped+3);
  assert.ok(await js('document.querySelector(".ss-motion input[aria-label=主界面背景]").checked'));
  assert.equal(await js('document.querySelector(".ss-motion select").value'),'1');
  await js('document.querySelector(".ss-avatar button.ss-button").focus()');
  await click('.ss-avatar button.ss-button');
  const names=await js('[...document.querySelectorAll("dialog[aria-labelledby=favorite-team-title] [aria-pressed]")].map(b=>b.textContent.trim())');
  assert.equal(new Set(names).size,27);
  assert.deepEqual(names,[...names].sort(new Intl.Collator("en",{numeric:true,sensitivity:"base"}).compare));
  assert.doesNotMatch(await js('document.querySelector("dialog[aria-labelledby=favorite-team-title]").innerText'),/HLTV|世界榜|#\d+/);
  assert.equal(await js('document.querySelectorAll("dialog[open]").length'),2);
  await key('Escape');
  assert.equal(await js('document.querySelectorAll("dialog[open]").length'),1);
  assert.ok(await js('document.activeElement.matches(".ss-avatar button.ss-button")'));
  await select('performance',false);
  await click('.ss-content button[aria-label=诊断与反馈]');
  assert.equal(await js('document.querySelectorAll("dialog[open]").length'),2);
  await key('Escape');
  assert.equal(await js('document.querySelectorAll("dialog[open]").length'),1);
  await select('audio',false);
  assert.ok(await js('document.querySelector(".ss-content").innerText.includes("好友语音输出设备")'));
  await click('.ss-content input[aria-label="空间语音"]');
  const spatial=await js('localStorage.getItem("syncstage_spatial_voice")');
  await key('Escape');
  assert.equal(await js('!!document.querySelector("dialog[open]")'),false);
  assert.equal(await js('document.querySelectorAll(".lobby-screen__voice").length'),0);
  await click('.lobby-toolbar-button[aria-label=设置]');
  await select('microphone',false);
  assert.equal(await js('document.querySelector(".ss-content").dataset.view'),'microphone');
  assert.equal(await js('document.querySelector(".ss-content").innerText.includes("好友语音输出设备")'),false);
  await select('audio',false);
  assert.equal(await js('String(document.querySelector(".ss-content input[aria-label=空间语音]").checked)'),spatial);
  await click('.ss-close');
  await click('.lobby-toolbar-button[aria-label=设置]');
  assert.equal(await js('document.querySelector(".ss-content").dataset.view'),'audio');
  await select('picture',false);
  await click('[data-picture=smart]');
  // Exercise the in-room overlay style without joining a room or using a camera.
  await js('document.querySelector(".ss-settings").dataset.room="true"');
  const position=await js('(()=>{const btn=document.querySelector(".picture-compare");btn.scrollIntoView({block:"center"});const {x,y,width,height}=btn.getBoundingClientRect();return {x:x+width/2,y:y+height/2}})()');
  for(const type of ['mousePressed','mouseReleased']){
    await js(null,'Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...position});
    await sleep(100);
    assert.equal(await js('getComputedStyle(document.querySelector(".ss-settings")).opacity'),type==='mousePressed'?'0':'1');
  }
  await click('.ss-close');
  await resize(1280,800);
  await js('localStorage.setItem("syncstage_favorite_team","aurora");localStorage.setItem("syncstage_motion_v1",JSON.stringify({lobby:true}))');
  await js(null,'Page.reload',{});
  await sleep(1950);
  assert.equal(await js('document.querySelector(".lobby-home").dataset.themed'),'true');
  await lobbyShot('lobby-team');
  const issues=result.filter(x=>x.overflow>1||x.clipped.length||!x.controls);
  fs.writeFileSync(path.join(root,'layout.json'),JSON.stringify(result,null,2));
  console.log({pages:nav.length,checks:result.length,issues});
  assert.deepEqual(issues,[]);
}finally{socket?.close();child.kill()}
