import test from 'node:test';
import assert from 'node:assert/strict';
import {ScreenMeter,Reconstruction,strategies as modes} from '../src/utils/reconstruction.ts';

const fast={fps:60,bitsPerPixel:.035};
const movie={...fast,fps:30};

test('input meter counts media frames and resets on format changes, gaps and restart',()=>{
  const meter=new ScreenMeter();
  for(let i=0;i<=120;i++)meter.add(i*1000/60,5000,1000,1000,'av1');
  assert.ok(Math.abs(meter.sample.fps-60)<.01);
  assert.ok(Math.abs(meter.sample.bitsPerPixel-.04)<1e-6);
  meter.add(2017,5000,1600,900,'av1');
  assert.equal(meter.sample,undefined);
  for(let i=0;i<=30;i++)meter.add(2050+i*1000/30,14500,1000,1000,'h264');
  assert.ok(Math.abs(meter.sample.bitsPerPixel-.08)<1e-6);
  meter.add(3100,5000,1000,1000,'h265');
  assert.equal(meter.sample,undefined);
  for(let i=0;i<60;i++)meter.add(3117+i*1000/60,5000,1000,1000,'h265');
  assert.ok(meter.sample);
  meter.add(6700,5000,1000,1000,'h265');
  assert.equal(meter.sample,undefined);
  meter.reset();
  assert.equal(meter.sample,undefined);
});

test('native repair requires a measured, moving compressed screen and uses hysteresis',()=>{
  const p=new Reconstruction();
  const select=s=>p.choose(1,5,1920,1080,1920,1080,s);
  assert.equal(select(),modes.original);
  assert.equal(select({...fast,fps:10}),modes.original);
  assert.equal(select(fast),modes.compressed);
  assert.equal(select({...fast,bitsPerPixel:.06}),modes.compressed);
  assert.equal(select({...fast,bitsPerPixel:.07}),modes.original);
  assert.equal(select({...fast,bitsPerPixel:.05}),modes.original);
  assert.equal(select(fast),modes.compressed);
});

test('size policy selects the same filter for repeated frames and caps expensive inputs',()=>{
  const p=new Reconstruction();
  const select=(w,h,s)=>p.choose(0,0,w,h,1920,1080,s);
  assert.equal(select(1280,720),modes.enlargement);
  assert.equal(select(1600,900,fast).filter,modes.enlargement.filter);
  assert.equal(select(1600,900,{...fast,bitsPerPixel:.12}),modes.clear);
  assert.equal(select(2560,1440,fast),modes.distant);
  assert.equal(p.choose(0,0,3840,2160,3840,2160,fast),modes.protected);
});

test('sustained renderer pressure backs off and recovers without affecting the source',()=>{
  const p=new Reconstruction();
  const select=t=>p.choose(t,1,1280,720,1920,1080,fast);
  for(let t=0;t<=2000;t+=25)select(t);
  assert.equal(select(2010),modes.protected);
  for(let t=2020;t<12000;t+=10)select(t);
  assert.equal(select(12000),modes.enlargement);
});

import {EnginePolicy} from '../src/utils/receiverSR.ts';
const both={rtx:{verified:true},gaming:{verified:true}};
const cool={load:21,nvidia:true};
function simulate(mode='smart',sample=fast,inventory=both,gpu=cool,fit=1.5){
  const policy=new EnginePolicy();
  let now=0,engine;
  const step=(duration,overrides={},interval=10)=>{
    const end=now+duration;
    for(;now<=end;now+=interval){
      engine=policy.choose(now,overrides.mode??mode,overrides.id??1,1280,720,overrides.fit??fit,
        overrides.sample??sample,overrides.inventory??inventory,overrides.gpu??gpu);
    }
    return engine;
  };
  return {step,fail:reason=>policy.fail(engine,reason,now)};
}
test('smart waits for sustained headroom and distinguishes 60 Hz from cinema rates',()=>{
  const run=simulate();
  assert.equal(run.step(3990),undefined);
  assert.equal(run.step(10),'gaming');
  assert.equal(run.step(200,{mode:'quality'}),undefined);
  assert.equal(run.step(1100,{mode:'quality'}),'rtx');
  assert.equal(simulate('smart',movie).step(3100),'rtx');
  assert.equal(simulate('smart',{...fast,bitsPerPixel:.15}).step(5000),undefined);
  assert.equal(simulate('smart',{...fast,fps:8}).step(5000),undefined);
});
test('unavailable, non-NVIDIA, corrupt and old component combinations',()=>{
  assert.equal(simulate('quality',fast,both,{...cool,nvidia:false}).step(2000),'gaming');
  assert.equal(simulate('quality',fast,{...both,rtx:null}).step(2000),'gaming');
  assert.equal(simulate('smart',fast,{...both,gaming:{verified:false}}).step(5000),'rtx');
  assert.equal(simulate('smart',fast,{rtx:{verified:null},gaming:null}).step(5000),'rtx');
  assert.equal(simulate('smart',fast,{rtx:null,gaming:null}).step(5000),undefined);
  assert.equal(simulate('quality',fast,both,{...cool,load:null}).step(4000),undefined);
});
test('failed runtime tries the other one, thermal overload does not',()=>{
  const run=simulate();
  assert.equal(run.step(4100),'gaming');
  run.fail('unsupported');
  assert.equal(run.step(10),'rtx');
  run.fail('failed');
  assert.equal(run.step(10000),undefined);
  const busy=simulate('quality');
  assert.equal(busy.step(1500),'rtx');
  busy.fail('overload');
  assert.equal(busy.step(18000),undefined);
  assert.equal(busy.step(4000),'rtx');
});
test('transient pressure, sustained pressure, dropped render cadence, view and source changes',()=>{
  const run=simulate();
  const hot={gpu:{...cool,load:97}};
  assert.equal(run.step(4100),'gaming');
  assert.equal(run.step(800,hot),'gaming');
  assert.equal(run.step(800),'gaming');
  assert.equal(run.step(1300,hot),undefined);
  assert.equal(run.step(18000),undefined);
  assert.equal(run.step(6500),'gaming');
  assert.equal(run.step(1500,{},32),undefined);
  const zoom=simulate();
  assert.equal(zoom.step(4500),'gaming');
  assert.equal(zoom.step(10,{fit:1}),undefined);
  assert.equal(zoom.step(4500),'gaming');
  assert.equal(zoom.step(10,{id:2}),undefined);
});

test('direct WebRTC without packet stats needs advancing video, not just a fast renderer',()=>{
  const p=new EnginePolicy();
  const choose=(t,v)=>p.choose(t,'smart',5,1280,720,1.5,undefined,both,cool,v);
  let result;
  for(let t=0;t<=6000;t+=10)result=choose(t,12);
  assert.equal(result,undefined);
  for(let t=6010;t<=11500;t+=10)result=choose(t,Math.floor(t*.06));
  assert.equal(result,'gaming');
  for(let t=11510;t<=14000;t+=10)result=choose(t,690);
  assert.equal(result,undefined);
});
