import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
// Run from the repository root. SRE_APP can point to any trusted local preview.
const root=path.resolve(process.env.AVATAR_OUTPUT||'data/friends51');
const base=path.resolve(process.env.SRE_APP||'data/friends51/SyncStage3D');
const allowed=['casual','side','back','three','cheer','front','kits','divisions','faces','hats','uniform','reverse','blackgold','blg','val-shirts','val-backs','lol-shirts','lol-backs','cs2-shirts','cs2-backs','marks','prestige','tyloo','clubs','clubbacks','motion','near','row','audience','seat','night'];
const args=process.argv.slice(2);
const shots=args.length?args:allowed;
if(shots.some(s=>!allowed.includes(s)))throw Error('Unknown view');
fs.mkdirSync(root,{recursive:true});
const app=fs.mkdtempSync(path.join(root,'fixture-')),dist=app+'/resources/web-dist';
fs.mkdirSync(dist,{recursive:true});
fs.copyFileSync(base+'/SyncStage3D.exe',app+'/SyncStage3D.exe');
fs.writeFileSync(dist+'/index.html','<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="./hall.css"><style>*{margin:0}#root,#root>div{width:100vw;height:100vh;overflow:hidden}</style><body><div id="root"></div><script src="hall.js"></script>');
await build({entryPoints:['web/tests/friends51.jsx'],bundle:true,format:'iife',jsx:'automatic',minify:true,outfile:dist+'/hall.js',
  define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'screen-report',setup(b){
    b.onLoad({filter:/Theater3DStage\.tsx$|theaterMaterials\.ts$$/},({path:file})=>{
      let contents=fs.readFileSync(file,'utf8').replace(/new URL\('\.\.\/assets\/([^']+)',\s*import.meta.url\).href/g,(_,asset)=>{
        fs.copyFileSync('web/src/assets/'+asset,dist+'/'+asset);
        return JSON.stringify('./'+asset);
      });
      if(file.endsWith('tsx')){
        contents=contents.replace('const wakeFovBoost =','if(window.detail){targetCamPos.set(...window.detail[0]);targetLookAt.set(...window.detail[1]);viewFov=window.detail[2];}const wakeFovBoost =');
      }
      return {contents,loader:'tsx'};
    })
  }}]});
fs.copyFileSync(base+'/resources/web-dist/assets/'+fs.readdirSync(base+'/resources/web-dist/assets').find(f=>f.endsWith('.css')),dist+'/hall.css');
fs.cpSync('web/public/team-logos',dist+'/team-logos',{recursive:true});
const dir=path.join(app,'profile');
const server=net.createServer().listen(0,'127.0.0.1');
await once(server,'listening');
const port=server.address().port;
await new Promise(done=>server.close(done));
const child=spawn(path.join(app,'SyncStage3D.exe'),[],{cwd:app,windowsHide:false,stdio:'ignore',env:{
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

  await js(null,'Emulation.setDeviceMetricsOverride',{width:2000,height:1100,deviceScaleFactor:1,mobile:false});
  await sleep(500);
  const shot=async name=>{
    const img=name==='marks'||name==='divisions'||name.includes('-')
      ?{data:await js("document.querySelector('#root canvas').toDataURL().split(',')[1]")}
      :await js(null,'Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(root+'/'+name+'.png',Buffer.from(img.data,'base64'));
    const issues=await js('window.issues');
    if(issues.length)throw Error(issues.join(' '));
    console.log(name);
  }
  for(const name of shots){
    if(name==='motion'){
      await js('window.show("front")');
      const proc=spawn('ffmpeg',['-loglevel','error','-y','-f','image2pipe','-framerate','30','-c:v','mjpeg','-i','pipe:0','-an','-pix_fmt','yuv420p','-c:v','libx264','-preset','fast','-crf','16','-movflags','+faststart',root+'/motion.mp4'],{stdio:['pipe','ignore','inherit'],windowsHide:true});
      const closed=once(proc,'close');
      try{
      for(let i=0;i<234;i++){
        const bytes=Buffer.from(await js('window.poseFrame('+i+')'),'base64');
        if(!proc.stdin.write(bytes))await once(proc.stdin,'drain');
      }
      }finally{proc.stdin.end()}
      if((await closed)[0]!==0)throw Error('ffmpeg');
      continue;
    }
    await js('window.show("'+name+'")');
    await sleep(300);
    await shot(name);
  }
}finally{socket?.close();child.kill()}
