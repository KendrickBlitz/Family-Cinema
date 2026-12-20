import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createCoordinator} from '../../server/dist/coordinator.js';
import {DeviceAccess} from '../../server/dist/deviceAccess.js';
import path from 'node:path';
import {spawn} from 'node:child_process';
import net from 'node:net';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
// Run against an isolated Windows build only. See docs/device-host.md.
const seconds=30;
const root=path.resolve('data/device-host/SyncStage3D');
const dist=path.join(root,'resources/web-dist/assets');
const js=fs.readFileSync(path.join(dist,fs.readdirSync(dist).find(name=>/^index-.*\.js$/.test(name))),'utf8');
assert(js.includes('http://127.0.0.1:3407') && js.includes('smart-create'), 'Build the isolated device test package first');
const bench=path.resolve('data/device-host');
fs.mkdirSync(bench,{recursive:true});
const dir=fs.mkdtempSync(path.join(bench,'profiles-'));
const cleanup=[],processes={};
async function client(label){
 const free=net.createServer().listen(0,'127.0.0.1');await once(free,'listening');const port=free.address().port;await new Promise(r=>free.close(r));
 const temp=path.join(dir,label);fs.mkdirSync(temp,{recursive:true});
 const child=spawn(path.join(root,'SyncStage3D.exe'),[],{cwd:root,stdio:'ignore',windowsHide:true,env:{...process.env,LOCALAPPDATA:temp,APPDATA:temp,WEBVIEW2_USER_DATA_FOLDER:path.join(temp,'profile'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--allow-loopback-in-peer-connection --use-fake-device-for-media-stream --use-fake-ui-for-media-stream --mute-audio --remote-debugging-port='+port}});
 processes[label]=child;
 cleanup.push(()=>{if(child.exitCode===null)child.kill()});
 let page;
 for(let i=0;i<190&&!page;i++){await sleep(100);try{page=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.type==='page'&&p.url!=='about:blank')}catch{}}
 if(!page)throw Error(label+' launch failed '+child.exitCode); console.log('ready',label);
 const socket=new WebSocket(page.webSocketDebuggerUrl);
 await once(socket,'open');cleanup.push(()=>socket.close());
 let id=0;
 const pending=new Map();
 socket.onmessage=e=>{const msg=JSON.parse(e.data);if(msg.id&&pending.has(msg.id)){pending.get(msg.id)(msg);pending.delete(msg.id)}};
 const js=async expression=>{
  const msg=await new Promise((r,reject)=>{
   const timer=setTimeout(()=>reject(Error('CDP timeout')),Math.max(30000,seconds*1500));
   pending.set(++id,m=>{clearTimeout(timer);r(m)});
   socket.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,returnByValue:true,awaitPromise:true}}));
  });
  if(!msg.result||msg.result.exceptionDetails)throw Error(msg.result?.exceptionDetails?.exception?.description||JSON.stringify(msg.error));
  return msg.result.result.value;
 };
 for(let i=0;i<80;i++){if(await js('!!document.querySelector("[data-room-lab]")'))break;await sleep(100)}

 return js;
}

