import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
const manage=process.argv.includes('--manage-hdr');
const review=process.argv.includes('--review');
if(review&&(manage||process.env.SIM_WHITE!=='480'))throw Error('Use SIM_WHITE=480 for simulated review');
const gray=process.argv[2]==='--gray'?process.argv[3]:null;
if(process.argv.includes('--gray')&&(!['sdr','hdr'].includes(gray)||manage||process.env.SRE_SETTINGS==='1'||process.env.HDR_PICTURE||process.env.SIM_WHITE))
  throw Error('Use hdrGray.py with a real display and no simulation flags');
const settings=process.env.SRE_SETTINGS==='1';
if(settings&&(manage||process.env.HDR_PICTURE))throw Error('Settings test requires standalone SDR playback');
if(manage&&!process.env.HDR_ADDR)throw Error('Use hdrManaged.py --toggle');
const root=path.resolve(gray?'data/hdr-gray-test':manage?'data/hdr311':process.env.SRE_LAB_DIR||'data/hdr310');
const base=path.resolve(process.env.SRE_APP||(gray?'data/rim/SyncStage3D':manage?root:'data/hdr38/preview/SyncStage3D'));
import {createInterface} from 'node:readline';
import {execFileSync} from 'node:child_process';
const joint=manage?process.env.HDR_SCENARIO==='joint':!!process.env.HDR_PICTURE;
fs.mkdirSync(root,{recursive:true});
const app=manage||joint||settings||process.env.SRE_LAB_DIR?fs.mkdtempSync(path.join(root,'hall-test-')):path.join(root,'hall-test'),dist=app+'/resources/web-dist';
fs.mkdirSync(dist,{recursive:true});
fs.copyFileSync(base+'/SyncStage3D.exe',app+'/SyncStage3D.exe');
const white=manage?0:Number(process.env.SIM_WHITE||0);
const component=path.join(process.env.SRE_LAB_DIR?base:root,'resources/bin/rtx-hdr');
if(joint){
  for(const name of ['rtx','gaming']){
    const dir=path.join(manage?path.join(root,'preview/SyncStage3D'):base,'resources/bin',name);
    if(fs.existsSync(dir))fs.cpSync(dir,path.join(app,'resources/bin',name),{recursive:true});
  }
}
if(!gray&&fs.existsSync(component))fs.cpSync(component,app+'/resources/bin/rtx-hdr',{recursive:true,filter:f=>!/[.](exp|lib)$/.test(f)});
fs.writeFileSync(dist+'/index.html','<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="./hall.css"><style>*{margin:0}#root,#root>div{width:100vw;height:100vh;overflow:hidden}</style><body><div id="root"></div><script src="hall.js"></script>');
await build({entryPoints:[settings?'web/tests/settingsPlayback.jsx':'web/tests/hdrEnhance.jsx'],bundle:true,format:'iife',jsx:'automatic',minify:true,outfile:dist+'/hall.js',
  define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'screen-report',setup(b){
    if(settings)b.onLoad({filter:/[.](js|wasm)$/},args=>{
      if(args.suffix?.startsWith('?url'))return {contents:fs.readFileSync(args.path),loader:'file'};
    });
    b.onLoad({filter:/Theater3DStage\.tsx$|theaterMaterials\.ts$|hdrCapabilities\.ts$|VideoEquipment\.tsx$/},({path:file})=>{
      let contents=fs.readFileSync(file,'utf8').replace(/new URL\('\.\.\/assets\/([^']+)',\s*import.meta.url\).href/g,(_,asset)=>{
        fs.copyFileSync('web/src/assets/'+asset,dist+'/'+asset);
        return JSON.stringify('./'+asset);
      });
      if(file.endsWith('hdrCapabilities.ts')&&white){
        if(!contents.includes('await host.viewerDisplay().catch(()=>null)'))throw Error('probe changed');
        contents=contents.replace('await host.viewerDisplay().catch(()=>null)',JSON.stringify({active:true,device:'SIMULATED',white,peak:507.6,sustained:455.5,bits:10}));
      }
      if(file.endsWith('VideoEquipment.tsx')){
        if(review)contents=contents.replace('window.syncstageDesktop?.viewerDisplay?.()','Promise.resolve(readEquipment().display)');
      }else if(file.endsWith('tsx')){
        if(!contents.includes('renderer.render(scene,camera);'))throw Error('Update render instrumentation');
        contents=contents.replaceAll('renderer.render(scene,camera);','renderer.render(scene,camera);window.roomPrecision="direct";window.hallFrame(revision,videoTexture,hdr,hdrActive,renderer);');
        const marker='reportSceneQuality(scale,experiment ? scenePass.smaaState : sceneBudget.state);';
        if(!contents.includes(marker))throw Error('Update scene pass instrumentation');
        contents=contents.replace(marker,'window.roomPrecision=scenePass.precision;window.hallFrame(revision,videoTexture,hdr,hdrActive,renderer);'+marker);
      }
      return {contents,loader:'tsx'};
    })
  }}]});
