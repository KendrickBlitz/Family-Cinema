// From repo root: node web/tests/treeBench.mjs [duration seconds] [h265,av1] [chain,mesh,tree]
import {createInterface} from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import net from 'node:net';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {build} from 'esbuild';
import {summarize} from './treeBenchReport.mjs';
const faults=['quit','stall','loss','queue','syncLoss','shaped'];
const live=['rateDrop','rateSolo','rateStable','rateBranch','rateFixed'];
const experiments=['unsynced','jitter','burst','steady',...live];
const seconds=Number(process.argv[2]||30),codecs=(process.argv[3]||'h265,av1').split(','),modes=(process.argv[4]||'chain,mesh,tree').split(',');
if(!Number.isInteger(seconds)||seconds<1||seconds>300||codecs.some(c=>!['h265','av1'].includes(c))||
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
 const file=path.join(bench,type==='av1'?'clip.ivf':'clip.hevc');
 if(!fs.existsSync(file)){
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=1920x1080:rate=60',
   '-frames:v','360','-pix_fmt','yuv420p','-c:v',type==='av1'?'av1_nvenc':'hevc_nvenc',
   '-preset','p3','-tune','ull','-rc','cbr','-b:v','8M','-maxrate','8M','-bufsize','1M','-g','60','-bf','0',
   '-forced-idr','1',...(type==='h265'?['-aud','1']:[]),'-f',type==='av1'?'ivf':'hevc',file]);
 }
 const clip=fs.readFileSync(file);
 const packets=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','packet=pos,size,flags','-of','json',file])).packets;
 const frames=packets.map(p=>[Number(p.pos)+(type==='av1'?12:0),+p.size,p.flags.includes('K')]);
 if(!frames[0][2]||frames.length!==360)throw Error('Expected a 6 second 60fps fixture starting with a keyframe');
 return 'fixture('+JSON.stringify(type)+',"'+clip.toString('base64')+'",'+JSON.stringify(frames)+')';
}
// Drive the actual Windows MFT with synthetic NV12. Feed each encoded frame
// through the same encrypted publication code and return rate decisions via stdin.
async function playLive(js,codec,mode){
 const child=spawn('desktop/target/debug/examples/bitrate-probe.exe',[codec,String(seconds*60),'stream'],{stdio:['pipe','pipe','inherit']});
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
try{
 const clients={};
 for(const id of (modes.every(m=>m==='chain')?'ABC':'ABCDEFG'))clients[id]=await client(id);
 console.log('WebView2 ready',Object.keys(clients).length);
 for(const codec of codecs){
  await clients.A(fixture(codec));
  for(const mode of modes){
   const dynamic=mode==='auto'||experiments.includes(mode)||faults.includes(mode);
   const ids=Array.from(mode==='rateSolo'?'AB':mode==='chain'?'ABC':'ABCDEFG');
   const all=f=>Promise.all(ids.map(id=>f(clients[id],id)));
   const role=id=>dynamic?('BCD'.includes(id)?'auto':'viewer'):mode==='mesh'?'off':id==='B'||(id==='C'&&mode==='tree')?'branch':'viewer';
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
   await sleep(dynamic?2700:1100);
   await all(js=>js('mark()'));
   console.log('start',codec,mode);
   let fault;
   const playback=live.includes(mode)?playLive(clients.A,codec,mode):clients.A('play('+seconds*60+')');
   if(faults.includes(mode)||mode==='rateBranch'){
    await sleep(4360);
    const before=await clients.A('parents()');
    if(Object.keys(before).length!==4)throw Error('Expected four leaves: '+JSON.stringify(before));
    const branch=Object.values(before).sort()[0];
    const affected=Object.keys(before).filter(id=>before[id]===branch);
    let t;
    if(mode==='quit'){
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
   await all(js=>js('shutdown()'));
   const raw={mode,codec,seconds,data,fault};
   const name=[codec,mode,seconds,Date.now()].join('-');
   fs.writeFileSync(path.join(bench,name+'.json'),JSON.stringify(raw));
   if(live.includes(mode)){
    const changes=data.A.changes;
    const drop=mode==='rateDrop'||mode==='rateSolo';
    if(drop && (!changes.length || changes[0][0]<3000 || changes[0][0]>4000 ||
        !data.A.live.some(v=>v[4]>15000) || changes.at(-1)[1]!==8e6 ||
        data.A.live.slice(300,480).reduce((n,v)=>n+v[2],0)*8/3>3.4e6))
      throw Error('Missing congestion, rate cut or recovery: '+JSON.stringify(changes));
    if(!drop && changes.length)throw Error('Unnecessary rate change');
   }
   const summary=summarize(raw);
   console.log(name,JSON.stringify(summary));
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
      if(affected.some(id=>end[id]===branch||!(recovery[id].ms>=0))||
       Object.values(recovery).some(v=>v.tail<115)||ids.slice(1).some(id=>!affected.includes(id)&&id!==branch&&recovery[id].longest>180))throw Error('recovery failed');
    } else if(Object.keys(end).length!==(mode==='rateSolo'?0:4)||ids.slice(1).some(id=>!data[id].draw.length))throw Error('tree not active');
    if(mode==='quit' && (mode!==modes.at(-1)||codec!==codecs.at(-1)))clients[fault.branch]=await client(fault.branch+'-'+Date.now());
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
