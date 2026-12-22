import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
const root=path.resolve(process.env.SRE_LAB_DIR||'data/srE');
const base=path.resolve(process.env.SRE_APP||'data/srE/preview/SyncStage3D');
import {createInterface} from 'node:readline';
import {execFileSync} from 'node:child_process';
fs.mkdirSync(root,{recursive:true});
const app=process.env.SRE_LAB_DIR?fs.mkdtempSync(path.join(root,'sr-test-')):path.join(root,'hall-test'),dist=app+'/resources/web-dist';
fs.mkdirSync(dist,{recursive:true});
fs.copyFileSync(base+'/SyncStage3D.exe',app+'/SyncStage3D.exe');
for(const name of ['gaming','rtx'])if(fs.existsSync(base+'/resources/bin/'+name))fs.cpSync(base+'/resources/bin/'+name,app+'/resources/bin/'+name,{recursive:true});
fs.writeFileSync(dist+'/index.html','<!doctype html><meta charset="utf-8"><style>*{margin:0}#root,#root>div{width:100vw;height:100vh;overflow:hidden}</style><body><div id="root"></div><script src="hall.js"></script>');
await build({entryPoints:['web/tests/srHall.jsx'],bundle:true,format:'iife',jsx:'automatic',minify:true,outfile:dist+'/hall.js',
  define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'screen-report',setup(b){
    b.onLoad({filter:/Theater3DStage\.tsx$|theaterMaterials\.ts$/},({path:file})=>{
      let contents=fs.readFileSync(file,'utf8').replace(/new URL\('\.\.\/assets\/([^']+)',\s*import.meta.url\).href/g,(_,asset)=>{
        fs.copyFileSync('web/src/assets/'+asset,dist+'/'+asset);
        return JSON.stringify('./'+asset);
      });
      if(file.endsWith('tsx')){
        if(!contents.includes('renderer.render(scene,camera);'))throw Error('Update render instrumentation');
        contents=contents.replaceAll('renderer.render(scene,camera);','renderer.render(scene,camera);window.hallFrame(revision,videoTexture,rtx,screenMesh.material,renderer);');
        const marker='reportSceneQuality(scale,experiment ? scenePass.smaaState : sceneBudget.state);';
        if(!contents.includes(marker))throw Error('Update scene pass instrumentation');
        contents=contents.replace(marker,'window.hallFrame(revision,videoTexture,rtx,screenMesh.material,renderer);'+marker);
      }
      return {contents,loader:'tsx'};
    })
  }}]});
