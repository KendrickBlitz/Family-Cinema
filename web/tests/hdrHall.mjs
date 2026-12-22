import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {encodeHDR} from './hdrTransport.mjs';
import assert from 'node:assert/strict';
const root=path.resolve('data/hdr37');
const base=path.resolve(process.env.SRE_APP||'data/hdr37/previewG/SyncStage3D');
import {execFileSync} from 'node:child_process';
const standalone=!!process.env.D3D_ONLY;
const download=!!process.env.D3D_DOWNLOAD;
const app=path.join(root,download?'hall-download':standalone?'hall-d3d':'hall-test'),dist=app+'/resources/web-dist';
fs.mkdirSync(dist,{recursive:true});
fs.copyFileSync(base+'/SyncStage3D.exe',app+'/SyncStage3D.exe');
if(standalone&&!download)fs.cpSync(base+'/resources/bin/codec',app+'/resources/bin/codec',{recursive:true});
fs.writeFileSync(dist+'/index.html','<!doctype html><meta charset="utf-8"><style>*{margin:0}#root,#root>div{width:100vw;height:100vh;overflow:hidden}</style><body><div id="root"></div><script src="hall.js"></script>');
await build({entryPoints:['web/tests/hdrHall.jsx'],bundle:true,format:'iife',jsx:'automatic',minify:true,outfile:dist+'/hall.js',
  define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'screen-report',setup(b){
    b.onLoad({filter:/Theater3DStage\.tsx$|theaterMaterials\.ts$|screenLight\.ts$/},({path:file})=>{
      let contents=fs.readFileSync(file,'utf8').replace(/new URL\('\.\.\/assets\/([^']+)',\s*import.meta.url\).href/g,(_,asset)=>{
        fs.copyFileSync('web/src/assets/'+asset,dist+'/'+asset);
        return JSON.stringify('./'+asset);
      });
      if(file.endsWith('screenLight.ts')){
        contents=contents.replace('surface.screenField.value = back.texture;', 'surface.screenField.value = back.texture;window.probeField=[renderer,back,filter.gentle.value];');
      }
      if(file.endsWith('tsx')){
        if(!contents.includes('renderer.render(scene,camera);'))throw Error('Update render instrumentation');
        contents=contents.replaceAll('renderer.render(scene,camera);','renderer.render(scene,camera);window.hallFrame(hdr,renderer,videoTexture);');
        const marker='reportSceneQuality(scale,experiment ? scenePass.smaaState : sceneBudget.state);';
        if(!contents.includes(marker))throw Error('Update scene pass instrumentation');
        contents=contents.replace(marker,'window.hallFrame(hdr,renderer,videoTexture);'+marker);
      }
      return {contents,loader:'tsx'};
    })
  }}]});
