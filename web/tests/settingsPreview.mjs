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
  const resize=async(width,height,deviceScaleFactor=1)=>{
    await js(null,'Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor,mobile:false});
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
        assert.ok(await js('document.querySelector(".ss-avatar > .av-team button[aria-haspopup=dialog]").getBoundingClientRect().width>0'));
        await click('[data-wardrobe]');await sleep(350);
        const library=()=>js('document.querySelector(".wardrobe").textContent');
        const loadFile=async text=>{
          await js(`(()=>{
            const input=document.querySelector(".wardrobe input[type=file]"),bag=new DataTransfer();
            bag.items.add(new File([${JSON.stringify(text)}],'look.json',{type:'application/json'}));
            input.files=bag.files;input.dispatchEvent(new Event("change",{bubbles:true}));
          })()`);await sleep(180);
        };
        if(width===1280){
          assert.ok((await library()).includes('还没有存档'));
          await click('.wa-library .wa-main');await click('.wardrobe button[type=submit]');
          assert.equal(await js('document.querySelectorAll(".wa-grid button").length'),1);
          // Use the isolated profile's private filesystem for the save picker.
          await js(`window.originalPicker=window.showSaveFilePicker;
            window.showSaveFilePicker=async()=> (await navigator.storage.getDirectory()).getFileHandle('saved.json',{create:true});true`);
          await click('.wa-preview .wa-line button:nth-child(2)');await sleep(200);
          const exported=await js(`(async()=> (await (await (await navigator.storage.getDirectory()).getFileHandle('saved.json')).getFile()).text())()`);
          const exportButton='.wa-preview .wa-line button:nth-child(2)';
          await js('window.showSaveFilePicker=async()=>{throw new DOMException("cancel","AbortError")};true');
          await click(exportButton);assert.ok(!(await library()).includes('无法保存'));
          await js(`window.writerAborted=false;window.showSaveFilePicker=async()=>({createWritable:async()=>({
            write:async()=>{throw new Error('full')},abort:async()=>{window.writerAborted=true}
          })});true`);
          await click(exportButton);assert.ok((await library()).includes('无法保存'));
          assert.ok(await js('window.writerAborted'));
          await js('window.showSaveFilePicker=window.originalPicker;true');
          const value=JSON.parse(exported);
          assert.equal(value.format,'syncstage.avatar');assert.ok(!('badgeText' in value.avatar));
          await loadFile('{"format":"other"}');
          assert.ok((await library()).includes('版本'));
          const present=()=>js('localStorage.getItem("syncstage_lobby_art")??""');
          const art='1:211499523b406639358621c340bb788b4f7079446e.3002ffefac56579240';
          Object.assign(value.avatar,{hairStyle:8,hairColor:2,eyes:1,art,irisColor:2,blush:2});
          await loadFile(JSON.stringify(value));
          assert.ok((await library()).includes('导入预览'));assert.equal(await present(),'');
          await click('.wa-library>.wa-line button:last-child');await click('.wardrobe button[type=submit]');
          assert.equal(await present(),'');
          await click('.wa-library .wa-main');
          assert.equal(await present(),art);
          await click('[data-slot="1"]');await click('.wa-library .wa-main');
          assert.equal(await present(),'');
          await click('[data-slot="2"]');
          await click('.wa-edit button:nth-child(2)');await click('.wardrobe form button[type=button]');
          await click('.wa-edit button:last-child');await click('.wardrobe form button[type=button]');
        }
        assert.equal(await js('document.querySelectorAll(".wa-grid button").length'),2);
        await click('[data-slot="2"]');
        assert.ok(await js(`[...document.querySelectorAll('.wardrobe button')].every(el=>{
          const r=el.getBoundingClientRect(),b=document.querySelector('.ss-content').getBoundingClientRect();
          return r.left>=b.left-1&&r.right<=b.right+1&&r.width>0
        })`));
        await capture('archive-'+width);
        if(width===1280){
          // An unreadable entry must not hide the rest of the library.
          await js(`(()=>{
            const key='syncstage_guest_wardrobe_v1',s=JSON.parse(localStorage.getItem(key));
            const row=s.rows[0];
            s.rows.push({...row,slot:12,revision:1,avatar:{...row.avatar,futureCut:1}});
            s.version++;
            localStorage.setItem(key,JSON.stringify(s));
          })()`);
          await click('.wa-head button');await sleep(150);
          assert.ok((await library()).includes('需更新客户端'));
          assert.equal(await js('document.querySelectorAll(".wa-locked:disabled").length'),1);
          await click('[data-slot="1"]');await click('.wa-edit button:first-child');
          await click('.wardrobe button[type=submit]');
          assert.equal(await js('JSON.parse(localStorage.getItem("syncstage_guest_wardrobe_v1")).rows.find(r=>r.slot===12).avatar.futureCut'),1);
          await js(`(()=>{
            const key='syncstage_guest_wardrobe_v1',s=JSON.parse(localStorage.getItem(key));
            s.rows=s.rows.filter(r=>r.slot!==12);s.version--;localStorage.setItem(key,JSON.stringify(s));
          })()`);
          await click('.wa-head button');await sleep(150);
          assert.equal(await js('document.querySelectorAll(".wa-locked").length'),0);
        }
        await click('[data-wardrobe]');await sleep(150);
        await click('[data-part=features]');
        const detail=async name=>click('.av-tools [aria-label="'+name+'"]');
        const checkWidth=async()=>assert.ok(await js(`[...document.querySelectorAll('.av-tools button,.av-tools input,.av-editbar button')].every(el=>{
          const r=el.getBoundingClientRect(),b=document.querySelector('.ss-content').getBoundingClientRect();
          return r.left>=b.left-1&&r.right<=b.right+1&&r.width>0
        })`));
        const top=async()=>{await js('document.querySelector(".av-nav").scrollIntoView({block:"start"})');await sleep(330)};
        const area=async i=>click('.av-parts:first-child button:nth-child('+i+')');
        const sub=async i=>click('.av-parts+.av-parts button:nth-child('+i+')');
        const local=key=>js('localStorage.getItem("syncstage_lobby_'+key+'")??""');
        await top();await checkWidth();
        if(width===1280){
          const preset='.av-presets div:nth-child(2) button:first-child';
          const undo='.av-history button:first-child',redo='.av-history button:nth-child(2)';
          const compare='.av-compare';
          await click(preset);
          assert.equal(await local('eyeSize'),'');
          await js('document.querySelector(".av-accept").focus()');
          await click('.av-accept');
          const shortcut=async key=>{
            for(const type of ['keyDown','keyUp'])await js(null,'Input.dispatchKeyEvent',{
              type,key,code:'Key'+key.toUpperCase(),windowsVirtualKeyCode:key.toUpperCase().charCodeAt(0),modifiers:2
            });
            await sleep(100);
          };
          await shortcut('z');assert.equal(await local('eyeSize'),'');
          await shortcut('y');
          assert.equal(await local('eyeSize'),'2');
          const compareRect=await js('document.querySelector(".av-compare").getBoundingClientRect().toJSON()');
          const hold=type=>js(null,'Input.dispatchMouseEvent',{type,x:compareRect.left+compareRect.width/2,
            y:compareRect.top+compareRect.height/2,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1});
          await hold('mousePressed');await sleep(120);
          assert.equal(await js('document.querySelector(".av-compare").getAttribute("aria-pressed")'),'true');
          assert.equal(await local('eyeSize'),'2');
          await hold('mouseReleased');await sleep(100);
          assert.equal(await js('document.querySelector(".av-compare").getAttribute("aria-pressed")'),'false');
          await click(undo);assert.equal(await local('eyeSize'),'');
          await click(redo);assert.equal(await local('eyeSize'),'2');
          await click(undo);
          await click(preset);await click('.av-presets div:last-child button:first-child');
          assert.equal(await local('eyeSize'),'');
          await detail('眼型 · 杏眼');
          assert.ok(await js('document.querySelector(".av-history button:nth-child(2)").disabled'));
          await click('input[aria-label="隐藏他人手绘"]');
          assert.equal(await js('localStorage.getItem("syncstage_hide_others_paint")'),'1');
          await click('input[aria-label="隐藏他人手绘"]');
          assert.equal(await local('eyeCut'),'2');
          assert.equal(await local('eyes'),'1');
          await detail('眼型 · 圆瞳');
          assert.equal(await local('eyeCut'),'1');
          await js('document.querySelector("[aria-label=眼尾倾角]").scrollIntoView({block:"center"})');
          await sleep(300);
          const rect=await js('document.querySelector("[aria-label=眼尾倾角]").getBoundingClientRect().toJSON()');
          const drag=(type,x)=>js(null,'Input.dispatchMouseEvent',{type,x:rect.left+rect.width*x,y:rect.top+rect.height/2,
            button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
          await drag('mousePressed',.5);
          await drag('mouseMoved',.98);
          assert.equal(await local('eyeTilt'),'');
          assert.equal(await js('document.querySelector("[aria-label=眼尾倾角]").value'),'2');
          await drag('mouseReleased',.98);
          await sleep(120);
          assert.equal(await local('eyeTilt'),'2');
          await click(undo);assert.equal(await local('eyeTilt'),'');
          await click(redo);assert.equal(await local('eyeTilt'),'2');
          await js('document.querySelector("[aria-label=眼尾倾角]").focus()');
          for(const type of ['keyDown','keyUp'])await js(null,'Input.dispatchKeyEvent',{type,key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
          assert.equal(await local('eyeTilt'),'1');
          await sub(2);await detail('瞳色 · 天蓝');await detail('虹膜渐变 · 深邃');await detail('高光 · 星芒');
          await sub(1);await detail('眼型 · 笑眼');await sub(2);
          assert.ok(await js('document.querySelector(".av-tools").textContent.includes("笑眼会保留")'));
          await sub(1);await detail('眼型 · 圆瞳');
          assert.equal(await local('irisShade'),'2');
        }
        await sub(3);await detail('上睫毛 · 两束');await detail('下睫毛 · 一束');await detail('眼皮 · 浅弧');
        await checkWidth();await top();await capture('eyes-'+width);
        for(const i of [2,3,4,5]){await area(i);await checkWidth()}
        await detail('腮红 · 暖桃');await detail('雀斑 · 点点');
        await click('.av-tools .av-restore');
        assert.equal(await local('blush'),'');
        assert.equal(await local('upperLash'),'2');
        await click('.av-tools .av-restore:last-child');
        assert.equal(await local('upperLash'),'');
        await click('[data-part=face]');await checkWidth();
        await click('[data-part=doodle]');
        await sleep(280);await checkWidth();
        await capture('layers-'+width);
        if(width===1280){
          const stroke=async(...points)=>{
            const r=await js('document.querySelector(".art-board").getBoundingClientRect().toJSON()');
            for(const [i,[x,y]] of [...points,points.at(-1)].entries()){
              const up=i===points.length;
              await js(null,'Input.dispatchMouseEvent',{type:up?'mouseReleased':i?'mouseMoved':'mousePressed',
                x:r.left+x*r.width,y:r.top+y*r.height,button:'left',buttons:up?0:1,clickCount:1});
            }
            await sleep(100);
          };
          const btn=label=>click('.av-studio [aria-label="'+label+'"]');
          const drawLayer=n=>click('[data-layer="'+n+'"]');
          await drawLayer(3);await stroke([.5,.3]);
          assert.ok(await js('document.querySelector(".art-tools p").textContent.includes("先在")'));
          await drawLayer(2);await btn('填色');
          await stroke([.3,.24],[.58,.15],[.68,.28],[.46,.39],[.3,.24]);
          await btn('选取移动');await stroke([.51,.27],[.53,.28]);
          await btn('顺时针旋转');await btn('缩小笔迹');await btn('吸管');await stroke([.51,.27]);
          assert.equal(await js('document.querySelector(".art-board").dataset.tool'),'0');
          await btn('放大');await btn('平移画布');await stroke([.5,.5],[.51,.63]);await btn('复位画布');
          await drawLayer(3);await stroke([.42,.29],[.5,.25]);
          await drawLayer(1);await btn('镜像绘制');await stroke([.3,.45],[.34,.43]);
          await btn('显示当前层');await btn('显示当前层');
          await btn('清空当前层');await btn('撤销');
          assert.equal(await local('art'),'');
          await click('.ss-close');
          assert.ok(await js('document.querySelector(".art-confirm").open'));
          await click('.art-confirm button:first-of-type');
          await click('[data-part=hair]');await click('[data-part=doodle]');
          await click('.art-save button:last-child');
          const encoded=await local('art');
          assert.equal(encoded.slice(2).split('.').map(s=>s[0]).join(''),'2311');
          await drawLayer(2);await btn('整笔擦除');await stroke([.51,.27]);
          await click('.art-save button:first-child');
          assert.equal(await local('art'),encoded);
          for(const n of [1,3,2]){await drawLayer(n);await btn('清空当前层')}
          await click('.art-save button:last-child');
          assert.equal(await local('art'),'');
        }
        await click('.art-classic');
        await js('document.querySelector(".paint-board").scrollIntoView({block:"center"})');
        await sleep(320);
        if(width===1280){
          const coords=await js('(()=>{const {x,y,width}=document.querySelector(".paint-board").getBoundingClientRect();return [x,y,width]})()');
          const pointer=(type,u,v)=>js(null,'Input.dispatchMouseEvent',{type,x:coords[0]+coords[2]*u,
            y:coords[1]+coords[2]*v,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
          await pointer('mousePressed',.31,.60);
          await pointer('mouseMoved',.36,.63);
          await pointer('mouseMoved',.405,.57);
          await pointer('mouseReleased',.405,.57);
          await sleep(150);
          const saved=()=>js('localStorage.getItem("syncstage_lobby_doodle")??""');
          assert.equal(await saved(),'');
          const painted=()=>js('!!document.querySelector(".paint-board clipPath")');
          assert.ok(await painted());
          await click('.paint-actions [aria-label=撤销]');
          assert.ok(!await painted());
          await click('.paint-actions [aria-label=重做]');
          assert.ok(await painted());
          await click('.paint-save button');
          assert.ok((await saved()).startsWith('21'));
          await click('[data-part=hair]');
          await click('[data-part=doodle]');
          await click('.art-classic');
          assert.ok(await painted());
          await js('document.querySelector(".paint-board").scrollIntoView({block:"center"})');
          await sleep(360);
        }
        await capture('paint-'+width);
        if(width===320){
          await click('.paint-actions [aria-label=清空]');
          await click('.paint-save button');
          assert.equal(await js('localStorage.getItem("syncstage_lobby_doodle")===null'),true);
          // Simulate WebGL initialization failure in this isolated test window only.
          await resize(900,660,1.5);
          await js(`window.savedContext=HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext=function(type,...args){
              return type.startsWith('webgl')?null:window.savedContext.call(this,type,...args)
            };true`);
          try{
            await click('[data-part=features]');
            const fallback=()=>js('document.querySelector(".av-fallback svg").outerHTML');
            const base=await fallback();
            await detail('眼型 · 杏眼');
            assert.notEqual(await fallback(),base);
            await top();await checkWidth();await capture('static-150');
          }finally{
            await js('HTMLCanvasElement.prototype.getContext=window.savedContext;delete window.savedContext');
            await resize(1280,800);
          }
        }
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
  await js('document.querySelector(".ss-avatar .av-team button[aria-haspopup=dialog]").focus()');
  await click('.ss-avatar .av-team button[aria-haspopup=dialog]');
  const roster=await js(`[...document.querySelectorAll('dialog[aria-labelledby=favorite-team-title] .ft-list section')].map(section=>({
    game:section.getAttribute('aria-label'),names:[...section.querySelectorAll('.ft-team')].map(b=>b.textContent.trim())
  }))`);
  assert.deepEqual(Object.fromEntries(roster.map(g=>[g.game,g.names.length])),{'无畏契约':10,'英雄联盟':10,CS2:27});
  for(const {names} of roster){
    assert.equal(new Set(names).size,names.length);
    assert.deepEqual(names,[...names].sort(new Intl.Collator("en",{numeric:true,sensitivity:"base"}).compare));
  }
  const entry='dialog[aria-labelledby=favorite-team-title] .ft-team';
  await click(entry);
  assert.equal(await js('document.querySelector(".ft-team[aria-pressed=true]")?.getAttribute("aria-label")'),
    await js('document.querySelector(".ft-team").getAttribute("aria-label")'));
  assert.doesNotMatch(await js('document.querySelector("dialog[aria-labelledby=favorite-team-title]").innerText'),/HLTV|世界榜|#\d+/);
  assert.equal(await js('document.querySelectorAll("dialog[open]").length'),2);
  await key('Escape');
  assert.equal(await js('document.querySelectorAll("dialog[open]").length'),1);
  assert.ok(await js('document.activeElement.matches(".ss-avatar .av-team button[aria-haspopup=dialog]")'));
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