const dir=fs.mkdtempSync(path.join(root,'hall-'));
const rate=Number(process.env.SRE_RATE||3),count=Number(process.env.SRE_COUNT||480);
const tag=process.env.SRE_TAG||'run';
const report=[],samples=[];
let gpu;
const mode=process.argv[2];
const server=net.createServer().listen(0,'127.0.0.1');
await once(server,'listening');
const port=server.address().port;
await new Promise(done=>server.close(done));
const child=spawn(path.join(app,'SyncStage3D.exe'),[],{cwd:app,windowsHide:mode!=='picker',stdio:'ignore',env:{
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
  await sleep(1000);
  if(process.env.SRE_HDR==='1'){
    const {checkHDR}=await import('./hdrTransport.mjs');
    const info=await checkHDR(js);
    fs.writeFileSync(root+'/hdrTransport.json',JSON.stringify(info,null,2));
    console.log(JSON.stringify(info));
  }
  if(process.env.SRE_HDR!=='1'||process.env.SRE_MODES){
  const file='data/sr36/av1-'+rate+'.obu';
  const packets=JSON.parse(execFileSync('ffprobe',['-v','error','-f','obu','-show_packets','-show_entries','packet=pos,size,flags','-of','json',file])).packets.map(p=>[+p.size,+p.pos,p.flags.includes('K')]);
  if(packets.length!==180)throw Error('fixture');
  await js('window.camera='+JSON.stringify(process.env.SRE_CAMERA||'cinema')+';window.testFallback='+(process.env.SRE_FAIL==='1'));
  await js('clipHall(...'+JSON.stringify([fs.readFileSync(file).toString('base64'),packets])+')');
  gpu=spawn('nvidia-smi',['--id=0','--query-gpu=utilization.gpu,utilization.decoder,memory.used','--format=csv,noheader,nounits','--loop-ms=200'],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  createInterface({input:gpu.stdout}).on('line',s=>{const v=s.split(',').map(Number);if(v.length===3&&v.every(Number.isFinite))samples.push([Date.now(),...v])});
  for(const option of (process.env.SRE_MODES||'original-off,gaming-rgba,gaming-gpu,rtx-gpu,rtx-rgba').split(',')){
    const [mode,path]=option.split('-');
    const init=await js('beginHall(...'+JSON.stringify([mode,path])+')');
    console.log(option,JSON.stringify(init));
    const fallback=process.env.SRE_EXPECT_DRIVER_OFF==='1'&&mode==='rtx';
    if(init.error||!init.w||(fallback?init.failed!=='unsupported'||init.current:
        init.failed||mode!=='original'&&!init.current))throw Error('Unexpected screen state');
    if(process.env.SRE_QUALITY==='1'){
      const len=1920*1080*3/2;
      const ref=option==='original-ref'?fs.openSync('data/sr36/ref.yuv','r'):null;
      const buf=Buffer.alloc(len);
      for(let i=0;i<12;i++){
        const frame=6+i*15;
        if(ref!==null && fs.readSync(ref,buf,0,len,frame*len)!==len)throw Error('reference truncated');
        const snap=await js('freezeHall('+frame+','+(ref===null?'null':JSON.stringify(buf.toString('base64')))+',true)');
        if(typeof snap!=='string')throw Error('missing screenshot '+frame);
        fs.writeFileSync(root+'/'+tag+'-'+option+'-'+i+'.png',Buffer.from(snap.split(',')[1],'base64'));
      }
      if(ref!==null)fs.closeSync(ref);
      console.log('Sampled',option,JSON.stringify(await js('window.stat')));
      continue;
    }
    const {rows,stat}=await js('playHall('+count+')');
    if(!rows.length)throw Error('No unique frames');
    const readings=samples.filter(s=>s[0]>=rows[0][1]&&s[0]<=rows.at(-1)[1]);
    const avg=(rows,k)=>+(rows.reduce((n,r)=>n+r[k],0)/rows.length).toFixed(2);
    const gaps=rows.slice(1).map((r,i)=>r[1]-rows[i][1]).sort((a,b)=>a-b);
    const ai=rows.filter(r=>r[2]!=='filter');
    if(fallback&&ai.length)throw Error('Inactive driver published AI frames');
    const result={option,rate,count,elapsed:rows.at(-1)[1]-rows[0][1],frames:rows.length,ai:ai.length,shared:ai.filter(r=>r[2]==='gpu').length,
      fps:+(rows.length*60/count).toFixed(2),gpu:avg(readings,1),vram:avg(readings,3),samples:readings.length,
      p95:+gaps[Math.floor(gaps.length*.95)].toFixed(2),max:+gaps.at(-1).toFixed(2),ms:avg(ai,3),stat};
    console.log(JSON.stringify(result));
    report.push(result);fs.writeFileSync(root+'/'+tag+'.json',JSON.stringify(report,null,2));
    if(process.env.SRE_SHOTS!=='0')for(const frame of [48,120]){
      const snap=await js('freezeHall('+frame+')');
      if(typeof snap!=='string')throw Error('Missing picture '+JSON.stringify(await js('window.stat')));
      fs.writeFileSync(root+'/'+tag+'-'+option+'-'+frame+'.png',Buffer.from(snap.split(',')[1],'base64'));
    }
  }
  }
}finally{gpu?.kill();socket?.close();child.kill();console.log(path.basename(dir))}
