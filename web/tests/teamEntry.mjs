import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
const root=path.resolve(process.env.SETTINGS_RESULTS||'data/iris');
fs.mkdirSync(root,{recursive:true});
const app=fs.mkdtempSync(path.join(root,'demo-')),dist=app+'/resources/web-dist';
fs.mkdirSync(dist,{recursive:true});
const base=path.resolve(process.env.SRE_APP||'data/iris/SyncStage3D');
fs.copyFileSync(base+'/SyncStage3D.exe',app+'/SyncStage3D.exe');
fs.cpSync('web/public/standby',dist+'/standby',{recursive:true});
const record=process.argv.includes('--record');
const assets=base+'/resources/web-dist/assets';
const css=fs.readdirSync(assets).find(s=>s.endsWith('.css'));
fs.copyFileSync(assets+'/'+css,dist+'/app.css');
fs.cpSync('web/public/team-logos',dist+'/team-logos',{recursive:true});
fs.writeFileSync(dist+'/index.html',`<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="connect-src 'self' blob: data:">
<link rel="stylesheet" href="./app.css"><body style="background:black"><div id="root"></div>
<script src="hall.js"></script>`);
await build({entryPoints:['web/tests/teamEntry.jsx'],bundle:true,format:'iife',jsx:'automatic',minify:true,outfile:dist+'/hall.js',
  define:{'import.meta.env':'{}','process.env.NODE_ENV':'"production"'},plugins:[{name:'screen-report',setup(b){
    b.onLoad({filter:/Theater3DStage\.tsx$|theaterMaterials\.ts$|standby\.ts$|resonance\.ts$/},({path:file})=>{
      let contents=fs.readFileSync(file,'utf8').replace(/new URL\('\.\.\/assets\/([^']+)',\s*import.meta.url\).href/g,(_,asset)=>{
        fs.copyFileSync('web/src/assets/'+asset,dist+'/'+asset);
        return JSON.stringify('./'+asset);
      });
      return {contents,loader:'tsx'};
    });
  }}]});
const dir=app;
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
  await js(null,'Emulation.setDeviceMetricsOverride',{width:+(process.env.SRE_WIDTH||1920),height:+(process.env.SRE_HEIGHT||1080),deviceScaleFactor:1,mobile:false});
  await sleep(2900);
  const check=()=>js('window.faults??[location.href,typeof frameAt,document.documentElement.outerHTML.slice(0,350)]');
  assert.deepEqual(await check(),[]);
  const shot=async()=>Buffer.from((await js(null,'Page.captureScreenshot',{format:'jpeg',quality:95})).data,'base64');
  const advance=i=>js('frameAt('+i*1000/60+')');
  await advance(0);
  await sleep(300);
  assert.ok(await js('!!document.querySelector("[data-badge]")'));
  if(process.argv.includes('--check-rim')){
    // Lossless crop of the upper arcs as the lamp crosses and slots close.
    await js('team("spirit")');
    await sleep(350);
    await advance(0);
    assert.ok(await js('!!document.querySelector("[data-badge]")'));
    const clip={x:1000,y:0,width:608,height:312,scale:1};
    for(let i=1;i<=240;i++){
      await advance(i);
      const {data}=await js(null,'Page.captureScreenshot',{format:'png',clip});
      fs.writeFileSync(path.join(root,'rim-'+String(i).padStart(3,'0')+'.png'),Buffer.from(data,'base64'));
      if(i===120)fs.writeFileSync(path.join(root,'spirit.jpg'),await shot());
    }
    assert.deepEqual(await check(),[]);
  }else if(process.argv.includes('--check-kits')){
    const probe=await js('window.testSlits()');
    console.log('Slit depth profiles',probe);
    assert.deepEqual(probe.clear,[255,255,255,255]);
    assert.ok(probe.thin[0]<255 && probe.thin[2]===255);
    assert.equal(probe.thin[0],probe.layered[0]);
    assert.ok(probe.layered[0]<probe.layered[1] && probe.layered[1]<probe.layered[2] && probe.layered[2]<255);
    assert.ok(probe.blade[2]<probe.layered[2]);
    assert.deepEqual(probe.overlap,probe.blade);
    assert.deepEqual(probe.reopened,probe.thin);
    const kits=await js('kitIds');
    for(const [i,id] of [...kits,null].entries()){
      await js('team('+JSON.stringify(id)+')');
      await sleep(65);
      for(let n=0;n<16;n++){
        if(await js('!!document.querySelector("[data-badge]")')===Boolean(id))break;
        await sleep(45);
      }
      assert.equal(await js('!!document.querySelector("[data-badge]")'),Boolean(id),id);
      await advance(i+1);
      await js("document.getAnimations().forEach(a=>a.finish && Number.isFinite(a.effect.getTiming().iterations) && a.finish())");
      if(['tyloo','navi','parivision','spirit',null].includes(id))fs.writeFileSync(root+'/kit-'+(id||'neutral')+'.jpg',await shot());
    }
    await js('enter()');await sleep(35);
    for(let i=30;i<64;i++)await advance(i);
    assert.equal(await js('window.stage'),'falling');
    await js('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))');
    await sleep(50);
    assert.equal(await js('window.stage'),'idle');
    assert.deepEqual(await check(),[]);
    console.log('Checked',kits.length,'kits, neutral mode and Escape');
  }else{
    const loop=Math.round(await js('window.teamPeriod')*60);
    assert.ok(loop>0);
    const times=new Map([[0,'start'],[134,'badge'],[305,'split'],[364,'morph'],[552,'title'],[887,'back']]
      .map(([frame,name])=>[Math.round(frame*loop/1080),name]));
    for(const [frame,name] of [[2,'return'],[14,'exit'],[28,'gather'],[42,'iris'],[54,'portal'],[66,'rush'],[107,'wake'],[204,'seat']])
      times.set(loop+frame,name);
    if(process.argv.includes('--sample-loop')){
      for(let i=0;i<24;i++)times.set(Math.floor(loop*i/24),'phase-'+String(i).padStart(2,'0'));
    }
    let encoder;
    if(record)encoder=spawn('ffmpeg',['-loglevel','error','-y','-f','image2pipe','-framerate','60','-vcodec','mjpeg',
      '-i','pipe:0','-c:v','libx264','-threads','4','-preset','fast','-crf','15','-pix_fmt','yuv420p','-movflags',
      '+faststart',root+'/SyncStage-Team-Entry.mp4'],{stdio:['pipe','ignore','inherit'],windowsHide:true});
    let previous,flight=false;
    try{
      for(let i=0;i<loop+300;i++){
        if(i===loop){await js('enter()');await sleep(50)}
        if(!record && i<loop && i%4 && !times.has(i))continue;
        const [phase,live]=await advance(i);
        if(previous!==phase){console.log(i,phase);previous=phase}
        if(phase==='falling' && live)flight=true;
        if(times.has(i)||record){
          const jpeg=await shot();
          if(times.has(i))fs.writeFileSync(root+'/'+times.get(i)+'.jpg',jpeg);
          if(encoder && !encoder.stdin.write(jpeg))await once(encoder.stdin,'drain');
        }
        if(i===5)assert.deepEqual(await check(),[]);
      }
    }finally{encoder?.stdin.end()}
    if(encoder)assert.equal((await once(encoder,'exit'))[0],0);
    assert.ok(flight);
    assert.equal(previous,'idle');
    assert.deepEqual(await check(),[]);
  }
}finally{socket?.close();child.kill()}
