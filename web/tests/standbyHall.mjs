import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {createInterface} from 'node:readline';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const root=path.resolve('data/umbra');
fs.mkdirSync(root,{recursive:true});
const app=fs.mkdtempSync(path.join(root,'demo-')),dist=app+'/resources/web-dist';
fs.mkdirSync(dist,{recursive:true});
const base=path.resolve(process.env.SRE_APP||'data/rhrc/SyncStage3D');
fs.copyFileSync(base+'/SyncStage3D.exe',app+'/SyncStage3D.exe');
fs.cpSync('web/public/standby',dist+'/standby',{recursive:true});
const perf=process.argv.includes('--gpu'),record=process.argv.includes('--record');
if(perf)execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=size=1920x1080:rate=60',
  '-t','4','-an','-c:v','libx264','-threads','3','-preset','ultrafast','-pix_fmt','yuv420p',dist+'/local.mp4']);
fs.writeFileSync(dist+'/index.html','<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="./hall.css"><style>*{margin:0}#root,#root>div{width:100vw;height:100vh;overflow:hidden}</style><body><div id="root"></div><script src="hall.js"></script>');
await build({entryPoints:['web/tests/standbyHall.jsx'],bundle:true,format:'iife',jsx:'automatic',minify:true,outfile:dist+'/hall.js',
  define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'screen-report',setup(b){
    b.onLoad({filter:/Theater3DStage\.tsx$|theaterMaterials\.ts$|standby\.ts$|resonance\.ts$/},({path:file})=>{
      let contents=fs.readFileSync(file,'utf8').replace(/new URL\('\.\.\/assets\/([^']+)',\s*import.meta.url\).href/g,(_,asset)=>{
        fs.copyFileSync('web/src/assets/'+asset,dist+'/'+asset);
        return JSON.stringify('./'+asset);
      });
      if(file.endsWith('resonance.ts')&&!perf)contents=contents.replace('common.shadowWeight.value=quality===2?0:', 'common.shadowWeight.value=window.skipInk||quality===2?0:');
      if(file.endsWith('standby.ts')&&!perf)contents=contents.replace('kinetic.render(renderer,kineticTime,','kinetic.render(renderer,window.fixtureTime??kineticTime,').replace('if(kinetic && nextDraw>.0038)','if(false)')
        .replace('budget.observe(dt)','void 0')
        .replace('prefs.brightness,members,speaking,','prefs.brightness,window.demoGuests(),window.demoVoice(),');
      if(file.endsWith('tsx'))contents=contents.replace('      const standbyScreen=interior.standbyScreen;', '      window.beginGpu(gl);const standbyScreen=interior.standbyScreen;').replaceAll('renderer.render(scene,camera);',
        'renderer.render(scene,camera);window.afterDraw(renderer,screenMesh.material,standbyScreen,hasActiveSignal);');
      return {contents,loader:'tsx'};
    });
  }}]});