const dir=fs.mkdtempSync(path.join(root,'hall-'));
const count=Number(process.env.SRE_COUNT||300);
const tag=process.env.SRE_TAG||(settings?'settings41':'run');
const report=[],samples=[];
let gpu;

const server=net.createServer().listen(0,'127.0.0.1');
await once(server,'listening');
const port=server.address().port;
await new Promise(done=>server.close(done));
const child=spawn(path.join(app,'SyncStage3D.exe'),[],{cwd:app,windowsHide:!gray,stdio:'ignore',env:{
  ...process.env,LOCALAPPDATA:dir,APPDATA:dir,WEBVIEW2_USER_DATA_FOLDER:path.join(dir,'user'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --mute-audio --remote-debugging-port='+port}});
let socket;
const watchdog=gray?setTimeout(()=>{child.kill();process.exit(1)},90000):null;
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
  if(!gray)await js(null,'Emulation.setDeviceMetricsOverride',{width:+(process.env.SRE_WIDTH||1920),height:+(process.env.SRE_HEIGHT||1080),deviceScaleFactor:1,mobile:false});
  await sleep(1000);

  if(review){
    const {reviewTest}=await import('./hdrReview.mjs');
    await reviewTest(js,root);
  }else if(gray){
    const {extended,display}=await js('prepare("",[],false,true)');
    const hdr=gray==='hdr';
    if(!display||extended!==hdr||display.active!==hdr)throw Error('Unexpected WebView or DXGI output');
    const {white,peak,sustained}=display;
    const cases={};
    for(const opt of hdr?['off','smart','uncal','black','darkroom']:['off','black','darkroom']){
      const status=await js('grayChart("'+opt+'")');
      const measured=execFileSync(path.join(root,'probe.exe'),[String(child.pid)],{timeout:8000,encoding:'utf8',windowsHide:true});
      cases[opt]={...JSON.parse(measured),...status};
    }
    const samples=[];
    if(process.env.HDR_MOVIE_TEST){
      const blob=fs.readFileSync(process.env.HDR_MOVIE_TEST);
      if(blob.length>48*1024*1024)throw Error('Use a short fixture');
      const aspect=await js('loadMovie("'+blob.toString('base64')+'")');
      for(const t of [0.5,3.5,7.5]){
        for(const target of (hdr&&t===3.5?[100,140,203]:[100])){
          const status=await js('movieFrame('+t+','+target+')');
          const measured=execFileSync(path.join(root,'probe.exe'),[String(child.pid),String(aspect)],{timeout:8000,encoding:'utf8',windowsHide:true});
          samples.push({...status,target,t,patches:JSON.parse(measured)});
        }
      }
    }
    console.log(JSON.stringify({white,peak,sustained,cases,samples}));
  }else if(manage){
    const {manageTest}=await import('./hdrManageTest.mjs');
    await manageTest(js,root);
  }else{
  const file=path.resolve(root,process.env.HDR_FILE||'clip.h264');
  const packets=JSON.parse(execFileSync('ffprobe',['-v','error','-f','h264','-show_packets','-show_entries','packet=pos,size,flags','-of','json',file])).packets.map(p=>[+p.size,+p.pos,p.flags.includes('K')]);
  if(packets.length<121)throw Error('Use 1080p60 H264 Annex B without B frames, at least 121 samples');
  if(process.env.SRE_SKIP_LOOK==='1')await js('window.skipFirstLook=true');
  if(process.env.SRE_NOLIGHT==='1')await js('window.disableLight=true');
  if(process.env.SRE_DELAY)await js('window.testDelay='+Number(process.env.SRE_DELAY));
  const profile=await js('prepare(...'+JSON.stringify([fs.readFileSync(file).toString('base64'),packets,!!white])+')');
  console.log(profile);
  if(!profile.display?.active||!profile.extended)throw Error('No extended HDR, set SIM_WHITE for isolated verification');
  const fixture=process.env.SRE_DRIVER_FIXTURE;
  if(fixture){
    if(!white||!['blocked','pass'].includes(fixture)||process.env.HDR_PICTURE!=='rtx'||process.env.SRE_MODES!=='rtx')
      throw Error('Driver fixture requires simulated RTX playback');
    await js('fixtureDriver('+JSON.stringify(fixture)+')');
  }
  if(joint)await js('selectPicture('+JSON.stringify(process.env.HDR_PICTURE)+')');
  gpu=spawn('nvidia-smi',['--id=0','--query-gpu=utilization.gpu,utilization.decoder,memory.used','--format=csv,noheader,nounits','--loop-ms=200'],{windowsHide:true,stdio:['ignore','pipe','inherit']});
  createInterface({input:gpu.stdout}).on('line',s=>{const v=s.split(',').map(Number);if(v.length===3&&v.every(Number.isFinite))samples.push([Date.now(),...v])});
  const feedRate=Number(process.env.SRE_INPUT_FPS||60);
  if(![30,60].includes(feedRate))throw Error('Input FPS');
  await js('window.inputFPS='+feedRate);
  const modes=settings?['off','off','off']:(process.env.SRE_MODES||'off,bt2446a,spline,smart').split(',');
  for(const option of modes){
    if(settings)await js('cycleSettings('+(report.length===1)+')');
    const slow=process.env.HDR_STALL==='1'&&option==='rtx';
    const {rows,latest,cs,errors,feedDelays,tasks,gaps:tracking}=await js('run('+JSON.stringify(option)+','+count+','+slow+')');
    if(slow&&latest.path!=='SDR smart')throw Error('RTX overload did not recover '+JSON.stringify(latest));
    if(!rows.length)throw Error('Empty: '+JSON.stringify({latest,cs,errors}));
    const read=samples.filter(r=>r[0]>=rows[0][1]&&r[0]<=rows.at(-1)[1]);
    const avg=i=>read.length?+(read.reduce((s,r)=>s+r[i],0)/read.length).toFixed(2):null;
    const gaps=rows.slice(1).map((r,i)=>r[1]-rows[i][1]).sort((a,b)=>a-b);
    const paths={};for(const r of rows)paths[r[2]]=(paths[r[2]]||0)+1;
    const result={option,slow,tracking,feedDelays,tasks,stalls:rows.slice(1).flatMap((r,i)=>r[1]-rows[i][1]>50?[[i,r[1]-rows[i][1]]]:[]),elapsed:rows.at(-1)[1]-rows[0][1],profile,cs,paths,latest,errors,frames:rows.length,count,fps:+(rows.length*feedRate/count).toFixed(2),
      p95:gaps[Math.floor(gaps.length*.95)],max:gaps.at(-1),samples:read.length,gpu:avg(1),decoder:avg(2),vram:avg(3)};
    if(fixture){
      result.syntheticDriver=await js('window.driverActions');
      const attempted=result.syntheticDriver.joint;
      if(!attempted||latest.path!=='RTX HDR'||(fixture==='blocked'?
        attempted!==1||latest.linear?.[0]!==1280||!result.syntheticDriver.single:
        !(latest.linear?.[0]>1280)||latest.spatial!==0))throw Error(JSON.stringify(result));
    }
    if(settings){
      result.panel=['closed','cycling','closedAgain'][report.length];
      result.pages=await js('checkSettings('+(report.length===1)+')');
    }
    console.log(JSON.stringify(result));
    report.push(result);fs.writeFileSync(root+'/'+tag+'.json',JSON.stringify(report,null,2));
    if(process.env.SRE_SHOTS!=='0'&&latest.active&&latest.path===(option==='rtx'?'RTX HDR':'SDR '+option)){
      if(option==='smart'){
        const zero=await js('freeze(true)');
        if(typeof zero==='string')fs.writeFileSync(root+'/'+tag+'-base.fp16',Buffer.from(zero,'base64'));
      }
      const pixels=await js('freeze()');
      if(typeof pixels==='string')fs.writeFileSync(root+'/'+tag+'-'+option+'.fp16',Buffer.from(pixels,'base64'));
    }
  }
  }
}finally{clearTimeout(watchdog);gpu?.kill();socket?.close();child.kill()}
