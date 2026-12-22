import test from 'node:test';
import assert from 'node:assert/strict';
import {ScreenRate} from '../src/utils/screenRate.ts';

test('only large compressed IDRs grant bounded branch grace',()=>{
  const {r}=session();
  r.keyframe(0,64000);
  assert(!r.draining(1));
  r.startCompressed(2e6);
  r.keyframe(0,5000);
  assert(!r.draining(1));
  r.keyframe(1,120000);
  assert(r.draining(200));
  r.keyframe(300,120000);
  assert(!r.draining(322));
});

test('healthy drain during a scene cut does not ratchet down the encoder',()=>{
  const r=new ScreenRate(2e6,()=>{});
  r.startCompressed(2e6);
  const step=(t,bytes,queued)=>r.observe(t,bytes,()=>new Map([['B',queued]]),2e6);
  for(let t=0;t<300;t+=50)step(t,12500,0);
  for(let t=300;t<=450;t+=50)step(t,18000,(t-300)*110);
  assert.equal(r.target,2e6);
  step(500,18000,35000);
  assert(r.target<2e6);
});

function session(limit=8e6){
  const changes=[];
  let t=0;
  const r=new ScreenRate(limit,bps=>changes.push([t,bps]));
  const feed=(n,paths,bytes=()=>r.target/8/20)=>{
    for(let i=0;i<n;i++,t+=50)r.observe(t,bytes(),()=>new Map(Object.entries(paths(i))));
  };
  return {r,changes,feed};
}
test('decrease on a shared bottleneck and recover in steps without exceeding ceiling',()=>{
  const {r,changes,feed}=session();
  feed(10,()=>({a:0,b:0}));
  feed(5,i=>({a:i*31250,b:i*31500}));
  assert(r.target>=2e6 && r.target<=2.6e6);
  assert(r.draining(800));
  feed(25,()=>({a:0,b:0}));
  assert.equal(changes.length,1);
  feed(200,()=>({a:0,b:0}));
  assert.equal(r.target,8e6);
  assert(changes.slice(1).every(([,v],i)=>v>changes[i][1]&&v<=8e6));
});
test('a single slow route, IDR burst or new topology cannot force a global downgrade',()=>{
  const {changes,feed}=session();
  feed(10,i=>({a:i*60000,b:0}));
  feed(8,i=>({a:Math.max(0,200000-40000*i),sfu:Math.max(0,200000-40000*i)}));
  feed(6,i=>({[String(i)]:i*80000}));
  assert.deepEqual(changes,[]);
});
test('solo path honors minimum and does not probe on idle or disconnected screens',()=>{
  const {r,feed}=session(5e6);
  feed(15,i=>({sfu:i*31250}));
  assert.equal(r.target,1.2e6);
  feed(90,()=>({sfu:0}),()=>500);
  feed(90,()=>({}));
  assert.equal(r.target,1.2e6);
  feed(220,()=>({a:0}));
  assert.equal(r.target,5e6);
});

test('shared exit ceiling settles before clamping and releases through regular probes',()=>{
  const {r,changes}=session();
  const send=(t,cap)=>r.observe(t,r.target/8/20,()=>new Map([['one',0],['two',0]]),cap);
  for(let t=0;t<=300;t+=50)send(t,3e6);
  assert.equal(changes.length,0);
  for(let t=350;t<=3000;t+=50)send(t,4.6e6);
  assert.equal(r.target,4.6e6);
  for(let t=3050;t<=8000;t+=50)send(t,undefined);
  assert.equal(r.target,8e6);
});

test('burst pacing is opt-in, bounded, forgets idle periods and honors the capture ceiling',()=>{
 const r=new ScreenRate(8e6,()=>{});
 assert.equal(r.pace(0,90000),0);
 assert.equal(r.pace(1,20000),0);
 assert.equal(r.startCompressed(12e6),8e6);
 assert.equal(r.startCompressed(2e6),2e6);
 assert.equal(r.pace(5,100000),0);
 assert.equal(r.pace(10,5000),10);
 assert.equal(r.pace(800,5000),0);
 assert.equal(r.startCompressed(0),1.2e6);
});

test('compressed single feed follows a large measured cut before a branch can be blamed',()=>{
 const changes=[];
 const r=new ScreenRate(8e6,n=>changes.push(n));
 r.startCompressed(8e6);
 const queues=()=>new Map([['b',1000]]);
 r.observe(0,16000,queues,8e6);
 r.observe(35,16000,queues,3.35e6);
 assert.deepEqual(changes,[3.35e6]);
 assert(r.draining(90));
 r.observe(70,8000,()=>new Map([['b',0],['c',0]]),1.6e6);
 assert.deepEqual(changes,[3.35e6]);
});
