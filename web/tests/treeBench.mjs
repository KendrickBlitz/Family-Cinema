// From repo root: node web/tests/treeBench.mjs [duration seconds] [h264,h265,av1] [chain,mesh,tree]
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {createInterface} from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync,execFileSync} from 'node:child_process';
import net from 'node:net';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {build} from 'esbuild';
import {summarize} from './treeBenchReport.mjs';
const faults=['rateCapQuit','rateQuit','quit','stall','loss','queue','syncLoss','shaped'];
const limited=['rateCap3','rateCap5','rateCap8','rateCap12'];
const live=[...limited,'rateCapWave','rateCapQuit','rateMesh','rateForward','rateShared','rateQuit','rateDrop','rateSolo','rateStable','rateBranch','rateFixed'];
const capture=['captureLow','captureMesh','captureTree'];
const experiments=[...capture,'roles','unsynced','jitter','burst','steady',...live];
const seconds=Number(process.argv[2]||30),codecs=(process.argv[3]||'h265,av1').split(','),modes=(process.argv[4]||'chain,mesh,tree').split(',');
if(!Number.isInteger(seconds)||seconds<1||seconds>300||codecs.some(c=>!['h264','h265','av1'].includes(c))||
 modes.some(m=>!['mesh','tree','chain','auto',...faults,...experiments].includes(m)))throw Error('Invalid benchmark parameters');
