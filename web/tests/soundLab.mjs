// Run after server build with SRE_APP pointing at a desktop preview.
import {build} from 'esbuild';
import {io} from 'socket.io-client';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {createCoordinator} from '../../server/dist/coordinator.js';
import {generateRandomPassphrase,encryptJsonPayload} from '../src/utils/e2eeCrypto.ts';
const app=await createCoordinator();
const url=await app.listen({host:'127.0.0.1',port:0});
const base=path.resolve(process.env.SRE_APP||'data/preview-sounds/SyncStage3D');
const dir=fs.mkdtempSync(path.resolve(base,'../lab-'));
const clean=[];
const key=generateRandomPassphrase();
async function client(label){
  const cwd=path.join(dir,label),dist=path.join(cwd,'resources/web-dist');
  fs.mkdirSync(dist,{recursive:true});
  fs.copyFileSync(path.join(base,'SyncStage3D.exe'),path.join(cwd,'SyncStage3D.exe'));
  fs.copyFileSync(path.join(dir,'test.js'),path.join(dist,'test.js'));
  const assets=path.join(base,'resources/web-dist/assets');
  const sheet=fs.readdirSync(assets).find(s=>/^index-.*\.css$/.test(s));
  fs.copyFileSync(path.join(assets,sheet),path.join(dist,'test.css'));
  fs.writeFileSync(path.join(dist,'index.html'),'<!doctype html><meta charset=utf-8><link rel="stylesheet" href="test.css"><body style="background:#101115;color:white"><div id="root"></div><script src="test.js"></script>');
  const server=net.createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  const child=spawn(path.join(cwd,'SyncStage3D.exe'),[],{cwd,windowsHide:true,stdio:'ignore',env:{
    ...process.env,LOCALAPPDATA:cwd,APPDATA:cwd,WEBVIEW2_USER_DATA_FOLDER:path.join(cwd,'user'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --mute-audio --remote-debugging-port='+port}});
  clean.push(()=>child.kill());
  let page;
  for(let i=0;i<120&&!page;i++){
    await wait(100);
    try{page=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.type==='page'&&p.url!=='about:blank')}catch{}
  }
  assert.ok(page,'No test WebView');
  const ws=new WebSocket(page.webSocketDebuggerUrl);
  clean.push(()=>ws.close());
  await once(ws,'open');
  let seq=0;
  const js=(expression,method='Runtime.evaluate',params)=>new Promise((resolve,reject)=>{
    const id=++seq;
    const timer=setTimeout(()=>reject(Error('WebView timeout')),18000);
    function read(e){
      const msg=JSON.parse(e.data);
      if(msg.id!==id)return;
      clearTimeout(timer);ws.removeEventListener('message',read);
      if(msg.error||msg.result.exceptionDetails)reject(Error(msg.result?.exceptionDetails?.exception?.description||'WebView error'));
      else resolve(msg.result.result?.value??msg.result);
    }
    ws.addEventListener('message',read);
    ws.send(JSON.stringify({id,method,params:params??{expression,returnByValue:true,awaitPromise:true}}));
  });
  await js(null,'Emulation.setDeviceMetricsOverride',{width:340,height:780,deviceScaleFactor:1,mobile:false});
  await wait(650);
  return js;
}
try{
  await build({entryPoints:['web/tests/soundLab.jsx'],bundle:true,minify:true,jsx:'automatic',outfile:path.join(dir,'test.js')});
  const [host,a,b]=await Promise.all(['host','a','b'].map(client));
  const owner=await (await fetch(url+'/api/rooms',{method:'POST',headers:{'Content-Type':'application/json','X-SyncStage-Version':'5.3.0'},
    body:JSON.stringify({nickname:'Host',keyCheck:await encryptJsonPayload(key,{lab:1})})})).json();
  const join=(js,ticket)=>js('window.join(...'+JSON.stringify([url,ticket,key])+')');
  await join(host,owner);
  async function admit(js,nickname){
    await host('approve()');
    const lobby=io(url+'/lobby',{transports:['websocket'],auth:{clientVersion:'5.3.0',roomCode:owner.roomCode}});
    clean.push(()=>lobby.disconnect());
    const approved=once(lobby,'lobby:approved',{signal:AbortSignal.timeout(4500)});
    lobby.emit('lobby:knock',{nickname});
    await join(js,(await approved)[0]);
  }
  await admit(a,'A');
  await a("choose('custom','短音效')");
  await host("choose('bgm','中场音乐')");
  await wait(250);
  await host('button("设为全场 BGM")');
  await wait(1420);
  const spread=values=>Math.round(Math.max(...values)-Math.min(...values));
  const progress=async clients=>{
    const stats=await Promise.all(clients.map(js=>js('stats()')));
    assert.ok(stats.every(s=>s.playing&&s.count===14&&s.volume>0),JSON.stringify(stats));
    assert.equal(new Set(stats.map(s=>s.started)).size,1);
    const phase=stats.map(s=>s.at-s.started-s.position*1000);
    const period=stats[0].duration*1000;
    const delta=spread(phase.map(t=>t-period*Math.round((t-phase[0])/period)));
    assert.ok(delta<160,'music drift '+delta);
    return delta;
  };
  const start=await progress([host,a]);
  await admit(b,'B');
  await wait(350);
  const late=await progress([host,a,b]);
  await host("button('全部');");
  await wait(100);
  await host("button('赛场空气喇叭')");
  await wait(520);
  const builtinStats=await Promise.all([host,a,b].map(js=>js('stats()')));
  const builtinStarts=builtinStats.map(s=>s.events.filter(e=>e.loop===false));
  assert.ok(builtinStarts.every(x=>x.length===1),JSON.stringify(builtinStats));
  const builtin=spread(builtinStarts.map(x=>x[0].at));
  assert.ok(builtin<160,'builtin drift '+builtin);
  await a("button('短音效')");
  await wait(750);
  const stats=await Promise.all([host,a,b].map(js=>js('stats()')));
  const starts=stats.map(s=>s.events.filter(e=>e.loop===false));
  assert.ok(starts.every(x=>x.length===2),JSON.stringify(stats));
  const effect=spread(starts.map(x=>x[1].at));
  assert.ok(effect<160,'effect drift '+effect);
  await b('reconnect()');await wait(350);
  const reconnect=await progress([host,a,b]);
  await wait(3200);
  const loop=await progress([host,a,b]);
  await host('button("停止播放")');
  await wait(200);
  for(const js of [host,a,b])assert.ok(!(await js('stats()')).playing);
  const output={builtinMs:builtin,initialMs:start,lateMs:late,effectMs:effect,reconnectMs:reconnect,loopMs:loop,
    overflow:stats.map(s=>s.overflow),stop:true};
  const asset=fs.readdirSync(path.join(base,'resources/web-dist/assets')).find(s=>/^throw-house-.*mp3$/.test(s));
  const houseBytes=fs.readFileSync(path.join(base,'resources/web-dist/assets',asset));
  output.houseSeconds=await host('decodeHouse('+JSON.stringify(houseBytes.toString('base64'))+')');
  assert.ok(output.houseSeconds>.8&&output.houseSeconds<1.1);
  console.log(output);
  fs.writeFileSync(path.join(dir,'results.json'),JSON.stringify(output,null,2));
  const shot=await host(null,'Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:340,height:1500,scale:1},captureBeyondViewport:true});
  fs.writeFileSync(path.resolve(base,'../sounds.png'),Buffer.from(shot.data,'base64'));
}finally{
  for(const fn of clean.reverse())fn();
  await app.close();
}
