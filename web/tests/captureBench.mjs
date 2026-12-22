// Local Windows integration probe. Only the CS2 process or our own fixture windows
// are eligible. Do not persist titles, images, audio or captured video.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
const root=path.resolve('data/capture40');
const app=path.join(root,'preview/SyncStage3D');
const dir=fs.mkdtempSync(path.join(root,'test-'));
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
  await sleep(mode==='picker'?4000:1000);
  async function exercise(mode){
    const api=window.syncstageDesktop;
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const before=performance.now();
    const {items,skipped}=await api.captureCatalog();
    const listMs=Math.round(performance.now()-before);
    if(mode==='switch'){
      const snapshots=[];
      for(let i=0;i<30;i++){
        const cat=await api.captureCatalog();
        snapshots.push(cat.items.filter(s=>s.process==='cs2.exe'&&s.className==='SDL_app').map(s=>s.id));
        await sleep(280);
      }
      return {snapshots};
    }
    const targets=items.filter(s=>s.kind==='window' && (mode==='cs2'?s.process?.toLowerCase()==='cs2.exe':s.process==='CaptureFixture.exe'));
    if(mode==='picker'){
      const at=performance.now();const pick=await api.pickCaptureSource();
      if(!pick)return {focus:document.hasFocus(),visibility:document.visibilityState,cancelled:true,elapsed:performance.now()-at,results:[]};
      if(!['SyncTool','SyncHung','WinUIDesktopWin32WindowClass'].includes(pick.name))throw Error('Please choose a test window');
      targets.splice(0,targets.length,pick);
    }
    const results=[];
    for(const s of targets){
      const out={className:s.className,extra:s.extra,titleFallback:s.name==='CaptureFixture',id:s.id};
      results.push(out);
      if(mode==='cs2'&&s.className!=='SDL_app'){results.pop();continue;}
      const start=performance.now();
      if(s.kind!=='picked')out.preview=!!(await api.capturePreview(s.id))?.thumbnailDataUrl;
      out.previewMs=Math.round(performance.now()-start);
      if(s.className==='SyncHung')continue;
      const opts={sourceId:s.id,audioMode:'none'};
      if(s.kind==='window'){
        out.staleRejected=await api.prepareCapture({...opts,sourceId:s.id.replace(/:p[0-9]+$/,':p4294967295')}).then(()=>false,()=>true);
        if(!out.staleRejected)throw Error('stale window accepted');
      }
      try{
        await api.prepareCapture(opts);
        const video=await navigator.mediaDevices.getDisplayMedia({video:{width:1920,height:1080,frameRate:60},audio:false});
        const track=video.getVideoTracks()[0];
        const reader=new MediaStreamTrackProcessor({track}).readable.getReader();
        try{
          const canvas=new OffscreenCanvas(64,36);
          const ctx=canvas.getContext('2d',{willReadFrequently:true});
          const seen=new Set();
          let begin=0,count=0,peak=0,last=-1,maxGap=0;
          while(count<100){
            const frame=(await Promise.race([reader.read(),sleep(3500).then(()=>({}))])).value;
            if(!frame)break;
            if(!count){begin=performance.now();out.size=[frame.displayWidth,frame.displayHeight]}
            if(last>=0)maxGap=Math.max(maxGap,(frame.timestamp-last)/1000);
            last=frame.timestamp;
            if(count%5===0){
              ctx.drawImage(frame,0,0,64,36);
              const px=ctx.getImageData(0,0,64,36).data;
              let sum=0;
              for(let i=0;i<px.length;i+=4){peak=Math.max(peak,px[i],px[i+1],px[i+2]);sum=(31*sum+px[i]+px[i+1]+px[i+2])|0}
              seen.add(sum);
            }
            count++;frame.close();
          }
          Object.assign(out,{count,peak,distinct:seen.size,maxGap:Math.round(maxGap),fps:count>1?Math.round(10000*(count-1)/(performance.now()-begin))/10:0});
        }finally{track.stop();await reader.cancel().catch(()=>{})}
        if(mode==='cs2'){
          const sessionId=crypto.randomUUID();
          await api.prepareCapture(opts);
          let frames=0,bytes=0;
          try{
            await api.startEncodedCapture({sessionId,sourceId:s.id,width:1920,height:1080,fps:60,codec:'h264',bitrate:8000000},
              f=>{frames++;bytes+=f.bytes.length},()=>{},msg=>out.ended=msg);
            const initial=frames;await sleep(2500);
            out.encodedFps=(frames-initial)/2.5;out.bytes=bytes;
          }finally{await api.stopEncodedCapture(sessionId)}
        }
      }catch(e){out.error=String(e)}
    }
    if(mode==='picker')await api.discardCaptureSource(targets[0].id);
    if(mode==='fixture'){
      const classes=targets.map(s=>s.className).sort().join(',');
      if(classes!=='SyncHung,SyncNoTitle,SyncTool,WinUIDesktopWin32WindowClass' ||
        !results.find(r=>r.className==='SyncTool')?.extra || !results.find(r=>r.className==='SyncNoTitle')?.titleFallback)
        throw Error('Unexpected window filtering');
    }
    return {listMs,skipped,results};
  }
  const result=await js('('+exercise.toString()+')('+JSON.stringify(mode)+')');
  console.log(JSON.stringify(result));
  if(mode!=='switch'&&!result.cancelled&&(!result.results.length||result.results.some(r=>r.error || r.className!=='SyncHung'&&(!r.count || !r.peak || r.distinct<2))))process.exitCode=1;
}finally{socket?.close();child.kill()}
