import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
import http from 'node:http';
const root=path.resolve('data/picture-pack');
const app=fs.mkdtempSync(path.join(root,'ui-')),dist=app+'/resources/web-dist';
fs.mkdirSync(dist,{recursive:true});
fs.copyFileSync('desktop/target/debug/SyncStage3D.exe',app+'/SyncStage3D.exe');
fs.cpSync(process.env.SYNCSTAGE_TEST_CODEC_DIR||'data/codec38/codec',app+'/resources/bin/codec',{recursive:true});
const pin=JSON.parse(fs.readFileSync('desktop/rtx/rtx-lock.json','utf8'));
const filename='syncstage-rtx-win64-v1-'+pin.sha256.slice(0,16)+'.zip';
let requests=0;
const local=http.createServer((req,res)=>{
  if(req.url!=='/'+filename){res.writeHead(404);res.end();return}
  requests++;
  res.writeHead(200,{'Content-Length':pin.size});
  fs.createReadStream(root+'/serve/'+filename).pipe(res);
}).listen(0,'127.0.0.1');
await once(local,'listening');
process.env.SYNCSTAGE_TEST_RTX_PORT=String(local.address().port);
fs.writeFileSync(dist+'/index.html','<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="panel.css"><style>*{box-sizing:border-box}body{font-family:"Microsoft YaHei",sans-serif;background:#101116;margin:0}button{color:inherit;font:inherit;background:none;padding:0;border:0}h2{margin:0}.room-shell{height:100vh}.rp-sheet{top:10px!important;bottom:10px!important}</style><body><div id="root"></div><script src="panel.js"></script>');
await build({stdin:{resolveDir:path.resolve('web'),loader:'tsx',contents:`
import {createRoot} from 'react-dom/client';
import {PicturePanel} from './src/components/PicturePanel';
import {ReceiverSR} from './src/utils/receiverSR';
import './src/components/CinemaView.css';
import './src/components/RoomPanels.css';
createRoot(document.getElementById('root')).render(<div className="room-shell"><section className="rp-sheet"><header className="rp-heading"><h2>画面增强</h2></header><div className="rp-scroll"><PicturePanel sharing={false}/></div></section></div>);
window.errs=[];window.phases=[];syncstageDesktop.onRtxInstall(e=>window.phases.push(e.phase));
chrome.webview.addEventListener('message',({data})=>{if(data.error)window.errs.push(data.error)});
window.ctx=document.createElement('canvas').getContext('webgl2');
const sr=new ReceiverSR();
let i=0;
setInterval(()=>sr.choose(performance.now(),'smart',1,1280,720,1920,1080,{fps:60,bitsPerPixel:.04},i++),16);
`},bundle:true,format:'iife',jsx:'automatic',outfile:dist+'/panel.js',define:{'process.env.NODE_ENV':'"production"'}});
const clients=[];
async function openViewer(){
  const dir=fs.mkdtempSync(path.join(root,'hall-'));
  const server=net.createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  await new Promise(done=>server.close(done));
  const child=spawn(path.join(app,'SyncStage3D.exe'),[],{cwd:app,windowsHide:!process.env.HDR_CAPTURE,stdio:'ignore',env:{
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
    clients.push(()=>{socket.close();child.kill()});
    return {js,child};
  }catch(e){socket?.close();child.kill();throw e}
}

try{
  const {js}=await openViewer();
  const wait=async expr=>{
    for(let i=0;i<180;i++){if(await js(expr)===true)return;await sleep(200)}
    throw Error(expr+' '+await js('document.body.innerText'));
  };
  const picture=async name=>{
    const clip=await js('(()=>{const {x,y,width,height}=document.querySelector(".rp-sheet").getBoundingClientRect();return {x,y,width,height,scale:1}})()');
    const {data}=await js('', 'Page.captureScreenshot',{format:'png',clip});
    fs.writeFileSync(root+'/'+name+'.png',Buffer.from(data,'base64'));
  };
  await wait('!!document.querySelector(".pp-head")');
  console.log('inventory',await js('syncstageDesktop.videoEngines()'));
  await js('document.querySelector("[data-picture=smart]").click()');
  await sleep(1600);
  console.log('GPU sample',await js('syncstageDesktop.viewerGpu()'));
  await wait('document.querySelector(".pic-packs")?.dataset.offer==="true"');
  await sleep(350);
  await picture('recommend');
  assert.equal(requests,0);
  await js('document.querySelector(".pp-get").click()');
  await wait('!!document.querySelector(".pp-body > [role=status]")');
  assert.deepEqual(await js('[...new Set(window.phases)]'),['download','verify','probe']);
  console.log('errors',await js('window.errs'));
  console.log('install',await js('document.querySelector(".pp-body [role=status]").innerText'));
  console.log('result',await js('syncstageDesktop.videoEngines()'));
  await sleep(550);
  await picture('installed');
  assert.equal(await js('document.querySelector(".pp-body [role=status]").innerText'),'RTX 画面测试通过，已可使用。');
  assert.equal(requests,1);
  const pixels=await js(`(async()=>{
    const session=syncstageDesktop.openRtxVideo([640,360,960,540],'rtx',false);
    try{
      const data=new Uint32Array(await session.ready);
      for(let j=0;j<640*360;j++)data[j]=(j%640<320?0xff202020:0xffdcdcdc);
      await session.frame(1);
      return [data[640*360+960*270+240]&255,data[640*360+960*270+720]&255];
    }finally{session.close()}
  })()`);
  console.log('RTX output',pixels);
  assert.ok(pixels[0]<96&&pixels[1]>144);
  await js('document.querySelector(".pp-actions button").click()');
  await wait('document.querySelector(".pp-actions button")?.innerText==="确认移除"');
  await js('document.querySelector(".pp-actions button").click()');
  await wait('!!document.querySelector(".pp-body > [role=status]")');
  console.log('removal errors',await js('window.errs'),await js('document.querySelector(".pp-body [role=status]").innerText'));
  const result=await js('syncstageDesktop.videoEngines()');
  assert.equal(result.rtx,null);
  assert.equal(result.d3d11va,true);
  console.log('Verified recommendation, user consent, installation, live render and removal');
}finally{
  for(const close of clients)close();
  local.close();
}
