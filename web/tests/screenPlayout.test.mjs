import test from 'node:test';
import assert from 'node:assert/strict';
import {ScreenClock,ScreenPlayout,FrameQueue,RelayQueue,SendPressure,unpackStamp} from '../src/utils/screenPlayout.ts';
import {setImmediate as flush} from 'node:timers/promises';

test('clock handles different time origins and rejects slower, asymmetric outliers',()=>{
  const c=new ScreenClock();
  c.accept(100,1355,1357,112);
  assert.equal(c.offset,1250);
  c.accept(220,1520,1522,282);
  c.accept(220,1520,1522,202);
  assert.equal(c.offset,1250);
  c.accept(14200,15457,15457,14210);
  assert.equal(c.offset,1252);
});
test('startup deltas arriving together retain separate deadlines before clock lock',t=>{
  let now=100;
  t.mock.method(performance,'now',()=>now);
  const p=new ScreenPlayout({send(){},audio(){},receiver:()=>undefined});
  const first=p.stamp(1);
  now+=17;
  const second=p.stamp(1);
  now+=60;
  const a=p.deadline('A',1,first);
  now+=6;
  const b=p.deadline('A',1,second);
  assert.equal(b-a,8);
  assert(b<=now+105);
});
test('targets are bounded and slew gradually, stale / other stream reports are ignored',t=>{
  let now=1000;
  t.mock.method(performance,'now',()=>now);
  const sent=[];
  const p=new ScreenPlayout({send:(id,msg)=>sent.push([id,msg])});
  const stamp=()=>unpackStamp(p.stamp(41)).delay;
  assert.equal(stamp(),105);
  assert.equal(unpackStamp(4500000),undefined);
  p.message('B','[0,51,150,300]');
  assert.equal(sent.length,0);
  for(let i=0;i<250;i++){
    now+=17;
    if(i%25===0)p.message('B','[0,41,99,9000]');
    assert(stamp()<=200);
    if(i===32)assert(stamp()<110);
  }
  assert.equal(stamp(),200);
  for(let i=0;i<400;i++){now+=17;stamp()}
  assert(stamp()<195);
  p.stop(41);
  assert.equal(stamp(),105);
});
test('unmarked streams bypass scheduling and absent screen audio has zero delay',()=>{
  const updates=[];
  const p=new ScreenPlayout({send(){},audio:(...v)=>updates.push(v),receiver:()=>undefined});
  assert.equal(p.deadline('a',1,4200),undefined);
  p.deadline('a',1,p.stamp(1));
  assert.equal(updates[0][0],'a');
  assert.equal(updates[0][1],0);
  p.reset();
  assert.deepEqual(updates[1],['a',0]);
});
test('receiver compensates only the remaining video wait, ignores stale audio stats and clears on leave',async t=>{
  let now=1000;
  t.mock.method(performance,'now',()=>now);
  const updates=[],requests=[];
  let finish;
  const receiver={getStats:()=>new Promise(resolve=>finish=resolve)};
  const p=new ScreenPlayout({send:(id,msg)=>requests.push([id,JSON.parse(msg)]),
    audio:(...v)=>updates.push(v),receiver:()=>receiver});
  const video=p.stamp(1);
  assert.equal(p.deadline('a',1,video),1102);
  assert.deepEqual(updates,[['a',21]]);
  assert.deepEqual(requests[0],['a',[0,1,1000,94]]);
  now+=10;
  p.message('unrelated','[1,1,1000,5500,5500]');
  p.message('a','[1,1,1000,1005,1005]');
  finish([{type:'candidate-pair',nominated:true,currentRoundTripTime:.08},
    {type:'inbound-rtp',kind:'audio',jitterBufferDelay:2,jitterBufferEmittedCount:50}]);
  await flush();
  now=1200;
  assert.equal(p.deadline('a',1,p.stamp(1)),1302);
  assert(updates.at(-1)[1]<2 && updates.at(-1)[1]>=0);
  now=1900;
  p.deadline('a',1,p.stamp(1));
  p.forget('a');
  finish([{type:'inbound-rtp',kind:'audio',jitterBufferDelay:3,jitterBufferEmittedCount:100}]);
  await flush();
  assert.deepEqual(updates.at(-1),['a',0]);
  p.deadline('b',2,p.stamp(2));
  assert.deepEqual(updates.at(-1),['b',21]);
});
test('compressed queue reorders and de-duplicates frames and cancels on source switch',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let n=300;
  t.mock.method(performance,'now',()=>n);
  const q=new FrameQueue(),ids=[];
  const add=id=>q.push(id,id===0,100,330+id,()=>ids.push(id),assert.fail);
  add(0);add(2);add(1);add(1);
  n=340;t.mock.timers.tick(40);
  assert.deepEqual(ids,[0,1,2]);
  add(3);q.reset();n=800;t.mock.timers.tick(100);
  assert.deepEqual(ids,[0,1,2]);
});
test('a late delta waits briefly for its missing predecessor, never for a key',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let n=500;
  t.mock.method(performance,'now',()=>n);
  const q=new FrameQueue(),ids=[];
  const add=(id,key=false)=>q.push(id,key,100,470,()=>ids.push(id),assert.fail);
  add(61,true);add(63);t.mock.timers.tick(0);
  assert.deepEqual(ids,[61]);
  n+=4;add(62);t.mock.timers.tick(0);
  assert.deepEqual(ids,[61,62,63]);
  add(65);t.mock.timers.tick(0);
  n+=13;t.mock.timers.tick(13);
  add(70,true);t.mock.timers.tick(0);
  assert.deepEqual(ids,[61,62,63,65,70]);
});
test('a late key retains newer reordered frames within the bounded queue',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let n=500;
  t.mock.method(performance,'now',()=>n);
  const q=new FrameQueue(),ids=[];
  const add=(id,key,due)=>q.push(id,key,100,due,()=>ids.push(id),assert.fail);
  add(124,false,540);add(121,true,300);add(122,false,380);add(123,false,460);
  n=550;t.mock.timers.tick(50);
  assert.deepEqual(ids,[121,122,123,124]);
});
test('a blocked relay cannot grow indefinitely and resumes on the next keyframe',async()=>{
  const q=new RelayQueue();
  const played=[];
  let resolve,requests=0;
  q.enqueue(true,800,()=>new Promise(r=>resolve=r),()=>requests++);
  for(let i=0;i<35;i++)q.enqueue(false,200,async()=>played.push(i),()=>requests++);
  q.enqueue(true,800,async()=>played.push('idr'),()=>requests++);
  q.enqueue(false,200,async()=>played.push('delta'),()=>requests++);
  resolve();await flush();
  assert.equal(requests,1);
  assert.deepEqual(played,['idr','delta']);
});
test('short IDR burst drains without failover, persistent queue triggers and recovers',()=>{
  const s=new SendPressure();
  assert.equal(s.update(220000,16000,1),false);
  assert.equal(s.update(10000,16000,51),false);
  assert.equal(s.update(110000,16000,200),false);
  assert.equal(s.update(110000,16000,315),false);
  assert.equal(s.update(110000,16000,350),true);
  assert.equal(s.update(0,16000,360),false);
});
