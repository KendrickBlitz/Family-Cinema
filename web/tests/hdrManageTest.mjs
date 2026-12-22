// Opt-in only through hdrManaged.py. Real desktop, private WebView profile.
// Samples are written to the ignored data directory, never to the package.
import {execFileSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const fixture=name=>{
  const file=path.resolve('data/hdr310',name+'.h264');
  const packets=JSON.parse(execFileSync('ffprobe',['-v','error','-f','h264','-show_packets',
    '-show_entries','packet=pos,size,flags','-of','json',file])).packets.map(p=>[+p.size,+p.pos,p.flags.includes('K')]);
  return JSON.stringify([fs.readFileSync(file).toString('base64'),packets,false]);
};
async function poll(fn,accept,ms=12000){
  const start=Date.now();
  let r;
  while(Date.now()-start<ms){
    r=await fn();
    if(accept(r))return r;
    await wait(150);
  }
  throw Error('Display timeout: '+JSON.stringify(r));
}
export async function manageTest(js,root){
  const scenario=process.env.HDR_SCENARIO;
  assert.ok(['quality','crash','manual','external','restore','joint','review'].includes(scenario));
  const results={scenario};
  function save(key,val){
    results[key]=val;
    fs.writeFileSync(path.join(root,scenario+'.json'),JSON.stringify(results,null,2));
    console.log(key,JSON.stringify(val));
  }
  const snap=()=>js('testDisplay()');
  const button=async text=>{
    const el='[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==='+JSON.stringify(text)+')';
    await poll(()=>js('!!'+el),Boolean,2500);
    await js(el+'.click()');
    await wait(100);
  };
  await js('prepare(...'+fixture(scenario==='joint'?'joint720':'clip')+')');
  const initial=await snap();
  save('initial',initial);
  assert.equal(initial.display.active,scenario==='external');
  assert.equal(initial.native.owned,false);
  await js('managementPanel()');
  await button('智能管理');
  assert.equal((await snap()).native.enabled,initial.native.enabled);
  await button('允许并开启');
  await wait(350);
  const idle=await snap();
  assert.equal(idle.state.state,'waiting');
  assert.equal(idle.native.owned,false);
  save('consent',idle.state);
  const started=Date.now();
  if(scenario==='joint'){
    const events=await js('entryWithPq()');
    save('entry',events);
    for(const phase of ['blackout','mount','waking','done'])assert.equal(events.filter(e=>e.phase===phase).length,1);
    assert.ok(events.some(e=>e.phase==='display'&&e.step==='switching'));
  }else if(scenario==='quality'||scenario==='restore'||scenario==='review'){
    // An actual BT.2020 PQ 10-bit frame, without requesting SDR enhancement.
    await js('feedPq()');
  }else{
    await js('window.started=run("smart",30);void 0');
  }
  const active=await poll(snap,a=>a.native.enabled&&a.display.active&&a.extended&&
    a.state.state===(scenario==='external'?'active':'owned')&&a.report.includes('nit'));
  save('activated',{...active,elapsedMs:Date.now()-started});
  assert.equal(active.native.owned,scenario!=='external');
  await wait(650);
  assert.equal((await snap()).native.enabled,true);
  if(scenario==='crash')return; // caller terminates just the isolated host PID
  if(scenario==='joint'){
    assert.ok(active.report.includes('PQ'));
    await js('dismiss()');
    const inventory=await js('window.syncstageDesktop.videoEngines()');
    save('components',Object.fromEntries(['rtx','gaming'].map(k=>[k,inventory[k]?.verified??false])));
    for(const [mode,ai] of [['original',false],['quality',false],['rtx',true],['gaming',true],['quality',true],['original',false]]){
      if((mode==='rtx'||mode==='gaming')&&!results.components[mode])continue;
      await js('selectPicture('+JSON.stringify(mode)+','+ai+')');
      const {rows,latest,errors,warmupFrames}=await js('run("smart",300,false,'+ai+')');
      const info=await snap();
      const gaps=rows.slice(1).map((r,i)=>r[1]-rows[i][1]).sort((a,b)=>a-b);
      const paths={};
      for(const [,,path] of rows)paths[path]=(paths[path]||0)+1;
      save(mode==='original'&&results.original?'return':mode==='quality'&&ai?'auto':mode,
        {frames:rows.length,warmupFrames,fps:rows.length/5,p95:gaps[Math.floor(gaps.length*.95)],max:gaps.at(-1),latest,paths,errors:errors.filter(e=>!e.includes('THREE.WebGLProgram'))});
      assert.ok(info.native.owned&&info.extended&&latest.active&&rows.length&&rows.every(r=>r[2]!=='SDR'));
      if(mode==='rtx'&&latest.path.includes('RTX')){
        const pressure=await js('probePressure()');
        save('delayedSamples',pressure);
        assert.ok(pressure.samples>=3&&pressure.latest.active&&pressure.latest.spatial===1);
      }
    }
    assert.deepEqual(results.original.latest.linear,[1280,720]);
    assert.deepEqual(results.return.latest.linear,[1280,720]);
    assert.equal(results.quality.latest.spatial,1,'Spatial reconstruction inactive');
    if(results.components.rtx){
      assert.ok(Object.keys(results.rtx.paths).some(path=>path.includes('RTX')),'No RTX frames on RTX-capable test machine');
      assert.ok(results.rtx.latest.linear[0]>1280);
    }
  }
  if(scenario==='review'){
    await js('dismiss()');
    await poll(()=>js('!!document.querySelector(".hdr-look-mount[aria-hidden=false] .hdr-look--overlay")'),Boolean);
    const time=Date.now();
    await button('发灰，退回 SDR');
    const fallback=await poll(snap,a=>!a.native.enabled&&!a.display.active&&!a.native.owned&&a.report.includes('SDR'));
    save('fallback',{...fallback,elapsedMs:Date.now()-time});
    await js('feedPq()');
    await wait(2200);
    assert.equal((await snap()).native.enabled,false);
    assert.equal((await js('reviewState()')).choice,'gray');
  }
  if(scenario==='manual'){
    execFileSync('python',['web/tests/hdrManaged.py','--manual-off'],{windowsHide:true});
    const changed=await poll(snap,a=>a.state.state==='manual'&&!a.display.active&&!a.native.enabled);
    save('manual',changed);
    await js('feedPq()');
    await wait(2400);
    assert.equal((await snap()).native.enabled,false);
  }
  if(scenario==='external'){
    await js('dismiss()');
    await poll(()=>js('!!document.querySelector(".hdr-look-mount[aria-hidden=false] .hdr-look--overlay")'),Boolean);
    await button('发灰，退回 SDR');
    const retained=await poll(snap,a=>a.native.enabled&&a.display.active&&!a.native.owned&&!a.report.includes('高光增强'));
    assert.equal((await js('reviewState()')).choice,'gray');
    save('externalRetained',retained);
  }
  if(scenario==='quality'){
    assert.ok(active.report.includes('PQ'));
    await js('dismiss()');
    for(const clip of ['clip','indoor']){
      if(clip!=='clip')await js('replaceClip(...'+fixture(clip)+')');
      for(const cal of [false,true]){
        const label=clip+(cal?'-cal':'-plain');
        await js('setCalibration('+cal+')');
        const run=await js('run("smart",'+(clip==='clip'?300:90)+')');
        const info=await snap();
        assert.ok(run.latest.active&&info.native.owned);
        assert.equal(info.state.filmWhite!==null,cal);
        const gaps=run.rows.slice(1).map((r,i)=>r[1]-run.rows[i][1]).sort((a,b)=>a-b);
        save(label,{frames:run.rows.length,p95:gaps[Math.floor(gaps.length*.95)],max:gaps.at(-1),latest:run.latest,info});
        for(const frame of clip==='clip'?[120]:[40,120]){
          const data=await js('freeze(false,'+frame+')');
          assert.equal(typeof data,'string');
          const pixels=Buffer.from(data,'base64');
          assert.equal(pixels.length,1920*1080*8);
          fs.writeFileSync(path.join(root,label+'-'+frame+'.fp16'),pixels);
        }
      }
    }
  }
  if(scenario==='quality'){
    await js('managementPanel()');
    await button('检查画面');
    const calibration=[];
    for(const name of ['偏暗','太亮','自然']){
      await button(name);
      await wait(420);
      calibration.push((await snap()).state.filmWhite);
    }
    save('trim',calibration);
    assert.ok(calibration[0]>calibration[2]&&calibration[1]<calibration[2]);
    await js('dismiss()');
    await js('run("off",60)');
    const ordinary=await poll(snap,a=>!a.native.enabled&&!a.native.owned&&a.state.state==='waiting');
    save('ordinary',ordinary.state);
  }
  const exiting=Date.now();
  await js('leaveHall()');
  const last=await poll(snap,a=>a.native.enabled===initial.native.enabled&&a.display.active===initial.display.active&&!a.native.owned);
  save('left',{...last,elapsedMs:Date.now()-exiting});
}
