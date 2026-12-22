// Only the D3D fixture process created by this test is eligible for capture.
// Compile gpuLoad.cpp and place it in data/hdr38fix. SRE_APP points to the unpacked desktop app.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
const compat=!!process.env.CODEC_SWITCH;
const root=path.resolve(compat?'data/codec38':'data/hdr38fix');
const app=path.resolve(process.env.SRE_APP||'data/hdr38fix/capture');
const dir=fs.mkdtempSync(path.join(root,'test-'));
const server=net.createServer().listen(0,'127.0.0.1');
await once(server,'listening');
const port=server.address().port;
await new Promise(done=>server.close(done));
const child=spawn(path.join(app,'SyncStage3D.exe'),[],{cwd:app,windowsHide:true,stdio:'ignore',env:{
  ...process.env,LOCALAPPDATA:dir,APPDATA:dir,WEBVIEW2_USER_DATA_FOLDER:path.join(dir,'user'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --mute-audio --remote-debugging-port='+port}});
let socket,fixture;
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
  const js=expression=>new Promise((resolve,reject)=>{
    const id=++seq;
    const timer=setTimeout(()=>reject(Error('CDP timeout')),45000);
    function read(e){
      const msg=JSON.parse(e.data);
      if(msg.id!==id)return;
      clearTimeout(timer);socket.removeEventListener('message',read);
      if(msg.error||msg.result.exceptionDetails)reject(Error(msg.result?.exceptionDetails?.exception?.description||JSON.stringify(msg.error)));
      else resolve(msg.result.result.value);
    }
    socket.addEventListener('message',read);
    socket.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,returnByValue:true,awaitPromise:true}}));
  });
  await sleep(750);
  fixture=spawn(path.join(root,'gpuLoad.exe'),[],{cwd:root,stdio:'ignore',windowsHide:false,
    env:{...process.env,SYNCSTAGE_BENCH_STILL:compat?path.join(dir,'still'):'',SYNCSTAGE_BENCH_LIGHT:'1',SYNCSTAGE_BENCH_CLIP:'',SYNCSTAGE_BENCH_UNCAPPED:'1'}});
  await sleep(900);
  if(compat){
    const {build}=await import('esbuild');
    const {outputFiles}=await build({entryPoints:['web/tests/codecFallback.js'],bundle:true,format:'iife',write:false});
    await js(outputFiles[0].text+'\nvoid 0');
    const detection=await js('verifyCompat()');
    console.log(JSON.stringify(detection));
    if(detection.before!==0||detection.after!==15)process.exitCode=1;
    const lock=path.join(dir,'still');
    await js("window.freezeFixture=async()=>{window.still=true;await new Promise(r=>setTimeout(r,650))};true");
    const freeze=setInterval(()=>js('!!window.still').then(v=>{if(v)fs.writeFileSync(lock,'')}).catch(()=>{}),80);
    try{
      for(const codec of ['h265','av1']){
        const row=await js('compat('+fixture.pid+',"'+codec+'",'+(codec==='av1')+')');
        console.log(JSON.stringify(row));
        if(!row.initial||!row.avc||row.requested!==1||!row.keys.includes(3))process.exitCode=1;
      }
    }finally{clearInterval(freeze)}
  }else{
  async function exercise(pid){
    const api=window.syncstageDesktop;
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const {items}=await api.captureCatalog();
    const src=items.find(s=>s.kind==='window'&&s.className==='CinemaBenchD3D'&&s.id.endsWith(':p'+pid));
    if(!src)throw Error('Missing local fixture');
    const opts={sourceId:src.id,audioMode:'none'};
    const rows=[];
    for(const codec of ['raw','h264','av1']){
      await api.prepareCapture(opts);
      const pts=[],stamps=[],markers=new Map();
      const ctx=new OffscreenCanvas(16,1).getContext('2d',{willReadFrequently:true});
      const sample=frame=>{
        try{
          ctx.drawImage(frame,0,12,1920,32,0,0,16,1);
          const row=ctx.getImageData(0,0,16,1).data;
          let code=0;
          for(let i=0;i<16;i++)if(row[i*4]>105)code|=1<<i;
          markers.set(frame.timestamp,code);
        }finally{frame.close()}
      };
      let w=0,h=0,stats;
      function record(t){pts.push(t);stamps.push(Date.now())}
      if(codec==='raw'){
        const video=await navigator.mediaDevices.getDisplayMedia({video:{width:1920,height:1080,frameRate:60},audio:false});
        const track=video.getVideoTracks()[0];
        const reader=new MediaStreamTrackProcessor({track}).readable.getReader();
        try{
          const end=performance.now()+3700;
          while(performance.now()<end){
            const frame=(await Promise.race([reader.read(),sleep(2200).then(()=>({}))])).value;
            if(!frame)break;
            w=frame.displayWidth;h=frame.displayHeight;record(frame.timestamp);sample(frame);
          }
        }finally{track.stop();await reader.cancel().catch(()=>{})}
      }else{
        const sessionId=crypto.randomUUID();
        let failure;
        const decoder=new VideoDecoder({output:sample,error:e=>failure=e});
        decoder.configure({codec:codec==='h264'?'avc1.64002a':'av01.0.09M.08',codedWidth:1920,codedHeight:1080,
          hardwareAcceleration:'prefer-hardware',optimizeForLatency:true});
        try{
          await api.startEncodedCapture({sessionId,sourceId:src.id,width:1920,height:1080,fps:60,codec,bitrate:8000000},
            f=>{w=f.width;h=f.height;record(f.timestampUs);
              if(!failure)decoder.decode(new EncodedVideoChunk({type:f.keyframe?'key':'delta',timestamp:f.timestampUs,data:f.bytes}));
            },s=>stats=[s.captureFps,s.fps],()=>{});
          await sleep(3700);
        }finally{await api.stopEncodedCapture(sessionId)}
        if(failure)throw failure;
        await decoder.flush();decoder.close();
      }
      const start=stamps.findIndex(t=>t>=stamps[0]+500);
      if(start<0||pts.length<start+3)throw Error(codec+' missing frames');
      const times=pts.slice(start),dt=times.at(-1)-times[0];
      rows.push({codec,w,h,stats,first:stamps[start],last:stamps.at(-1),delivered:times.length,
        different:new Set(times.map(t=>markers.get(t)).filter(v=>v!==undefined)).size,
        fps:+(1e6*(times.length-1)/dt).toFixed(2),gapMs:+(Math.max(...times.slice(1).map((t,i)=>t-times[i]))/1000).toFixed(1)});
    }
    return rows;
  }
  const rows=await js('('+exercise.toString()+')('+fixture.pid+')');
  await sleep(500);
  const source=fs.readFileSync(path.join(root,'presents.csv'),'utf8').trim().split('\n').slice(1).map(line=>Number(line.split(',')[0]));
  for(const r of rows){
    const times=source.filter(t=>t>=r.first&&t<=r.last);
    r.sourceFps=+(1000*(times.length-1)/(times.at(-1)-times[0])).toFixed(2);
    console.log(JSON.stringify(r));
    if(r.codec!=='raw'&&(!r.stats||!r.stats.every(n=>Number.isFinite(n)&&n>0)))throw Error('Missing capture/encode telemetry');
    if(r.fps<55||r.different/r.delivered<.90||r.w!==1920||r.h!==1080)process.exitCode=1;
  }
  }
}finally{fixture?.kill();socket?.close();child.kill()}
