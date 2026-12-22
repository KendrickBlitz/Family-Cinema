import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { RepeatFrameBudget, readSceneMode, sceneScale, SceneBudget } from '../src/utils/sceneQuality.ts';
import { registerHooks } from 'node:module';
import { AudienceVisibility, EnvironmentCache, settleCamera } from '../src/utils/environmentCache.ts';
import { noiseSide, roomThresholds } from '../src/utils/sceneDither.ts';
const modules=registerHooks({resolve(id,ctx,next){
  return next(id==='./environmentCache'||id==='./sceneDither'?id+'.ts':id,ctx);
}});
const {createScenePass}=await import('../src/utils/scenePass.ts');
modules.deregister();

test('scene settings default to the original path, respect memory and texture limits',()=>{
  for(const bad of ['__proto__', 'toString', 'original', null, ['ultra'], true])assert.equal(readSceneMode(bad),'balanced');
  assert.equal(readSceneMode('ultra'),'ultra');
  for(const [mode,s] of [['performance',.75],['balanced',1],['fine',1.25],['ultra',1.5]]){
    assert.equal(sceneScale(mode,1920,1080,8192),s);
  }
  assert.equal(sceneScale('ultra',1920,1080,2500),1.25);
  assert.equal(sceneScale('ultra',3840,2160,8192),1);
  assert.equal(sceneScale('ultra',0,0,8192),1);
});

test('only boost after settling, bypass instantly on movement, publishing or standby',()=>{
  const b=new SceneBudget();
  const at=(t,moving=false,protect=false)=>b.update('ultra',t,1.5,moving,protect);
  for(let t=0;t<800;t+=16)assert.equal(at(t),1);
  assert.equal(at(800),1.5);
  assert.equal(at(816,true),1);
  for(let t=832;t<1616;t+=16)assert.equal(at(t),1);
  assert.equal(at(1616),1.5);
  assert.equal(at(1632,false,true),1);
  assert.equal(b.state,'protected');
  assert.equal(at(1648),1);
  assert.equal(b.update('performance',1664,.75,false,false),.75);
  assert.equal(b.update('performance',1680,.75,false,true),1);
  assert.equal(b.update('balanced',1696,1,false,false),1);
});

test('persistent frame overruns shed supersampling, then retry after a cooldown',()=>{
  const b=new SceneBudget();
  let s=0,t=0;
  const step=ms=>{t+=ms;s=b.update('ultra',t,1.5,false,false)};
  for(let i=0;i<70;i++)step(16);
  assert.equal(s,1.5);
  for(let i=0;i<32;i++)step(28);
  assert.equal(s,1.25);
  for(let i=0;i<34;i++)step(28);
  assert.equal(s,1);
  for(let i=0;i<500;i++)step(16);
  assert.equal(s,1);
  for(let i=0;i<600;i++)step(16);
  assert.equal(s,1.5);
});

function fixture(complete=true){
  let bound=null;
  const draws=[];
  const gl={getParameter:()=>4,getInternalformatParameter:()=>[4],FRAMEBUFFER_COMPLETE:42,
    checkFramebufferStatus:()=>complete?42:0};
  const renderer={domElement:{width:1920,height:1080},getContext:()=>gl,
    getRenderTarget:()=>bound,setRenderTarget:t=>{bound=t},autoClear:true,clear(){},
    render(obj){draws.push({obj, bound, captions:dm.visible, material:screen.material})}};
  const scene=new THREE.Scene(), camera=new THREE.PerspectiveCamera();
  const original=new THREE.MeshBasicMaterial();
  const screen=new THREE.Mesh(new THREE.PlaneGeometry(),original),dm=new THREE.Group();
  scene.add(screen,dm);
  const pass=createScenePass(renderer);
  const render=(s=1.5)=>pass.render(scene,camera,screen,dm,s,120);
  return {renderer,pass,scene,screen,original,dm,draws,render};
}

