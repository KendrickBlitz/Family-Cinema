import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {Mesh,PerspectiveCamera,Texture} from 'three';
import {HdrScalePolicy} from '../src/utils/hdrScalePolicy.ts';

const resolver=registerHooks({
  resolve(id,ctx,next){
    return next(ctx.parentURL?.includes('/web/src/')&&/^\.{1,2}\/[^.]+$/.test(id)?id+'.ts':id,ctx);
  }
});
const {HdrScale}=await import('../src/utils/hdrScale.ts');
const {savePicture}=await import('../src/hooks/usePicture.ts');
resolver.deregister();

test('HDR enlargement resists small camera movements and warms up before launching VSR',()=>{
  const p=new HdrScalePolicy();
  assert.equal(p.enter(1.11,0),false);
  assert.equal(p.enter(1.14,10),true);
  assert.equal(p.canRun(10),false);
  assert.equal(p.enter(1.08,250),true);
  assert.equal(p.canRun(409),false);
  assert.equal(p.canRun(410),true);
  assert.equal(p.enter(1.05,411),false);
  assert.equal(p.canRun(412),false);
  assert.equal(p.enter(1.10,413),false);
});

test('HDR drops VSR before FP16 resizing and retries only after sustained recovery',()=>{
  const p=new HdrScalePolicy();
  p.enter(1.5,0);
  p.canRun(0);
  for(const ms of [21,19,7,23,26])assert.equal(p.observe(ms,400,true),false);
  assert.equal(p.observe(27,500,true),true);
  assert.equal(p.enter(1.5,700),true);
  assert.equal(p.canRun(20499),false);
  assert.equal(p.canRun(20500),false);
  assert.equal(p.canRun(20900),true);
  for(const ms of [20,23])p.observe(ms,21000,false);
  assert.equal(p.observe(20,22000,false),true);
  assert.equal(p.enter(1.5,41999),false);
  assert.equal(p.enter(1.5,42000),true);
});

test('unsupported GPU exchange leaves spatial reconstruction available without retry storms',()=>{
  const p=new HdrScalePolicy();
  p.suspend(100,true);
  assert.equal(p.enter(1.8,200),true);
  assert.equal(p.canRun(60099),false);
  assert.equal(p.canRun(60100),false);
  assert.equal(p.canRun(60500),true);
});

test('cold VSR runs in the background and can join even when every exchange is one tick late',()=>{
  const p=new HdrScalePolicy();
  for(let i=1;i<=600;i++)assert.equal(p.exchange(i*16,i,i-1,undefined,false),'base');
  assert.equal(p.exchange(9616,601,600,599,false),'wait');
  assert.equal(p.exchange(9632,602,600,601,false),'present');
  assert.equal(p.exchange(9648,603,601,602,true),'present');
  assert.equal(p.exchange(9664,604,602,602,true),'wait');
  assert.equal(p.exchange(9680,605,602,604,true),'present');
  assert.equal(p.exchange(9696,605,604,605,true),'present');
  assert.equal(p.exchange(9900,605,605,605,true),'present');
});

test('a stalled texture never rewinds the movie and exits bounded wait within 45 ms',()=>{
  const p=new HdrScalePolicy();
  assert.equal(p.exchange(0,90,89,85,false),'wait');
  assert.equal(p.exchange(30,92,89,undefined,false),'wait');
  assert.equal(p.exchange(45,93,89,88,false),'drop');
  p.resetExchange();
  assert.equal(p.exchange(50,94,93,undefined,false),'base');
  assert.equal(p.exchange(60,95,94,94,true),'wait');
  assert.equal(p.exchange(105,97,94,94,true),'drop');
});

test('only SDR enhancement uses shared VSR and a comparison does not cold-start the worker',async t=>{
  const scale=new HdrScale();
  const camera=new PerspectiveCamera(55,16/9);
  const mesh=new Mesh();
  camera.position.z=7;
  const texture=new Texture({width:1280,height:720});
  const choose=(now,allow,last=texture.version)=>scale.choose(now,camera,mesh,{width:1920,height:1080},
    texture,last,now/1000,true,allow);
  let workers=0,closed=0,returned=0;
  const previous={window:globalThis.window,VideoFrame:globalThis.VideoFrame,HTMLVideoElement:globalThis.HTMLVideoElement};
  t.after(()=>{
    scale.reset();
    savePicture({mode:'original'});
    for(const [key,value] of Object.entries(previous)){
      if(value===undefined)delete globalThis[key];
      else globalThis[key]=value;
    }
  });
  globalThis.HTMLVideoElement=class {};
  globalThis.VideoFrame=class {
    constructor(image){this.visibleRect=image}
    close(){}
  };
  globalThis.window={syncstageDesktop:{openRtxVideo:([,,displayWidth,displayHeight],engine,texture)=>{
    workers++;
    assert.equal(texture,true);
    assert.equal(engine,'rtx');
    return {texture,ready:Promise.resolve(null),close(){closed++},
      async exchange(){return {format:'NV12',displayWidth,displayHeight,
        colorSpace:{matrix:'smpte170m',fullRange:false},close(){returned++}}}};
  }}};
  savePicture({mode:'rtx'});
  for(const t of [0,350,850])choose(t,false);
  assert.equal(scale.spatial,true);
  assert.equal(workers,0);
  choose(900,true);choose(1400,true);
  assert.equal(workers,1);
  await Promise.resolve();
  choose(1416,true);
  await Promise.resolve();
  choose(1432,true);
  assert.equal(scale.label,'RTX VSR');
  assert.equal(scale.frame?.format,'NV12');
  assert.equal(scale.time,1.416);
  scale.pause();
  choose(1450,true);
  assert.equal(workers,1);
  assert.equal(scale.label,'RTX VSR');
  for(const t of [1500,1900,2300])scale.observe(30,t);
  choose(2500,true);
  assert.equal(scale.failure,'overload');
  assert.equal(scale.spatial,true);
  assert.equal(closed,1);
  assert.equal(returned,1);
  assert.equal(workers,1);
});
