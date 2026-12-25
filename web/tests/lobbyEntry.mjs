// Run after building web. Exercise the actual App tree across the auth boundary.
import {preview} from 'vite';
import {spawn} from 'node:child_process';
import {readFileSync,mkdtempSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';

const dist=resolve(process.argv[2] || join(import.meta.dirname,'../dist'));
const browser=process.env.SYNCSTAGE_TEST_BROWSER ||
  join(process.env['ProgramFiles(x86)'],'Microsoft','Edge','Application','msedge.exe');

const server=await preview({configFile:false,logLevel:'error',build:{outDir:dist},
  preview:{host:'127.0.0.1',port:0,open:false,headers:{'Content-Security-Policy':"connect-src 'self' blob: data:"}}});
const profile=mkdtempSync(join(tmpdir(),'syncstage-entry-'));
const child=spawn(browser,['--headless=new','--no-first-run','--no-default-browser-check',
  '--disable-background-networking','--disable-extensions','--mute-audio',
  '--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],
  {windowsHide:true,stdio:'ignore'});
let socket,seq=0;
async function until(label,fn){
  for(let attempt=0;attempt<150;attempt++){
    const value=await fn();
    if(value)return value;
    await wait(100);
  }
  throw Error('Timeout: '+label);
}
async function send(method,params){
  const id=++seq;
  socket.send(JSON.stringify({id,method,params}));
  for(;;){
    const [event]=await once(socket,'message',{signal:AbortSignal.timeout(15000)});
    const reply=JSON.parse(event.data);
    if(reply.id!==id)continue;
    assert(!reply.error && !reply.result.exceptionDetails,'Failed '+method);
    return reply.result;
  }
}
const js=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true})).result.value;
function fixture(){
  window.stages=[];
  new MutationObserver(()=>{
    const stage=document.querySelector('.room-shell')?.dataset.entryStage;
    if(stage && stage!==stages.at(-1))stages.push(stage);
  }).observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:['data-entry-stage']});
  if(!sessionStorage.getItem('plain'))localStorage.setItem('syncstage_favorite_team','aurora');
  localStorage.setItem('syncstage_mouse_look','false');
  localStorage.setItem('ss_direct','off');
  window.syncstageDesktop={
    appVersion:'5.4.0',
    checkForUpdate:async()=>({ok:true,available:true,automatic:false,
      currentVersion:'5.4.0',latestVersion:'5.4.1',minSupportedVersion:'5.3.0'}),
    roomDevice:async({action})=>action==='status'?{ready:true}:{
      user:{role:'host',userId:'local',nickname:'Test'},roomCode:'123456',token:'test'
    },
  };
}
try{
  const port=await until('browser',()=>{
    try{return Number(readFileSync(join(profile,'DevToolsActivePort'),'utf8').split('\n')[0])}catch{return 0}
  });
  const pages=await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());
  socket=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
  await once(socket,'open');
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:'('+fixture.toString()+')()'});
  const load=async()=>{
    await send('Page.navigate',{url:server.resolvedUrls.local[0]});
    await until('lobby',()=>js("!!document.querySelector('#smart-create:not(:disabled)')"));
  };
  await load();
  await until('optional update',()=>js("document.querySelector('.lobby-update-notice')?.textContent.includes('5.4.1')"));
  for(const [width,height,deviceScaleFactor] of [[1280,720,1],[320,510,1],[520,680,1.5]]){
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor,mobile:false});
    await wait(250);
    assert(await js(`(()=>{
      const el=document.querySelector('.lobby-update-notice'),r=el.getBoundingClientRect();
      return r.width>0 && r.left>=0 && r.right<=innerWidth && el.scrollWidth<=el.clientWidth+1 &&
        el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)) &&
        !document.querySelector('dialog[open]');
    })()`),'Update notice at '+width);
  }
  await js("document.querySelector('.lobby-update-notice').click()");
  await until('update dialog',()=>js("!!document.querySelector('dialog[open] #update-title')"));
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await until('dismissal',()=>js("!document.querySelector('dialog[open]')"));
  for(const mode of ['normal','skip','double','off']){
    if(mode!=='normal'){
      await js("localStorage.setItem('syncstage_room_entry_animation','"+(mode!=='off')+"');sessionStorage.setItem('plain','1');localStorage.removeItem('syncstage_favorite_team')");
      await load();
    }
    await js("document.querySelector('#smart-create').click()");
    if(mode==='skip'||mode==='double'){
      await until('dive',()=>js("!!document.querySelector('.room-entry-veil__canvas')"));
      if(mode==='skip')await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
      else await js("document.querySelector('.room-entry-veil').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    }
    await until('seat',()=>js("window.stages?.at(-1)==='idle'"));
    const phases=await js('window.stages');
    console.log(mode,phases);
    assert.deepEqual(phases,mode==='normal'?['blackout','waking','ui_reveal','idle']:['idle']);
  }
}finally{
  if(socket?.readyState===WebSocket.OPEN){
    socket.send(JSON.stringify({id:++seq,method:'Browser.close'}));
    await once(socket,'close',{signal:AbortSignal.timeout(3000)}).catch(()=>socket.close());
  }
  child.kill();
  await server.close();
}