test('only the depth-tested environment is rescaled, video and comments draw once on the display',()=>{
  const {renderer,pass,scene,screen,original,dm,draws,render}=fixture();
  assert.equal(render(),true);
  assert.equal(draws[0].obj,scene);
  assert.notEqual(draws[0].material,original);
  assert.equal(draws[0].captions,false);
  assert.equal(draws[0].bound.width,2880);
  assert.equal(draws[0].bound.samples,4);
  assert.equal(draws[1].obj,screen);
  assert.equal(draws[1].material,original);
  assert.equal(draws[2].obj,dm);
  assert.ok(draws.slice(1).every(d=>!d.bound));
  assert.equal(renderer.autoClear,true);
  assert.equal(screen.material,original);
  assert.equal(dm.visible,true);
  let releases=0;
  draws[0].bound.addEventListener('dispose',()=>releases++);
  render();
  assert.equal(draws[4].bound,draws[0].bound);
  dm.visible=false;
  render(.75);
  assert.equal(draws.length,11);
  assert.equal(draws[8].bound.width,1440);
  assert.equal(draws[8].bound.samples,0);
  assert.equal(releases,1);
  pass.dispose();
});

test('unsupported framebuffer restores renderer state and leaves the original scene usable',()=>{
  const {renderer,pass,screen,original,dm,draws,render}=fixture(false);
  assert.equal(render(),false);
  assert.equal(renderer.autoClear,true);
  assert.equal(renderer.getRenderTarget(),null);
  assert.equal(screen.material,original);
  assert.equal(dm.visible,true);
  assert.equal(render(),false);
  assert.equal(draws.length,0);
  pass.dispose();
});

test('HDR room cache preserves linear half floats at native, downsampled and supersampled sizes',()=>{
  const {renderer,scene,screen,dm,pass,draws}=fixture();
  const gl=renderer.getContext();
  gl.getExtension=key=>key==='EXT_color_buffer_float'?{}:null;
  const camera=new THREE.PerspectiveCamera();
  const frame=scale=>pass.render(scene,camera,screen,dm,scale,10,2);
  renderer.toneMappingExposure=1/6;
  for(const scale of [1,.75,1.5]){
    draws.length=0;
    assert.ok(frame(scale));
    const target=draws[0].bound;
    assert.equal(pass.precision,'float16');
    assert.equal(target.texture.colorSpace,THREE.LinearSRGBColorSpace);
    assert.equal(target.texture.type,THREE.HalfFloatType);
    assert.equal(target.samples,scale<1?0:4);
    assert.equal(target.width,1920*scale);
    const uniforms=draws.at(-1).obj.material.uniforms;
    assert.ok(uniforms.smoothShadows.value);
    assert.equal(uniforms.thresholdMap.value.image.data,roomThresholds());
    assert.equal(uniforms.thresholdMap.value.magFilter,THREE.NearestFilter);
    assert.deepEqual(draws.slice(1,3).map(d=>d.obj),[screen,dm]);
    assert.ok(draws.slice(1).every(d=>d.bound===null));
    assert.ok(frame(scale));
    assert.equal(draws.filter(d=>d.obj===scene).length,1);
    assert.equal(draws.filter(d=>d.obj===screen).length,2);
    assert.equal(draws.filter(d=>d.obj===dm).length,2);
  }
  let disposed=0;
  const shader=draws.at(-1).obj.material;
  shader.uniforms.thresholdMap.value.addEventListener('dispose',()=>disposed++);
  renderer.toneMappingExposure=1;
  assert.ok(frame(1.5));
  assert.equal(pass.precision,'srgb8');
  assert.equal(shader.uniforms.smoothShadows.value,false);
  assert.equal(draws.filter(d=>d.obj===scene).length,2);
  pass.dispose();
  assert.equal(disposed,1);
  assert.equal(pass.precision,'none');
});

test('unavailable float or incomplete float framebuffer keeps MSAA, the aperture and final dithering',()=>{
  for(const failure of ['extension','samples','framebuffer']){
    const {renderer,draws,pass,render}=fixture();
    const gl=renderer.getContext();
    gl.getExtension=()=>failure==='extension'?null:{};
    gl.RGBA16F=0x881a;
    gl.getInternalformatParameter=(_,fmt)=>failure==='samples'&&fmt===gl.RGBA16F?[]:[4];
    let floatAttempts=0;
    gl.checkFramebufferStatus=()=>{
      if(renderer.getRenderTarget().texture.type===THREE.HalfFloatType){
        floatAttempts++;
        return 0;
      }
      return gl.FRAMEBUFFER_COMPLETE;
    };
    renderer.toneMappingExposure=.25;
    assert.ok(render(1));
    assert.ok(render(1));
    assert.equal(floatAttempts,failure==='framebuffer'?1:0);
    assert.equal(pass.precision,'srgb8');
    assert.equal(draws[0].bound.samples,4);
    assert.ok(draws[3].obj.material.uniforms.smoothShadows.value);
    assert.equal(renderer.getRenderTarget(),null);
    pass.dispose();
  }
});

