import test from 'node:test';
import assert from 'node:assert/strict';
import {ScreenRate} from '../src/utils/screenRate.ts';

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