const dir=app;
const samples=[];
let gpu,counter;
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
  await sleep(3400);
  const check=await js('window.screenInfo??null');
  assert.ok(check?.loaded,JSON.stringify(check)||'Missing atlas');
  console.log(check);
  const switchTo=async(mode,view='seat',delay=900)=>{
    await js('mode('+JSON.stringify(mode)+','+JSON.stringify(view)+')');
    await sleep(delay);
    return js('window.screenInfo');
  };
  const shot=async t=>Buffer.from(await js('shot('+t+')'),'base64');
  const photo=async(name,t)=>fs.writeFileSync(root+'/'+name+'.jpg',await shot(t));
  if(!perf){
    await photo('seat',19);
    await photo('seat-logo',38);
    if(!process.argv.includes('--seat'))await switchTo('art','focus',1800);
    for(const [name,t] of Object.entries({opening:0,early:5.2,merge:6.12,iris:9.3,drum:11.45,split:13.65,release:14.1,arches:19,
      arrival:24,chairs:26.5,late:28,gather:32,surge:34,title:36.4,hold:39,settle:42,scatter:48,loop:51.98333})){
      await js('window.fixtureTime='+t);
      await sleep(name==='chairs'?1100:340);
      await photo(name,t);
      if(name==='hold'){
        await js('window.skipInk=true');await photo('open-light',t);await js('window.skipInk=false');
      }
    }
    if(record){
      // Reset the simulated group to its initial state before frame zero.
      for(let i=0;i<90;i++)await shot(0);
      const encode=spawn('ffmpeg',['-y','-loglevel','error','-f','image2pipe','-framerate','60','-vcodec','mjpeg',
        '-i','pipe:0','-c:v','libx264','-threads','4','-preset','fast','-crf','15','-pix_fmt','yuv420p',
        '-movflags','+faststart',root+(process.argv.includes('--seat')?'/SyncStage-Resonance-Seat.mp4':'/SyncStage-Umbra.mp4')],{stdio:['pipe','ignore','inherit'],windowsHide:true});
      try{
        for(let i=0;i<3120;i++){
          const jpeg=await shot(i/60);
          if(!encode.stdin.write(jpeg))await once(encode.stdin,'drain');
        }
      }finally{encode.stdin.end()}
      assert.equal((await once(encode,'exit'))[0],0);
    }
  }else{
    const process3D=[];
    // Resolve only the GPU child of this isolated WebView2 instance.
    counter=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',`
      $ErrorActionPreference='Stop'
      $target=Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" |
        Where-Object { $_.CommandLine -like '*--type=gpu-process*' -and $_.CommandLine -like '*${path.basename(app)}*' } |
        Select-Object -First 1 -ExpandProperty ProcessId
      if(!$target){exit 0}
      while($true){
        $sample=Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Filter "Name LIKE 'pid_${'$'}{target}_%engtype_3D'" |
          Measure-Object -Property UtilizationPercentage -Sum
        if($sample.Count){[Console]::WriteLine($sample.Sum)}
        Start-Sleep -Milliseconds 980
      }`],{windowsHide:true,stdio:['ignore','pipe','inherit']});
    createInterface({input:counter.stdout}).on('line',s=>{if(s&&Number.isFinite(+s))process3D.push([Date.now(),+s])});
    gpu=spawn('nvidia-smi',['--id=0','--query-gpu=utilization.gpu,utilization.decoder,memory.used','--format=csv,noheader,nounits','--loop-ms=250'],{windowsHide:true,stdio:['ignore','pipe','inherit']});
    createInterface({input:gpu.stdout}).on('line',s=>{const v=s.split(',').map(Number);if(v.length===3&&v.every(Number.isFinite))samples.push([Date.now(),...v])});
    const report=[];
    await sleep(2500);
    const average=(data,start,i)=>{const a=data.filter(r=>r[0]>start);return a.length?+(a.reduce((s,r)=>s+r[i],0)/a.length).toFixed(2):null};
    const cycle=process.argv.includes('--cycle');
    const modes=cycle?['art','movie']:['static','arc','kinetic','art','movie','art','arc','movie'];
    for(const mode of modes){
      const initial=await switchTo(mode,'seat',3200);
      await js('startSample()');
      const start=Date.now();
      await sleep(cycle&&mode==='art'?52000:6200);
      const result=await js('endSample()'),after=await js('window.screenInfo');
      assert.deepEqual(Object.keys(result.active),[mode==='movie'?'movie':'art']);
      assert.equal(initial.x!==after.x,mode==='art'||mode==='arc'||mode==='kinetic');
      const row={mode,...result,board:average(samples,start,1),decode:average(samples,start,2),
        vram:average(samples,start,3),webview3D:average(process3D,start,1)};
      console.log(row);report.push(row);
      fs.writeFileSync(root+'/gpu.json',JSON.stringify(report,null,2));
    }
    const transitions={};
    if(cycle){
      await sleep(6400);
      transitions.afterPlayback=await js('window.screenInfo');
      assert.equal(transitions.afterPlayback.key,'movie');
      assert.equal(transitions.afterPlayback.allocated,false);
    }
    for(const [mode,key] of Object.entries({paused:'movie',loading:'waiting',stopped:'waiting',closed:'waiting',art:'art'})){
      transitions[mode]=await switchTo(mode,'seat',mode==='closed'||mode==='art'?2600:500);
      assert.equal(transitions[mode].key,key,mode);
    }
    // A rapid stop, clear and reselect must stay black until the new
    // movie. Check all rendered frames, not just the final sample.
    await switchTo('movie');
    await js('startSample()');
    for(let n=0;n<20;n++){
      await switchTo('paused','seat',50);
      await switchTo('art','seat',125);
      await switchTo('loading','seat',70);
      await switchTo('movie','seat',90);
    }
    transitions.rapid=await js('endSample()');
    assert.ok(transitions.rapid.active.movie && transitions.rapid.active.waiting && !transitions.rapid.active.art);
    fs.writeFileSync(root+'/transitions.json',JSON.stringify(transitions,null,2));
  }
}finally{gpu?.kill();counter?.kill();socket?.close();child.kill()}