test('blue-noise ranks preserve low luminance and suppress broad patches on the 480 nit desktop',()=>{
  const tile=roomThresholds();
  assert.equal(tile,roomThresholds());
  const bins=new Uint16Array(256);
  for(const n of tile)bins[n]++;
  assert.ok(bins.every(n=>n===tile.length/256));
  // In the linear toe of sRGB, one output code spans about 0.146 nit.
  const step=480/(255*12.92);
  for(const nit of [0,.006,.05031,.12314,.14049,.97125]){
    const codes=tile.map(q=>Math.floor(nit/step+(q+.5)/256));
    const avg=codes.reduce((sum,v)=>sum+v,0)*step/tile.length;
    assert.ok(Math.abs(avg-nit)<.0003);
    if(!nit)assert.ok(codes.every(v=>v===0));
  }
  // Spatial uniformity of every 8×8 window, including the tile boundary.
  // An uncorrelated 50% mask would have an RMS count error of 4.
  for(const threshold of [16,64,128,192,240]){
    let variance=0;
    for(let y=0;y<noiseSide;y++)for(let x=0;x<noiseSide;x++){
      let count=0;
      for(let j=y;j<y+8;j++)for(let i=x;i<x+8;i++)
        count+=Number(tile[(j%noiseSide)*noiseSide+i%noiseSide]<threshold);
      variance+=(count-threshold/4)**2;
    }
    assert.ok(Math.sqrt(variance/tile.length)<1.5);
  }
});

test('performance mode preserves new frames and keeps movement responsive',()=>{
  const b=new RepeatFrameBudget();
  assert.equal(b.skip(100,8,1,false),false);
  assert.equal(b.skip(104,8,1,false),true);
  assert.equal(b.skip(105,8,2,false),false);
  assert.equal(b.skip(106,9,2,false),false);
  assert.equal(b.skip(107,9,2,true),false);
  assert.equal(b.skip(116,9,2,false),false);
});

test('a released or resized scene never reuses stale pixels and disposes its target exactly once',()=>{
  const {pass,draws,render,renderer}=fixture();
  render();
  let released=0;
  const watch=t=>t.addEventListener('dispose',()=>released++);
  watch(draws[0].bound);
  renderer.domElement.width=1280;
  renderer.domElement.height=720;
  render();
  assert.equal(released,1);
  const resized=draws[4].bound;
  assert.equal(resized.width,1920);
  assert.equal(resized.height,1080);
  watch(resized);
  pass.idle(2000);
  assert.equal(released,1);
  pass.idle(3000);
  assert.equal(released,2);
  pass.dispose();
  assert.equal(released,2);
});

test('a brief stall does not permanently reduce quality or force a new target',()=>{
  const b=new SceneBudget();
  for(let t=0;t<=800;t+=16)b.update('fine',t,1.25,false,false);
  assert.equal(b.update('fine',1120,1.25,false,false),1.25);
  assert.equal(b.update('fine',1140,1,false,false),1);
  assert.equal(b.state,'limited');
  b.reset();
  assert.equal(b.update('fine',5000,1.25,false,false),1);
});

test('local scene preference is independent of the video preset and ignores unexpected storage values',async()=>{
  const { registerHooks }=await import('node:module');
  const resolver=registerHooks({
    resolve(id,ctx,next) { return next(id==='../utils/sceneQuality'?id+'.ts':id,ctx) }
  });
  const calls=[];
  const old=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:()=>'toString',setItem:(k,v)=>calls.push([k,v])
  }});
  try{
    const {getSceneMode,setSceneMode,reportSceneQuality}=await import('../src/hooks/useSceneQuality.ts');
    assert.equal(getSceneMode(),'balanced');
    setSceneMode('ultra');
    reportSceneQuality(1,'protected');
    assert.equal(getSceneMode(),'ultra');
    assert.deepEqual(calls,[['syncstage_scene_quality_v1','ultra']]);
  }finally{
    if(old)Object.defineProperty(globalThis,'localStorage',old);
    else delete globalThis.localStorage;
    resolver.deregister();
  }
});

