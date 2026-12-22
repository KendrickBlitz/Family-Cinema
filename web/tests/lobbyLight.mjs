import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
// Isolated Windows preview. No real room, device access, installation or HDR switch.
const root=path.resolve(process.env.SETTINGS_RESULTS||'data/lobby-light');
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
  await resize(1920,1080);
  await sleep(2100);
  if(process.argv.includes('--team')){
    await js('localStorage.setItem("syncstage_favorite_team","aurora")');
    await js(null,'Page.reload',{});
    await sleep(2200);
    assert.ok(await js('!!document.querySelector("[data-badge]")'));
  }
  if(process.argv.includes('--record')){
    // Advance only the wordmark's rAF clock. The room and network are unused.
    await resize(1440,900);
    await js(null,'Page.enable',{});
    await sleep(400);
    await js(`(()=>{
      const realRAF=window.requestAnimationFrame.bind(window);
      let held,locked=false;
      const p=WebGL2RenderingContext.prototype,clear=p.clear;
      p.clear=function(bits){
        if(this.canvas?.classList.contains('lobby-ascii-wordmark')) locked=true;
        return clear.call(this,bits);
      };
      window.requestAnimationFrame=fn=>realRAF(t=>{
        locked=false;
        const raf=window.requestAnimationFrame;
        window.requestAnimationFrame=cb=>{
          if(locked && cb===fn){held=cb;window.movieT=t;return -1}
          return raf(cb);
        };
        try{fn(t)}finally{window.requestAnimationFrame=raf}
      });
      window.moveLight=dt=>{
        if(!held)return false;
        window.movieT=(window.movieT||performance.now())+dt;
        const raf=window.requestAnimationFrame;
        window.requestAnimationFrame=()=>-1;
        try{held(window.movieT)}finally{window.requestAnimationFrame=raf}
        return true;
      };
    })()`);
    await sleep(240);
    assert.ok(await js('window.moveLight(0)'));
    const file=path.join(root,'SyncStage-Lobby.mp4');
    const encoder=spawn('ffmpeg',['-loglevel','error','-y','-f','image2pipe','-framerate','60','-vcodec','mjpeg','-i','pipe:0',
      '-c:v','libx264','-threads','4','-preset','fast','-crf','15','-pix_fmt','yuv420p','-movflags','+faststart',file],
      {stdio:['pipe','ignore','inherit'],windowsHide:true});
    try{
      for(let i=0;i<(process.argv.includes('--team')?1080:840);i++){
        await js('window.moveLight(1000/60)');
        const {data}=await js(null,'Page.captureScreenshot',{format:'jpeg',quality:96});
        if(!encoder.stdin.write(Buffer.from(data,'base64')))await once(encoder.stdin,'drain');
      }
    }finally{encoder.stdin.end()}
    assert.equal((await once(encoder,'exit'))[0],0);
  }else{
    await js(`(()=>{
      const target=document.querySelector('.lobby-ascii-wordmark');
      const data=window.stamps=[];
      let raf;
      function tick(t){raf=t;requestAnimationFrame(tick)}
      requestAnimationFrame(tick);
      for(const [proto,name] of [[CanvasRenderingContext2D.prototype,'clearRect'],[WebGL2RenderingContext.prototype,'clear']]){
        const fn=proto[name];
        proto[name]=function(...args){
          if(this.canvas===target && raf && data.at(-1)!==raf)data.push(raf);
          return fn.apply(this,args);
        };
      }
    })()`);
    await sleep(14500);
    const stamps=await js('window.stamps');
    assert.ok(stamps.length>50);
    const gaps=stamps.slice(1).map((t,i)=>t-stamps[i]).sort((a,b)=>a-b);
    const fps=gaps.length*1000/(stamps.at(-1)-stamps[0]);
    const summary={frames:stamps.length,fps:+fps.toFixed(2),p95:gaps[Math.floor(gaps.length*.95)],long:gaps.filter(v=>v>40).length};
    fs.writeFileSync(path.join(root,process.argv.includes('--baseline')?'baseline.json':'current.json'),JSON.stringify(summary));
    console.log(summary);
  }
}finally{socket?.close();child.kill()}