const root=path.resolve(process.env.SYNCSTAGE_BENCH_APP||(modes.some(m=>live.includes(m))?'data/rate-lab/SyncStage3D':'data/sync-lab/SyncStage3D'));
const bench=path.resolve('data/tree-bench');
fs.mkdirSync(bench,{recursive:true});
const dir=fs.mkdtempSync(path.join(bench,'profiles-'));
const bundle=(await build({entryPoints:['web/tests/treeBenchClient.js'],write:false,bundle:true,format:'iife',minify:true})).outputFiles[0].text;
const cleanup=[],processes={};
async function client(label){
 const free=net.createServer().listen(0,'127.0.0.1');await once(free,'listening');const port=free.address().port;await new Promise(r=>free.close(r));
 const temp=path.join(dir,label);fs.mkdirSync(temp);
 const child=spawn(path.join(root,'SyncStage3D.exe'),[],{cwd:root,stdio:'ignore',windowsHide:true,env:{...process.env,LOCALAPPDATA:temp,APPDATA:temp,WEBVIEW2_USER_DATA_FOLDER:path.join(temp,'profile'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --mute-audio --remote-debugging-port='+port}});
 processes[label]=child;
 cleanup.push(()=>{if(child.exitCode===null)child.kill()});
 let page;
 for(let i=0;i<120&&!page;i++){await sleep(100);try{page=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.type==='page'&&p.url!=='about:blank')}catch{}}
 if(!page)throw Error(label+' launch failed');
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
 await js(bundle);
 return js;
}
function fixture(type){
 if(modes.every(mode=>live.includes(mode)||capture.includes(mode)))return 'fixture('+JSON.stringify(type)+',"",[])';
 const file=path.join(bench,type==='av1'?'clip.ivf':type==='h264'?'clip.h264':'clip.hevc');
 if(!fs.existsSync(file)){
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=1920x1080:rate=60',
   '-frames:v','360','-pix_fmt','yuv420p','-c:v',type==='av1'?'av1_nvenc':type==='h264'?'h264_nvenc':'hevc_nvenc',
   '-preset','p3','-tune','ull','-rc','cbr','-b:v','8M','-maxrate','8M','-bufsize','1M','-g','60','-bf','0',
   '-forced-idr','1',...(type!=='av1'?['-aud','1']:[]),'-f',type==='av1'?'ivf':type==='h264'?'h264':'hevc',file]);
 }
 const clip=fs.readFileSync(file);
 const packets=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','packet=pos,size,flags','-of','json',file])).packets;
 const frames=packets.map(p=>[Number(p.pos)+(type==='av1'?12:0),+p.size,p.flags.includes('K')]);
 if(!frames[0][2]||frames.length!==360)throw Error('Expected a 6 second 60fps fixture starting with a keyframe');
 return 'fixture('+JSON.stringify(type)+',"'+clip.toString('base64')+'",'+JSON.stringify(frames)+')';
}
// Drive the actual Windows MFT with synthetic NV12. Feed each encoded frame
// through the same encrypted publication code and return rate decisions via stdin.
async function playLive(js,codec,mode,initial){
 const tuning=mode.startsWith('rateCap')?[String(initial??await js('compressedStart()')),codec==='av1'?'65':'35']:[];
 const child=spawn('desktop/target/debug/examples/bitrate-probe.exe',[codec,String(seconds*60),'stream',...tuning],{stdio:['pipe','pipe','inherit']});
 const done=once(child,'exit');
 cleanup.push(()=>{if(child.exitCode===null)child.kill()});
 const lines=createInterface({input:child.stdout});
 let received=0;
 for await (const row of lines){
  const [id,bps,size,us,key,payload]=row.split(' ');
  const cmd=await js('rateFeed('+JSON.stringify([+id,+bps,+size,+us,+key,payload,mode])+')');
  if(cmd && child.exitCode===null)child.stdin.write((cmd===-1?0:cmd)+'\n');
  received++;
 }
 if((await done)[0]!==0||received!==seconds*60)throw Error('Incomplete MFT stream');
}
// The roles sweep uses a real loopback-only SFU for the low-upload phase.
// Authentication is ephemeral. No configured coordinator, router or external STUN.
let credentials;
const needsServer=mode=>mode==='roles'||mode==='rateShared';
if(modes.includes('rateShared')&&seconds<20)throw Error('rateShared needs 20s');
if(modes.includes('roles')&&seconds<21)throw Error('roles needs at least 21 seconds');
try{
 if(modes.some(needsServer)){
   const {AccessToken}=createRequire(path.resolve('server/package.json'))('livekit-server-sdk');
   const secret=randomBytes(32).toString('hex');
   const proc=spawn(path.resolve('bin/livekit-server.exe'),['--config-body',[
     'port: 28470','bind_addresses: ["127.0.0.1"]','rtc:', '  node_ip: 127.0.0.1',
     '  use_external_ip: false','  enable_loopback_candidate: true','  tcp_port: 28471',
     '  udp_port: 28472','keys:', '  testkey: '+secret,'logging:','  level: warn'
   ].join('\n')],{stdio:'ignore',windowsHide:true});
   cleanup.push(()=>{if(proc.exitCode===null)proc.kill()});
   await sleep(1200);
   if(proc.exitCode!==null)throw Error('isolated LiveKit failed');
   credentials=async (identity,room)=>{
     const token=new AccessToken('testkey',secret,{identity,ttl:300});
     token.addGrant({room,roomJoin:true});
     return token.toJwt();
   };
 }
 const gpu=[];
 if(process.env.SYNCSTAGE_BENCH_GPU==='1'){
   const sampler=spawn('nvidia-smi',['--id=0','--query-gpu=utilization.encoder,utilization.decoder,utilization.gpu',
     '--format=csv,noheader,nounits','--loop-ms=500'],{windowsHide:true,stdio:['ignore','pipe','inherit']});
   cleanup.push(()=>{if(sampler.exitCode===null)sampler.kill()});
   createInterface({input:sampler.stdout}).on('line',line=>{
     const row=line.split(',').map(Number);
     if(row.length===3&&row.every(Number.isFinite))gpu.push([Date.now(),...row]);
   });
 }
 if(modes.some(mode=>capture.includes(mode)) && seconds<8)
   throw Error('capture fixture requires 8+ seconds');
 const clients={};
 for(const id of (modes.every(m=>m==='chain')?'ABC':'ABCDEFG'))clients[id]=await client(id);
 console.log('WebView2 ready',Object.keys(clients).length);
 const profile=process.env.SYNCSTAGE_BENCH_SMART;
 if(profile)for(const [id,js] of Object.entries(clients))
   console.log('probe',id,JSON.stringify(await js('testProbe(...'+JSON.stringify([id,profile])+')')));
 let game,sourceId;
 if(modes.some(mode=>capture.includes(mode))){
   game=spawn(path.resolve(process.env.SYNCSTAGE_BENCH_CLIP?'data/tree-bench/videoSource.exe':process.env.SYNCSTAGE_BENCH_UNCAPPED?'data/tree-bench/gpuStress.exe':process.env.SYNCSTAGE_BENCH_LOAD==='1'?'data/tree-bench/gpuLoad.exe':'data/game-share-bench/game.exe'),[],{cwd:dir,windowsHide:true,stdio:'ignore'});
   cleanup.push(()=>{if(game.exitCode===null)game.kill()});
   await sleep(1800);
   if(!game.pid||game.exitCode!==null)throw Error('D3D11 fixture missing');
   const handle=execFileSync('powershell.exe',['-NoProfile','-Command',
     '$p=Get-Process -Id '+game.pid+'; if($p.MainWindowTitle -eq "CinemaBench D3D11 controlled source"){$p.MainWindowHandle.ToInt64()}'],
     {windowsHide:true,encoding:'utf8'}).trim();
   if(!/^[1-9][0-9]*$/.test(handle))throw Error('could not verify fixture HWND');
   sourceId='window:'+handle+':0';
 }
 for(const sourceCodec of codecs){
  await clients.A(fixture(sourceCodec));
  for(const mode of modes){
   let codec=sourceCodec;
   const dynamic=mode==='auto'||experiments.includes(mode)||faults.includes(mode);
   const ids=Array.from(mode==='rateSolo'?'AB':mode==='chain'?'ABC':'ABCDEFG');
   const all=f=>Promise.all(ids.map(id=>f(clients[id],id)));
   const role=id=>mode==='rateMesh'||mode==='captureMesh'?'viewer':dynamic?('BCD'.includes(id)?'auto':'viewer'):mode==='mesh'?'off':id==='B'||(id==='C'&&mode==='tree')?'branch':'viewer';
   const generation=String(Date.now());
   await all((js,id)=>js('boot(...'+JSON.stringify([id,ids,role(id),generation,mode])+')'));
   let events=[],ok=false;
   for(let i=0;i<150;i++){
    const replies=await all((js,id)=>js('deliver('+JSON.stringify(events.filter(e=>e[1]===id))+')'));
    events=replies.flatMap(r=>r[1]);
    if(replies.every(([paths])=>paths.length===ids.length-1&&paths.every(v=>v==='direct'))){ok=true;break}
    if(replies.some(([paths])=>paths.includes('relay'))||i===149){console.log(i,replies.map(([p])=>p.map(a=>a[0]).join('')));break;}
    await sleep(40);
   }
   if(!ok){console.log(await all(js=>js('window.failures')));throw Error('not all links are direct');}
   if(codec==='h264' && dynamic && !await clients.A('avcReady()'))throw Error('audience AVC capability not confirmed');
   if(needsServer(mode)){
     await all(async(js,id)=>js('connectLocalRelay('+JSON.stringify(await credentials(id,generation))+')'));
   }
   await sleep(dynamic?2700:1100);
   await all(js=>js('mark()'));
   let initial;
   if(profile && mode.startsWith('rateCap'))({codec,initial}=await clients.A('compressedStart()'));
   if(profile && mode==='captureLow')codec=await clients.A('chooseCapture('+JSON.stringify(sourceId)+')');
   console.log('start',codec,mode);
   let fault,passive;
   if(sourceId && game.exitCode!==null)throw Error('fixture exited');
   const playback=capture.includes(mode)?clients.A('captureFixture('+JSON.stringify(sourceId)+','+(seconds*1000)+')'):live.includes(mode)?playLive(clients.A,codec,mode,initial):clients.A('play('+seconds*60+')');
   if(mode==='rateForward'){
     if(seconds<8)throw Error('rateForward needs 8s');
     await sleep(4100);
     const parents=await clients.A('parents()');
     const branch=Object.values(parents).sort()[0];
     const children=Object.keys(parents).filter(id=>parents[id]===branch);
     if(children.length!==2)throw Error('no branch');
     passive={branch,children,t:await clients[branch]('stopWatching()')};
   }
   if(faults.includes(mode)||mode==='rateBranch'){
    await sleep(4360);
    const before=await clients.A('parents()');
    if(Object.keys(before).length!==(mode==='rateCapQuit'?5:4))throw Error('Unexpected branch count: '+JSON.stringify(before));
    const branch=Object.values(before).sort()[0];
    const affected=Object.keys(before).filter(id=>before[id]===branch);
    let t;
    if(mode==='quit'||mode==='rateQuit'||mode==='rateCapQuit'){
      t=await clients.A('performance.timeOrigin+performance.now()');
      processes[branch].kill();
      await sleep(120);
      ids.splice(ids.indexOf(branch),1);
      await all(js=>js('depart("'+branch+'")'));
    }else t=await clients[branch]('breakVideo("'+(mode==='syncLoss'?'loss':mode==='rateBranch'?'shaped':mode)+'")');
    fault={t,branch,affected,before};
   }
   await playback;
   await sleep(750);
   const data=Object.fromEntries(await all(async(js,id)=>[id,await js('report()')]));
   if(profile)console.log('smart',mode,JSON.stringify({plan:data.A.plan,feedback:data.A.feedback,hidden:data.G.hidden,uploads:data.G.uploads.length}));
   if(profile?.startsWith('video-')){
     const rows=data.A.boundaries;
     const end=data.A.tx.length;
     // A late join or startup burst must not corrupt reference alignment.
     // Decode a contiguous tail starting at a real key and separately count
     // delivery across the entire run, including the discarded prefix.
     const start=data.A.keyIds?.filter(i=>i<=end-100 && i>=rows.at(-1).id).at(-1)??rows.at(-1).id;
     const chunks=[];
     for(let i=start;i<end;i+=24)chunks.push(...await clients.G('readQuality('+i+','+Math.min(i+24,end)+')'));
     data.G.sample={start,end,received:chunks.filter(Boolean).length};
     if(chunks.length===end-start && chunks.every(Boolean)){
       fs.writeFileSync(path.join(bench,profile+'.bin'),Buffer.concat(chunks.map(x=>Buffer.from(x,'base64'))));
     }
   }
   if(limited.includes(mode)){
     const frames=[];
     for(let i=0;i<seconds*60;i+=30)frames.push(...await clients.G('readQuality('+i+','+(i+30)+')'));
     if(frames.length===seconds*60 && frames.every(Boolean)){
       const result=spawnSync('ffmpeg',['-hide_banner','-nostdin','-f',({h264:'h264',av1:'obu',h265:'hevc'})[codec],'-i','pipe:0',
        '-f','lavfi','-i','testsrc2=size=1920x1080:rate=60:duration=1,loop=loop='+(seconds-1)+':size=60:start=0',
        '-filter_complex','[0:v]format=yuv420p,settb=1/60,setpts=N[out];[1:v]settb=1/60,setpts=N[ref];[out][ref]libvmaf=n_threads=6:shortest=1',
        '-f','null','-'],{input:Buffer.concat(frames.map(f=>Buffer.from(f,'base64'))),maxBuffer:64*1024*1024,stdio:['pipe','pipe','pipe']});
       const log=result.stderr.toString();
       if(result.status!==0 || Number([...log.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1])!==frames.length)throw Error('VMAF length mismatch '+log.slice(-400));
       data.G.vmaf=Number(log.match(/VMAF score: ([0-9.]+)/)?.[1]);
       console.log('quality',data.G.vmaf);
     }
   }
   if(needsServer(mode))await all(js=>js('endLocalRelay()'));
   await all(js=>js('shutdown()'));
   const t0=data.A.tx.find(Number.isFinite);
   const samples=gpu.filter(([t])=>t>=t0+1250 && t<=data.A.tx.at(-1));
   if(capture.includes(mode)){
     const times=fs.readFileSync(path.join(dir,'presents.csv'),'utf8').split(/\r?\n/).slice(1).map(l=>l.split(',').map(Number));
     const fps=(start,end)=>{
       const values=times.filter(([stamp,ms])=>stamp>=start&&stamp<end&&ms>0);
       return Math.round(10000*values.length/values.reduce((sum,[,ms])=>sum+ms,0))/10;
     };
     data.A.fixtureFps=[fps(t0-2500,t0-300),fps(t0+1500,data.A.tx.at(-1)-1000)];
     const tail=(start,end)=>{
       const v=times.filter(([t,ms])=>t>=start && t<end && ms>0).map(v=>v[1]).sort((a,b)=>a-b);
       return [v.length,v[Math.floor(v.length*.95)],v[Math.floor(v.length*.99)]];
     };
     data.A.frameTimes=[tail(t0-2500,t0-300),tail(t0+1500,data.A.tx.at(-1)-1000)];
     const {uploads,shown}=data.G;
     data.G.cuts=data.A.boundaries.slice(1).map(b=>{
       const i=shown.findIndex(n=>n>=b.id);
       const intervals=uploads.slice(1).map((t,j)=>t-uploads[j]);
       return {...b,first:shown[i],gap:uploads[i]-uploads[i-1],peak:Math.max(...intervals.slice(Math.max(0,i-6),i+8))};
     });
     console.log('cuts',JSON.stringify(data.G.cuts),'presents',JSON.stringify(data.A.frameTimes));
     console.log('window',mode,data.A.fixtureFps,JSON.stringify(data.A.capture.at(-1)));
   }
   if(samples.length)console.log('GPU',mode,samples.length,[1,2,3].map(i=>
     Math.round(samples.reduce((n,v)=>n+v[i],0)*10/samples.length)/10));
   const raw={mode,codec,seconds,data,fault,passive,gpu:samples};
   const name=[codec,mode,seconds,Date.now()].join('-');
   fs.writeFileSync(path.join(bench,name+'.json'),JSON.stringify(raw));
   if(profile?.startsWith('video-')){
     fs.writeFileSync(path.join(bench,profile+'.json'),JSON.stringify(raw));
     const n=data.A.tx.filter(Boolean).length;
     if(profile.startsWith('video-rebuild-')){
       const counts=data.G.reconstruction;
       console.log('reconstruction',counts);
       if(!counts || !(counts['边缘重建'] || counts['压缩细节修复']))throw Error('viewer never enhanced');
     }
     if(ids.some(id=>data[id].errors.length)||ids.slice(1).some(id=>data[id].draw.filter(Boolean).length<n*.97)||
        (profile.includes('-wave-') && (data.G.cuts.length<2 || data.G.cuts.at(-1).height!==1080)) ||
        data.G.sample.received!==data.G.sample.end-data.G.sample.start ||
        data.G.cuts.some(c=>!(c.flags&1)||!c.first||c.gap>150)||!n||data.G.uploads.length<n*.95)
        throw Error("adaptive delivery failed");
     continue;
   }
   if(live.includes(mode)){
    const changes=data.A.changes;
    const drop=mode==='rateDrop'||mode==='rateSolo';
    if(drop && (!changes.length || changes[0][0]<3000 || changes[0][0]>4000 ||
        !data.A.live.some(v=>v[4]>15000) || changes.at(-1)[1]!==8e6 ||
        data.A.live.slice(300,480).reduce((n,v)=>n+v[2],0)*8/3>3.4e6))
      throw Error('Missing congestion, rate cut or recovery: '+JSON.stringify(changes));
    if(!drop && !mode.startsWith('rateCap') && mode!=='rateShared' && changes.length)throw Error('Unnecessary rate change');
   }
   const summary=summarize(raw);
   console.log(name,JSON.stringify(summary));
   if(mode==='rateCapWave'){
     const low=data.A.live.slice(300,480).reduce((n,v)=>n+v[2],0)*8/3;
     const recovered=data.A.live.slice(-120).reduce((n,v)=>n+v[2],0)*4;
     console.log('wave',JSON.stringify({low,recovered,changes:data.A.changes}));
     if(!(low<4e6 && recovered>7e6) || data.A.routes.length!==1 || ids.slice(1).some(id=>data[id].errors.length ||
       data[id].draw.slice(-120).filter(Boolean).length<115))throw Error('wave failed');
     continue;
   }
   if(limited.includes(mode)){
     const parents=Object.values(data.A.routes.at(-1).parents);
     if(profile && (!data.A.feedback?.G || data.G.uploads.length<seconds*50))throw Error('Missing viewer feedback or low cinema FPS');
     if(profile==='lan'){
       if(!data.G.vmaf || ids.slice(1).some(id=>data[id].errors.length||data[id].draw.filter(Boolean).length<seconds*60*.98))throw Error('LAN delivery failed');
       continue;
     }
     if(!data.G.vmaf || summary.mbps[0]==null || summary.mbps[0]>Number(mode.slice(7)) ||
       parents.length!==5 || new Set(parents).size!==1 ||
       ids.slice(1).some(id=>data[id].errors.length||data[id].draw.filter(Boolean).length<seconds*60*.98))
       throw Error('single ingress test failed');
     continue;
   }
   if(capture.includes(mode)){
     const n=data.A.tx.filter(Boolean).length;
     const branches=mode==='captureLow'?5:mode==='captureTree'?4:0;
     if(profile?.startsWith('source-')){
       if(data.A.errors.length||n<seconds*55||ids.slice(1).some(id=>data[id].errors.length ||
         data[id].draw.some(Boolean)||data[id].submitted.filter(Boolean).length<n*.98))throw Error('transport-only run failed');
       continue;
     }
     if(['cycle','network'].includes(profile)){
       const cuts=data.G.cuts;
       if(cuts.length<(profile==='cycle'?3:2) || cuts.some(c=>!(c.flags&1)||!c.first||c.gap>150) ||
         ids.some(id=>data[id].errors.length) || data.G.uploads.length<seconds*53)throw Error('codec handover failed');
       continue;
     }
     if(data.A.errors.length||data.A.capture.at(-1)?.codec!==codec.toUpperCase()||n<seconds*55||
        data.A.capture.at(-1).width!==1920 || data.A.capture.at(-1).height!==1080 ||
        Object.values(summary.edges).filter(v=>v[0]!=='A').length!==branches ||
        ids.slice(1).some(id=>data[id].errors.length||data[id].draw.filter(Boolean).length<n*.98))
       throw Error('controlled WGC capture or playout failed '+JSON.stringify(data.A.errors));
     continue;
   }
   if(mode==='rateShared'){
     const start=data.A.ready[0];
     const sample=(id,seconds)=>data[id].exit.reduce((a,b)=>Math.abs(b.t-start-seconds*1000)<Math.abs(a.t-start-seconds*1000)?b:a);
     const rows=[[1,4],[7,10],[17,19]].map(([i,j])=>{
       const rate=(id,k)=>{
         const a=sample(id,i),b=sample(id,j);
         return (b[k]-a[k])*.008/(b.t-a.t);
       };
       const direct=rate('A','direct'),server=ids.slice(1).reduce((n,id)=>n+rate(id,'sfu'),0);
       const transport=rate('A','directTransport')+ids.slice(1).reduce((n,id)=>n+rate(id,'serverTransport'),0);
       return {i,direct,server,total:direct+server,transport};
     });
     console.log('exit',JSON.stringify({rows,changes:data.A.changes,detected:data.A.exit.some(v=>v.shared),manual:!!data.A.manualExit}));
     if(!(rows[0].total>36 && rows[1].total<12 && rows[1].direct>7 && rows[2].direct>14 &&
         rows[2].server<1 && data.A.changes.at(-1)?.[1]===8e6) ||
         ids.slice(1).some(id=>data[id].errors.length||data[id].draw.slice(-120).filter(Boolean).length<115))
       throw Error('shared exit accounting or recovery failed');
     continue;
   }
   if(mode==='roles'){
     console.log('warm',JSON.stringify(data.A.overlap));
     for(const edge of [780,1080]){
       const warm=data.A.overlap.filter(([id])=>id>=edge&&id<edge+15);
       if(!warm.length||warm.length>5)throw Error('overlap missing or unbounded at '+edge);
     }
     for(const {id,parents,server} of data.A.distribution){
       const sec=id/60;
       const expected=sec<3||sec>=18?[0,0]:sec<6||sec>=13?[4,0]:[0,6];
       // Warmup may keep the old path for up to 110 ms at the rising boundary.
       if((sec===13||sec===18)&&data.A.overlap.some(([frame])=>frame===id))continue;
       if(parents.length!==expected[0]||server.length!==expected[1])throw Error('unexpected routes at '+sec);
     }
     for(const id of ids.slice(1)){
       const {draw,hops,errors}=data[id];
       if(errors.length||!hops.includes('SFU')||draw.slice(420,540).filter(Boolean).length<110||
          draw.slice(seconds*60-120).filter(Boolean).length<115)throw Error('missing video at '+id);
     }
     continue;
   }
   if(dynamic){
    const end=data.A.routes.at(-1).parents;
    if(fault){
      const {t,affected,branch}=fault;
      const recovery={};
      for(const id of ids.slice(1)){
        const {draw,hops}=data[id];
        const first=hops.findIndex((v,i)=>data.A.tx[i]>=t&&v&&v!==branch&&draw[i]);
        const frames=draw.filter(v=>v>=t-75);
        const longest=Math.round(Math.max(...frames.slice(1).map((v,i)=>v-frames[i])));
        const last=draw.findLastIndex(v=>v&&v<t);
        const rest=draw.slice(-120).filter(Boolean).length;
        recovery[id]={from:fault.before[id]||'A',to:end[id]||'A',ms:Math.round(draw[first]-t),
          gap:Math.round(draw[first]-draw[last]),longest,tail:rest};
      }
      console.log('recovery',JSON.stringify({fault,recovery,routes:data.A.routes}));
      if(live.includes(mode)&&Object.values(recovery).some(v=>v.longest>350))
        throw Error('live handover froze for more than 350 ms');
      if(affected.some(id=>end[id]===branch||!(recovery[id].ms>=0))||
       Object.values(recovery).some(v=>v.tail<115)||ids.slice(1).some(id=>!affected.includes(id)&&id!==branch&&recovery[id].longest>180))throw Error('recovery failed');
    } else if(Object.keys(end).length!==(['rateSolo','rateMesh'].includes(mode)?0:4)||ids.slice(1).some(id=>!data[id].draw.length))throw Error('tree not active');
    if(passive){
      if(data[passive.branch].draw.some(t=>t>passive.t+400)||
         passive.children.some(id=>end[id]!==passive.branch||data[id].draw.slice(-120).filter(Boolean).length<115))
        throw Error('passive forwarding failed');
    }
    if(['rateMesh','rateStable','rateForward'].includes(mode) && ids.slice(1).some(id=>
      id!==passive?.branch && (data[id].errors.length||data[id].draw.filter(Boolean).length<seconds*60*.98)))
      throw Error('missing frames or decoder error');
    if((mode==='quit'||mode==='rateQuit'||mode==='rateCapQuit') && (mode!==modes.at(-1)||codec!==codecs.at(-1)))clients[fault.branch]=await client(fault.branch+'-'+Date.now());
    continue;
   }
   const treeParents={D:'B',E:'C',F:'B',G:'C'};
   for(const [id,[from,rx,draw,forwarded]] of Object.entries(summary.edges)){
    const wanted=mode==='tree'?(treeParents[id]||'A'):mode==='chain'&&id==='C'?'B':'A';
    if(from!==wanted||!draw||!rx||(wanted!=='A'&&forwarded!==rx))throw Error('Invalid video route or failed decoder at '+id);
   }
  }
 }
}finally{
 for(const fn of cleanup.reverse())fn();
 console.log('profile',path.basename(dir));
}