test('cache invalidates on a relight, crop, camera change, house light change or animation',()=>{
  const camera=new THREE.PerspectiveCamera(56,16/9,.1,60);
  const size=new THREE.Vector3(1,1,1);
  const cache=new EnvironmentCache();
  let revision=0,lighting={};
  const hit=()=>cache.reuse(camera,size,revision,lighting);
  assert.equal(hit(),false);
  assert.equal(hit(),true);
  for(const change of [()=>revision++,()=>lighting={},()=>size.x=.75,
    ()=>camera.position.x+=.0001,()=>camera.rotation.y=.12,()=>camera.fov=64,
    ()=>camera.aspect=2.39,()=>cache.invalidate()]){
    change();
    assert.equal(hit(),false);
    assert.equal(hit(),true);
  }
  assert.equal(cache.reuse(camera,size,undefined,lighting),false);
  assert.equal(hit(),false);
});

test('actor envelope is conservative across the current view frustum',()=>{
  const camera=new THREE.PerspectiveCamera(56,16/9,.1,60);
  const check=new AudienceVisibility();
  check.update(camera);
  assert.equal(check.intersects(new THREE.Vector3(0,0,-1)),true);
  assert.equal(check.intersects(new THREE.Vector3(0,-1.5,-1)),true);
  assert.equal(check.intersects(new THREE.Vector3(0,0,4)),false);
  camera.rotation.y=Math.PI;
  check.update(camera);
  assert.equal(check.intersects(new THREE.Vector3(0,0,4)),true);
});

test('static cache saves the 3D draw without ever skipping the screen or captions',()=>{
  const {scene,pass,renderer,screen,dm,draws}=fixture();
  const camera=new THREE.PerspectiveCamera();
  let t=0;
  const render=revision=>pass.render(scene,camera,screen,dm,1.5,++t,revision);
  for(let i=0;i<12;i++)assert.ok(render(Math.floor(i/4)));
  const calls=obj=>draws.filter(d=>d.obj===obj).length;
  assert.equal(calls(scene),3);
  assert.equal(calls(screen),12);
  assert.equal(calls(dm),12);
  render(undefined);
  render(2);
  assert.equal(calls(scene),5);
  renderer.domElement.width=1280;
  render(2);
  assert.equal(calls(scene),6);
  pass.idle(20);
  render(2);
  assert.equal(calls(scene),7);
  pass.dispose();
});

test('camera convergence and lens are consistent across refresh rates, with no residual drift',()=>{
  const goal=new THREE.Vector3(1,2,3);
  const pose=new THREE.Quaternion().setFromEuler(new THREE.Euler(.1,.3,0));
  const at=hz=>{
    const camera=new THREE.PerspectiveCamera(56);
    const step=()=>settleCamera(camera,goal,pose,61,1/hz,1080);
    for(let i=0;i<hz/2;i++)step();
    const halfway=camera.position.clone();
    for(let i=0;i<hz*2;i++)step();
    assert.equal(step(),false);
    assert.ok(camera.position.equals(goal));
    assert.ok(camera.quaternion.equals(pose));
    assert.equal(camera.fov,61);
    return halfway;
  };
  assert.ok(at(60).distanceTo(at(280))<1e-9);
});

test('SMAA is an opt-in native-size effect that yields to the sender and slow frames',()=>{
  const b=new SceneBudget();
  assert.equal(sceneScale('smaa',1920,1080,4096),1);
  assert.equal(b.update('smaa',0,1,false,true),1);
  assert.equal(b.state,'protected');
  b.update('smaa',5,1,true,false);
  assert.equal(b.state,'smaa');
  for(let t=40;t<1300;t+=35)b.update('smaa',t,1,false,false);
  assert.equal(b.state,'limited');
  b.update('balanced',1500,1,false,false);
  assert.equal(b.state,'direct');
});