const dbFile=path.join(dir,'qa.sqlite');
const db=new DeviceAccess(dbFile);
const access='old-code-for-local-test-only';
const grant=db.issue('QA');
let dropResponse=true;
let server;
const start=async()=>{
 server=await createCoordinator({access,deviceDb:dbFile});
 server.addHook('onSend',async (request,reply,payload)=>{
   if(dropResponse && request.url==='/api/rooms' && reply.statusCode===200){
     dropResponse=false;
     reply.raw.destroy();
   }
   return payload;
 });
 await server.listen({host:'127.0.0.1',port:3407});
};
await start();
try{
 let h=await client('A');
 const g=await client('B');
 for(const fn of [h,g])await fn("Object.defineProperty(navigator,'clipboard',{value:{writeText:async v=>{window.shared=v}}});true");
 const wait=async(fn,expr)=>{for(let i=0;i<120;i++){if(await fn('!!('+expr+')'))return;await sleep(150)}
 throw Error(expr+' '+await fn("(document.querySelector('.lobby-message--error')?.innerText||'').replace(/[A-Za-z0-9./]{6,}/g,'*').slice(0,190)"))};
 const click=async(fn,sel)=>{await fn('document.querySelector('+JSON.stringify(sel)+').click()');await sleep(200)};
 const text=async(fn,name)=>{await fn("[...document.querySelectorAll('button')].find(b=>b.textContent.includes("+JSON.stringify(name)+")).click()");await sleep(180)};
 const fill=async(fn,sel,value)=>{await fn("(()=>{const e=document.querySelector("+JSON.stringify(sel)+");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,"+JSON.stringify(value)+");e.dispatchEvent(new Event('input',{bubbles:true}))})()");await sleep(110)};
 const lobby="document.querySelector('#smart-create:not(:disabled)')";
 const idle="document.querySelector('.room-shell[data-entry-stage=idle]')";
 const leave=async fn=>{await click(fn,'button[aria-label=退出放映厅]');await text(fn,'确认退出');await wait(fn,lobby)};
 const check=async(fn,expr)=>assert(await fn('!!('+expr+')'),expr);
 await wait(h,lobby);

 await click(h,'#smart-create');
 await wait(h,"document.querySelector('#lab-access')");

 await fill(h,'#lab-name','QA-A');await fill(h,'#lab-access',grant.code);await click(h,'#smart-create');
 await wait(h,"document.querySelector('[role=alert]')");
 assert.equal(db.list()[0].status,'active');
 const interrupted=processes.A;
 interrupted.kill();await once(interrupted,'exit');await sleep(1200);
 h=await client('A');
 await h("Object.defineProperty(navigator,'clipboard',{value:{writeText:async v=>{window.shared=v}}});true");
 await wait(h,"document.body.innerText.includes('本机授权待确认')");
 await click(h,'#smart-create');
 await wait(h,idle);
 console.log('PASS lost response and retry after restart');
 assert(!await h("JSON.stringify(localStorage).includes("+JSON.stringify(grant.code)+")"));
 console.log('PASS new device authorized and entered');
 await click(g,'#smart-create');await fill(g,'#lab-access',grant.code);await click(g,'#smart-create');
 await wait(g,"document.querySelector('[role=alert]')?.textContent.includes('已使用')");
 console.log('PASS another profile cannot redeem the same code');
 await text(g,'取消');
 await text(h,'分享链接');const link=await h('window.shared');assert(link?.includes('e2ee='));
 await click(g,'#smart-open-join');await fill(g,'#lab-code',link);await click(g,'#smart-join');
 await wait(h,"document.querySelector('.rp-knock')");
 if(!await h("[...document.querySelectorAll('button')].some(b=>/批准入场|仅观看/.test(b.textContent))"))await click(h,'.rp-knock');
 await text(h,'批准入场');await wait(g,idle);
 console.log('PASS unlicensed guest joined by link');
 await leave(h);
 await wait(g,"document.querySelector('[data-room-exit]')");
 await wait(h,"document.body.innerText.includes('本机已授权')");
 await click(h,'#smart-create');await wait(h,idle);await leave(h);
 console.log('PASS subsequent one-click creation');
 const first=processes.A;
 first.kill(); await once(first,'exit');await sleep(1500);
 if(server){await server.close();await start()}
 h=await client('A');await wait(h,"document.body.innerText.includes('本机已授权')");

 await check(h,"!document.querySelector('#lab-access')");
 await click(h,'#smart-create');await wait(h,idle);await leave(h);
 console.log('PASS restart and one-click hosting with no input');
 assert(db.revoke(grant.id));
 await click(h,'#smart-create');
 await wait(h,"document.querySelector('[role=alert]')?.textContent.includes('失效')");
 await check(h,"document.querySelector('#lab-access')");
 console.log('PASS revoked device must reauthorize');
 await text(h,'仅本次使用旧开房码');
 await fill(h,'#lab-access',access);await click(h,'#smart-create');await wait(h,idle);await leave(h);
 await check(h,"!document.body.innerText.includes('本机已授权')");
 await click(h,'.smart-network summary');await click(h,'.smart-modes button');
 await wait(h,"document.querySelector('#lobby-nickname')");
 console.log('PASS old code does not enroll and classic form still works');
}finally{
 for(const close of cleanup.reverse())close();
 if(server)await server.close();
 db.revoke(grant.id);
 db?.close();
}