for(const [encoder,format] of [['av1_nvenc','obu'],['hevc_nvenc','hevc']]){
  for(const transfer of ['smpte2084','arib-std-b67']){
    fs.writeFileSync(root+'/'+encoder+'-'+transfer+'.bin',encodeHDR(encoder,format,transfer));
  }
}
fs.writeFileSync(root+'/hevc_nvenc-smpte2084-gradient.bin',encodeHDR('hevc_nvenc','hevc','smpte2084',true));
fs.writeFileSync(root+'/av1_nvenc-smpte2084-gradient.bin',encodeHDR('av1_nvenc','obu','smpte2084',true));
execFileSync('ffmpeg',['-v','error','-y','-r','30','-f','obu','-i',root+'/av1_nvenc-smpte2084.bin','-c','copy',dist+'/sample.mp4'],{windowsHide:true});
const clients=[];
async function openViewer(){
  const dir=fs.mkdtempSync(path.join(root,'hall-'));
  const server=net.createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  await new Promise(done=>server.close(done));
  const child=spawn(path.join(app,'SyncStage3D.exe'),[],{cwd:app,windowsHide:!process.env.HDR_CAPTURE,stdio:'ignore',env:{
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
    clients.push(()=>{socket.close();child.kill()});
    return {js,child};
  }catch(e){socket?.close();child.kill();throw e}
}
try{
  const {js,child}=await openViewer();
  const records=[];
  async function sample(label,mode='auto',capture=false){
    const row=await js('inspect('+JSON.stringify(mode)+')');
    if(capture && process.env.HDR_CAPTURE)row.capture=execFileSync('data/hdr37/hdrProbe.exe',[String(child.pid)],{windowsHide:true,timeout:8000,encoding:'utf8'}).trim();
    console.log(label,JSON.stringify(row));
    records.push({label,...row});
  }
  await sleep(1200);
  if(standalone)await js("Object.defineProperty(window,'VideoDecoder',{value:undefined,configurable:true});true");
  if(download){
    assert.equal(fs.existsSync(app+'/resources/bin/codec'),false);
    const before=await js('window.syncstageDesktop.decoderStatus()');
    console.log('before download',before);
    assert.equal(before.installed,false);
    const optedOut=await js(`(async()=>{
      const api=window.syncstageDesktop;
      localStorage.setItem('syncstage_auto_decoder','off');
      const session=api.openD3dDecoder(1280,720,'av1');
      try{await session.ready;return false}catch{return !(await api.decoderStatus()).installed}
      finally{session.close();localStorage.removeItem('syncstage_auto_decoder')}
    })()`);
    assert.equal(optedOut,true);
    console.log('automatic download opt-out',optedOut);
    const receipt=await js(`(async()=>{
      const api=window.syncstageDesktop;
      const session=api.openD3dDecoder(1280,720,'av1');
      try{await session.ready}finally{session.close()}
      return Promise.all([api.decoderStatus(),api.installDecoder()]);
    })()`);
    console.log('after download',receipt);
    assert.ok(receipt.every(r=>r.installed&&r.version===before.version));
  }
  if(process.env.HDR_PROBE){
    const info=await js('probe38(true)');
    console.log('equipment',JSON.stringify(info));
    assert.equal(info.phase,'ready');
    if(standalone)for(const c of Object.values(info.report.checks)){
      assert.equal(c.web,'none');assert.equal(c.independent,true);
    }
    assert.equal((await js('probe38(false)')).report.at,info.report.at);
    assert.equal(await js('window.syncstageDesktop.videoIdle()'),true);
    if(process.env.HDR_COLD)await js('window.failFirst=true');
  }
  for(const [codec,name] of [['av1','av1_nvenc'],['h265','hevc_nvenc']]){
    const data=fs.readFileSync(root+'/'+name+'-smpte2084-gradient.bin').toString('base64');
    const native=await js('nativeTest(...'+JSON.stringify([data,codec])+')');
    console.log('native',codec,native);
    if(process.env.HDR_COLD&&codec==='av1'){
      assert.equal(native[1][0],false);
      assert.equal(native.at(-1)[0],true);
    }
    await sleep(1200);
    await sample('native-'+codec);
    console.log(records.at(-1).errors.filter(e=>e.includes('HDR')));
  }
  if(process.env.D3D_SDR){
    for(const [codec,encoder,format] of [['av1','av1_nvenc','obu'],['h265','hevc_nvenc','hevc']]){
      const bytes=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=1920x1080:r=60:d=3',
        '-pix_fmt','nv12','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709',
        '-c:v',encoder,'-preset','p4','-tune','ll','-b:v','5M','-g','60','-bf','0','-f',format,'pipe:1'],
        {windowsHide:true,maxBuffer:16000000});
      const packets=JSON.parse(execFileSync('ffprobe',['-v','error','-f',format,'-show_packets','-show_entries','packet=pos,size,flags','-of','json','pipe:0'],{input:bytes,windowsHide:true})).packets.map(p=>[+p.pos,+p.size,p.flags.includes('K')]);
      assert.equal(packets.length,180);
      // Compare both transports to an independent RGB decode of the same
      // final picture. A difference from the old path alone says nothing
      // about which matrix is correct.
      const reference=execFileSync('ffmpeg',['-v','error','-f',format,'-i','pipe:0','-vf',
        'select=eq(n\\,179),scale=in_color_matrix=bt709:in_range=tv:out_range=full',
        '-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{input:bytes,windowsHide:true,maxBuffer:8000000});
      assert.equal(reference.length,1920*1080*3);
      await js('window.reference=Uint8Array.from(atob('+JSON.stringify(reference.toString('base64'))+'),x=>x.charCodeAt(0));true');
      for(const transport of ['mapped','gpu']){
        const row=await js('hdrMovie(...'+JSON.stringify([codec,bytes.toString('base64'),packets,transport])+')');
        console.log('sdr',JSON.stringify(row));
        if(row.decoded!==120||row.shared!==(transport==='gpu'?120:0)||row.screen<116||(transport==='gpu'&&row.referenceMae>3))process.exitCode=1;
      }
    }
  }
  if(process.env.HDR_MOVIE){
    const motion=[];
    for(const [codec,encoder,format] of [['av1','av1_nvenc','obu'],['h265','hevc_nvenc','hevc']]){
      const raw=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=1920x1080:r=60:d=3',
        '-pix_fmt','p010le','-colorspace','bt2020nc','-color_primaries','bt2020','-color_trc','smpte2084',
        '-c:v',encoder,'-preset','p4','-tune','ll','-b:v','5M','-g','60','-bf','0','-f',format,'pipe:1'],
        {windowsHide:true,maxBuffer:16000000});
      const bsf=(codec==='av1'?'av1_metadata=color_primaries=9':'hevc_metadata=colour_primaries=9')+':matrix_coefficients=9:transfer_characteristics=16';
      const bytes=execFileSync('ffmpeg',['-v','error','-f',format,'-i','pipe:0','-c:v','copy','-bsf:v',bsf,'-f',format,'pipe:1'],{input:raw,windowsHide:true,maxBuffer:16000000});
      const packets=JSON.parse(execFileSync('ffprobe',['-v','error','-f',format,'-show_packets','-show_entries','packet=pos,size,flags','-of','json','pipe:0'],{input:bytes,windowsHide:true})).packets.map(p=>[+p.pos,+p.size,p.flags.includes('K')]);
      assert.equal(packets.length,180);
      const row=await js('hdrMovie(...'+JSON.stringify([codec,bytes.toString('base64'),packets])+')');
      console.log('motion',JSON.stringify(row));
      motion.push(row);
    }
    if(standalone)for(const r of motion)assert.equal(r.decoded,120);
    fs.writeFileSync(root+(standalone?'/motion-d3d.json':'/motion.json'),JSON.stringify(motion,null,2));
  }
  if(!standalone){
  const fallback=await js('failNative()');
  console.log('fallback',JSON.stringify(fallback));
  assert.ok(fallback.recovered && fallback.closed);
  }
  if(!process.env.SKIP_LIGHT){
    const light=await js('lightTest()');
    console.log('light',JSON.stringify(light));
    fs.writeFileSync(root+'/light.json',JSON.stringify(light,null,2));
    assert.equal(light.black.field,0);
    assert.ok(light.flash.field>light.mid.field && light.mid.field>light.dark.field);
    assert.ok(light.split.left>light.split.right);
    assert.ok(light.gentle.gentle && light.disabled);
  }
  for(const row of records){
    assert.equal(new Set(row.samples).size,10);
    assert.ok(row.status.includes('原生硬解'));
    assert.ok(row.samples.every((v,i)=>!i||v>row.samples[i-1]));
  }
  fs.writeFileSync(root+'/native.json',JSON.stringify(records,null,2));
  records.length=0;
  if(!process.env.NATIVE_ONLY){
    await js("window.warnings.length=0");
    for(const [name,accel,gradient] of [
      ['av1_nvenc-smpte2084','software'],['av1_nvenc-smpte2084','software',true],
      ['av1_nvenc-smpte2084','hardware',true],['av1_nvenc-arib-std-b67','hardware'],
      ['hevc_nvenc-arib-std-b67','hardware'],['hevc_nvenc-smpte2084','hardware']]){
      const source=root+'/'+name+(gradient?'-gradient':'')+'.bin';
      const codec=name.startsWith('av1')?'av01.0.09M.10':'hvc1.2.4.L123.B0';
      await js('feed(...'+JSON.stringify([fs.readFileSync(source).toString('base64'),codec,'prefer-'+accel])+')');
      if(!records.length)await sleep(4000);
      await sample(path.basename(source)+'-'+accel,'auto',!records.length);
      if(records.length===1)await sample('forced','sdr',true);
      const last=records.at(-1);
      assert.equal(last.samples.length,10);
      assert.ok(last.status.includes(name.includes('arib')?'HLG':'PQ'));
    }
    await sample('legacy','system');
    await sample('resume');
    for(const [codec,name] of [['av1','av1_nvenc'],['h265','hevc_nvenc']]){
      const data=fs.readFileSync(root+'/'+name+'-smpte2084.bin').toString('base64');
      try{
        await js('streamTest(...'+JSON.stringify([data,codec])+')');
        await sample('receiver-'+codec);
      }catch(e){console.log('receiver error',codec,e.message)}
    }
    await js('videoTest()');
    await sample('MP4');
    const other=await openViewer();
    await sleep(1100);
    const payload=fs.readFileSync(root+'/av1_nvenc-smpte2084.bin').toString('base64');
    const feed='streamTest(...'+JSON.stringify([payload,'av1'])+')';
    await Promise.all([js(feed),other.js(feed)]);
    await sleep(2200);
    const [first,second]=await Promise.all([js('inspect("auto")'),other.js('inspect("sdr")')]);
    assert.deepEqual(first.samples,second.samples);
    assert.ok(first.samples.length && first.status.includes('FP16') && second.status.includes('SDR'));
    assert.equal(first.status.includes('HDR'),first.display.active&&first.extended);
    await other.js('inspect("system")');
    assert.equal(await js('window.report'),first.status);
    console.log('two viewers',first.status,second.status,await other.js('window.report'));
    records.push({label:'two-viewers',first,second});
    await js('window.hdr.gpu.device.destroy();true');
    await sleep(400);
    await sample('deviceLost');
    assert.equal(records.at(-1).mask[3],255);
    assert.equal(records.at(-1).samples.length,0);
    if(process.env.HDR_PROBE){
      await js("window.dispatchEvent(new Event('syncstage-display'));true");
      await sleep(900);
      const restored=await js('window.report');
      console.log('restored renderer',restored);
      assert.ok(restored.includes('FP16'));
    }
    assert.equal(new Set(records[2].samples).size,10);
    assert.equal(records[0].mask[3],0);
    for(const name of ['MP4','receiver-av1','receiver-h265'])assert.ok(records.find(r=>r.label===name)?.samples.length);
    fs.writeFileSync(root+'/result-'+(process.env.HDR_CAPTURE||'local')+'.json',JSON.stringify(records,null,2));
  }
}finally{for(const stop of clients)stop()}
