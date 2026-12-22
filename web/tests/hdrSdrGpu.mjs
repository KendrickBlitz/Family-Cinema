// node web/tests/hdrSdrGpu.mjs, with EDGE_EXE if Edge is installed elsewhere.
// Uses a private profile and checks linear floating-point samples, not a
// screenshot. No HDR desktop switch is required.
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
const result=await build({entryPoints:[fileURLToPath(new URL('./hdrSdrGpu.js',import.meta.url))],
  format:'iife',bundle:true,write:false});
const done=Promise.withResolvers();
const server=http.createServer((req,res)=>{
  if(req.url==='/result'&&req.method==='POST'){
    let data='';
    req.on('data',chunk=>data+=chunk);
    req.on('end',()=>{res.end('ok');done.resolve(JSON.parse(data))});
  }else if(req.url==='/bundle.js'){
    res.writeHead(200,{'Content-Type':'application/javascript'}).end(result.outputFiles[0].contents);
  }else res.end('<body><script src="/bundle.js"></script></body>');
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'syncstage-sdr-gpu-'));
const edge=spawn(process.env.EDGE_EXE||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',[
  '--headless','--no-first-run','--no-default-browser-check','--disable-background-networking',
  '--user-data-dir='+dir,'http://127.0.0.1:'+server.address().port
],{windowsHide:true,stdio:'ignore'});
edge.on('error',done.reject);
edge.on('exit',c=>done.reject(Error('Browser closed: '+c)));
const timer=setTimeout(()=>done.reject(Error('Browser timeout')),25000);
try{
  const stats=await done.promise;
  console.log(stats);
  assert.ok(!stats.error,stats.error);
  const {direct,room,stable}=stats.ramp;
  assert.ok(stable && room.black===0);
  assert.ok(room.steps>direct.steps && room.rmse<direct.rmse);
  assert.ok(Math.abs(stats.off-203)<.4);
  assert.ok(stats.bt2446a>450&&stats.bt2446a<=508);
  assert.ok(stats.spline>450&&stats.spline<=508);
  assert.ok(stats.smart>300&&stats.smart<=508);
  assert.ok(Math.abs(stats.subtitle-stats.off)<.5);
  assert.ok(Math.abs(stats.black)<.01);
  assert.ok(Math.abs(stats.gray-43.82)<.5);
  assert.ok(Math.abs(stats.flash-203)<.5);
  assert.ok(stats.probes===576);
  assert.equal(stats.calibrated.black,0);
  assert.equal(stats.desktop.black,0);
  assert.ok(Math.abs(stats.desktop.gray-103.61)<.3);
  assert.ok(Math.abs(stats.calibrated.gray-21.586)<.15);
  assert.ok(Math.abs(stats.calibrated.shadow-.913)<.025);
  for(const k of ['shadow','gray']){
    const ratio=stats.calibrated[k]/stats.desktop[k];
    assert.ok(Math.abs(ratio-100/480)<.002);
  }
  assert.ok(Math.abs(stats.calibrated.subtitle-100)<.2);
  assert.ok(Math.abs(stats.desktop.subtitle-480)<.5);
  assert.ok(Math.abs(stats.calibrated.spot-507.6)<.5);
  assert.ok(Math.abs(stats.calibrated.full-115)<.2);
  assert.equal(stats.calibrated.full,stats.calibrated.edge);
  for(const [white,gray,field] of stats.styles){
    assert.ok(Math.abs(gray-white*.21586)<.25);
    assert.ok(Math.abs(field-white)<.25);
  }
  for(const [range,y,cb,cr] of [['warmFull',98/255,-20/255,36/255],['warmLimited',84/219,-18/224,32/224]]){
    const [r,g,b]=[y+1.5748*cr,y-.187324*cb-.468124*cr,y+1.8556*cb]
      .map(x=>100*((x+.055)/1.055)**2.4);
    const expected=[.627404*r+.329283*g+.043313*b,.069097*r+.91954*g+.011362*b,.016391*r+.088013*g+.895595*b];
    for(const [i,value] of stats[range].entries())
      assert.ok(Math.abs(value-expected[i])<.6,range+' channel '+i+' '+value+' vs '+expected[i]);
  }
  assert.ok(stats.rtx===1);
  for(const triplet of [stats.full,stats.limited]){
    assert.ok(Math.abs(triplet[0])<.01);
    assert.ok(Math.abs(triplet[1]-43.82)<.5);
    assert.ok(Math.abs(triplet[2]-203)<.5);
  }
}finally{
  clearTimeout(timer);
  server.close();
  if(edge.exitCode===null){
    edge.kill();
    await once(edge,'exit').catch(()=>{});
  }
  assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));
  assert.ok(/^syncstage-sdr-gpu-[A-Za-z0-9]+$/.test(path.basename(dir)));
  try{fs.rmSync(dir,{recursive:true,maxRetries:3,retryDelay:100})}catch{console.warn('Test profile locked:',dir)}
}
