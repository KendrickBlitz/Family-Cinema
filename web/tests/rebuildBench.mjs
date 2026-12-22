// Isolated local WebView2 replay of the encrypted-path viewer's decrypted AV1 tail.
// Run from the repo root. No room credentials, network signaling or capture.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {inflateSync} from 'node:zlib';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {spawn,execFileSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {build} from 'esbuild';

const lab=['srPerf','srQuality','hdr'].includes(process.argv[2]);
const root=path.resolve(lab?'data/sr36':'data/tree-bench');
const mode=process.argv[2]||'quality';
const rates=(process.argv[3]||'3,4,5').split(',').map(Number);
if(!lab&&!['quality','tune','perf','neg'].includes(mode)||!rates.every(r=>Number.isInteger(r)&&r>0))
  throw Error('Expected quality, perf, neg or tune and integer rates');
const args=['-f','rawvideo','-s','1920x1080','-pix_fmt','yuv420p','-i'];
// A second, no-enhancement-gain model on exactly the same rendered frames.
if(mode==='neg'){
  const results=JSON.parse(fs.readFileSync(path.join(root,'receiver-quality.json')));
  for(const rate of rates){
    const pair=results.filter(s=>s.rate===rate);
    if(pair.length!==2)throw Error('Run quality first');
    for(const [i,line] of pair.entries()){
      const log='receiver-neg-'+rate+'-'+i+'.json';
      execFileSync('ffmpeg',['-loglevel','error',...args,'receiver-'+rate+'-'+i+'.yuv',...args,
        'receiver-'+rate+'-ref.yuv','-filter_complex',
        'libvmaf=n_threads=4:model=version=vmaf_v0.6.1neg:log_fmt=json:log_path='+log,'-f','null','-'],{cwd:root,windowsHide:true});
      const out=JSON.parse(fs.readFileSync(path.join(root,log)));
      if(out.frames.length!==line.count)throw Error('Frame count mismatch');
      line.neg=out.pooled_metrics.vmaf.mean;
      console.log(rate,i,line.neg);
    }
  }
  fs.writeFileSync(path.join(root,'receiver-neg.json'),JSON.stringify(results,null,2));
  process.exit(0);
}
const app=path.resolve(process.env.SYNCSTAGE_BENCH_APP||path.join(root,lab?'app':'adaptive-app'));
const dir=fs.mkdtempSync(path.join(root,'receiver-'));
const bundle=(await build({entryPoints:[mode==='hdr'?'web/tests/hdrClient.js':'web/tests/rebuildBenchClient.js'],bundle:true,write:false,format:'iife',minify:true})).outputFiles[0].text;
const server=net.createServer().listen(0,'127.0.0.1');
await once(server,'listening');
const port=server.address().port;
await new Promise(done=>server.close(done));
const child=spawn(path.join(app,'SyncStage3D.exe'),[],{cwd:app,windowsHide:mode!=='hdr',stdio:'ignore',env:{
  ...process.env,LOCALAPPDATA:dir,APPDATA:dir,WEBVIEW2_USER_DATA_FOLDER:path.join(dir,'user'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --mute-audio --remote-debugging-port='+port}});
let socket,gpu;
const samples=[];
const report=[];
const save=()=>fs.writeFileSync(path.join(root,'receiver-'+mode+(lab?process.env.SR_SUFFIX||'':'')+'.json'),JSON.stringify(report,null,2));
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
  for(let n=0;n<80;n++){if(await js('!!document.querySelector("[data-room-lab]")'))break;await sleep(100)}
  await js(bundle);
  if(mode==='hdr'){
    const result=await js('runHDR()');
    if(!result.error){
      await sleep(500);
      result.capture=execFileSync(path.join(root,'hdrProbe.exe'),[String(child.pid)],{windowsHide:true,timeout:8000,encoding:'utf8'}).trim();
    }
    console.log(JSON.stringify(result));report.push(result);save();
  }
  if(mode==='perf'||mode==='srPerf'){
    gpu=spawn('nvidia-smi',['--id=0','--query-gpu=utilization.gpu,utilization.decoder,memory.used','--format=csv,noheader,nounits','--loop-ms=250'],{windowsHide:true,stdio:['ignore','pipe','inherit']});
    createInterface({input:gpu.stdout}).on('line',s=>{
      const v=s.split(',').map(Number);if(v.length===3&&v.every(Number.isFinite))samples.push([Date.now(),...v]);
    });
  }
  if(lab && mode!=='hdr'){
    const {compare}=await import('./srCompare.mjs');
    await compare({js,root,mode,rates,report,save,samples});
  }
  for(const rate of lab?[]:rates){
    const name=path.join(root,'video-adaptive-'+rate+'-dense');
    const {data,codec}=JSON.parse(fs.readFileSync(name+'.json'));
    const {width,height}=data.A.capture.at(-1);
    const packets=JSON.parse(execFileSync('ffprobe',['-v','error','-f','obu','-show_packets','-show_entries','packet=pos,size,flags','-of','json',name+'.bin'])).packets.map(p=>[+p.size,+p.pos,p.flags.includes('K')]);
    if(codec!=='av1'||!packets[0][2]||packets.length!==data.G.sample.received)throw Error('fixture mismatch');
    const input=fs.readFileSync(name+'.bin').toString('base64');
    const sample=await js('clip(...'+JSON.stringify([width,height,input,packets])+')');
    console.log('input',rate,height,packets.length,sample);
    if(mode==='perf'){
      const n=480;
      for(const smart of [false,true,true,false]){
        const {display,received}=await js('playBench('+smart+','+n+')');
        const rows=display.filter(r=>r[0]>=120);
        const gaps=rows.slice(1).map((r,i)=>r[1]-rows[i][1]).sort((a,b)=>a-b);
        const measurements=samples.filter(r=>r[0]>=rows[0][1]&&r[0]<=rows.at(-1)[1]);
        const avg=i=>+(measurements.reduce((v,r)=>v+r[i],0)/measurements.length).toFixed(2);
        if(received!==n+120 || !measurements.length || smart&&!rows.some(r=>r[2]))throw Error('incomplete replay');
        const line={rate,smart,draws:rows.length,fps:rows.length*60/n,p95:gaps[Math.floor(gaps.length*.95)],max:gaps.at(-1),
          rebuilt:rows.filter(r=>r[2]).length,gpu:avg(1),decode:avg(2),memoryMB:avg(3),samples:measurements.length};
        report.push(line);save();console.log(JSON.stringify(line));
      }
      continue;
    }
    const smart=await js('initQuality()');
    const filters=[null,smart];
    if(mode==='tune')for(const sharpness of [0,25,100,145])filters.push({...smart,sharpness,noise:0});
    const files=filters.map((_,i)=>path.join(root,'receiver-'+rate+'-'+i+'.yuv'));
    const ref=path.join(root,'receiver-'+rate+'-ref.yuv');
    const src=fs.readFileSync(path.join(root,'dense.yuv'));
    const len=1920*1080;
    const neutral=Buffer.alloc(len/2,128);
    for(const f of [...files,ref])fs.writeFileSync(f,'');
    const count=Number(process.argv[4]||48);
    for(let i=0;i<packets.length;i++){
      const take=mode==='tune'?i%Math.floor(packets.length/count)===0:i>=packets.length-count;
      const values=await js('sampleQuality('+i+','+(take?JSON.stringify(filters):'null')+')');
      if(!take)continue;
      const frames=values.map(s=>inflateSync(Buffer.from(s,'base64')));
      let index=0;
      for(let bit=0;bit<6;bit++)if(frames[0][16*1920+32*bit+16]>126)index|=1<<bit;
      if(index>=60||frames.some(y=>y.length!==len))throw Error('reference sync');
      fs.appendFileSync(ref,src.subarray(index*len*1.5,index*len*1.5+len));
      fs.appendFileSync(ref,neutral);
      frames.forEach((y,k)=>{fs.appendFileSync(files[k],y);fs.appendFileSync(files[k],neutral)});
    }
    for(const [i,file] of files.entries()){
      execFileSync('ffmpeg',['-loglevel','error',...args,file,...args,ref,'-filter_complex',
        'libvmaf=n_threads=6:feature=name=psnr|name=float_ssim:log_fmt=json:log_path=receiver-vmaf.json','-f','null','-'],{cwd:root,windowsHide:true});
      const out=JSON.parse(fs.readFileSync(path.join(root,'receiver-vmaf.json')));
      const s=out.pooled_metrics;
      const line={rate,height,filter:filters[i],count:out.frames.length,vmaf:s.vmaf.mean,psnr:s.psnr_y.mean,ssim:s.float_ssim.mean};
      console.log(JSON.stringify(line));report.push(line);save();
    }
  }
}finally{
  socket?.close();gpu?.kill();child.kill();console.log(path.basename(dir));
}
