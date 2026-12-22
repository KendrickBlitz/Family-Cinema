import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as flush} from 'node:timers/promises';
import {HdrRoom, hdrTransition as veil} from '../src/utils/hdrManager.ts';

const result = (state) => ({
  device:'LCD', state, supported:state!=='unavailable',
  owned:state==='owned', enabled:state==='owned'||state==='active',
});
function open(bridge, {active=false, consent=true, demand=true}={}) {
  const room=new HdrRoom(bridge,()=>{},()=>{});
  room.display('LCD',active);
  room.setEnabled(consent);
  if(demand) room.demand();
  return room;
}

test('SDR, no consent and an already active display keep the normal veil timeline', async()=>{
  const states=[];
  const unsubscribe=veil.subscribe(()=>states.push(veil.snapshot()));
  try {
    const ops=[];
    for (const settings of [{consent:false},{demand:false},{active:true}]) {
      const room=open(async op=>{ops.push(op);return result('active')},settings);
      await flush();
      assert.equal(veil.canWake(3,180),false);
      assert.equal(veil.canWake(4,179),false);
      assert.equal(veil.canWake(4,180),true);
      assert.equal(veil.wakeRamp(),undefined);
      await room.close();
    }
    assert.deepEqual(ops,['acquire','release']);
    assert.deepEqual(states,[]);
  } finally {unsubscribe()}
});

test('only two successful HDR presentations after ownership unlock wake, with no per-frame notifications',async()=>{
  const pending=Promise.withResolvers();
  const room=open(op=>op==='acquire'?pending.promise:Promise.resolve(result('idle')));
  const states=[];
  const unsubscribe=veil.subscribe(()=>states.push(veil.snapshot()));
  try {
    await flush();
    assert.equal(veil.snapshot(),'switching');
    room.presented();room.presented();
    assert.equal(veil.canWake(4,180),false);
    pending.resolve(result('owned'));await flush();
    assert.equal(veil.snapshot(),'settling');
    room.presented();
    assert.equal(veil.canWake(15,240),false);
    room.presented();
    assert.equal(veil.canWake(16,256),true);
    for(let i=0;i<300;i++)room.presented();
    assert.deepEqual(states,['switching','settling','idle']);
    await room.close();
    assert.deepEqual(states.slice(-2),['restoring','idle']);
  } finally {unsubscribe()}
});

test('the veil timeout and the later non-blocking hint expire independently',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const room=open(async op=>result(op==='acquire'?'owned':'idle'));
  await flush();
  assert.equal(veil.canWake(40,699),false);
  assert.equal(veil.canWake(40,700),true);
  const ramp=veil.wakeRamp();
  assert.equal(ramp(0),0);
  assert.equal(ramp(.36),.36-.8*.36*.64);
  assert.equal(ramp(.8),.8-.8*.36*(1-.8));
  assert.equal(ramp(1),1);
  t.mock.timers.tick(1800);
  assert.equal(veil.snapshot(),'idle');
  await room.close();
});

test('a pending display at wake slows only early progress and rejoins the 860ms deadline without jumps',async()=>{
  for(const readyAt of [1,95,278,460,859]){
    const pending=Promise.withResolvers();
    const room=open(op=>op==='acquire'?pending.promise:Promise.resolve(result('idle')));
    await flush();
    const ramp=veil.wakeRamp();
    pending.resolve(result('owned'));await flush();
    const settlingRamp=veil.wakeRamp();
    let previous=0;
    for(let ms=0;ms<=860;ms++){
      if(ms===readyAt){
        room.presented();room.presented();
        assert.equal(veil.wakeRamp(),undefined);
      }
      const p=ms/860;
      const actual=ramp(p);
      assert.equal(actual,settlingRamp(p));
      assert.ok(actual>=previous&&actual<=p);
      assert.ok(actual-previous<=1.289/860);
      if(ms===277&&readyAt===278)assert.ok(actual<.15);
      previous=actual;
    }
    assert.equal(previous,1);
    await room.close();
  }
});

test('unavailable, manual, busy and failed switches never wait for an HDR frame',async()=>{
  for (const state of ['unavailable','manual','busy','failed','throw']) {
    const room=open(async()=>{if(state==='throw')throw Error('display lost');return result(state)});
    await flush();
    assert.equal(veil.snapshot(),'idle');
    assert.equal(veil.canWake(4,180),true);
    await room.close();
  }
});

test('a manual override while settling cancels the hold and does not announce a restore',async()=>{
  const states=[];
  const unsubscribe=veil.subscribe(()=>states.push(veil.snapshot()));
  try {
    const room=open(async op=>result(op==='acquire'?'owned':'manual'));
    await flush();
    room.display('LCD',false);
    await flush();
    assert.equal(veil.canWake(4,180),true);
    await room.close();
    assert.deepEqual(states,['switching','settling','idle']);
  } finally {unsubscribe()}
});

test('exit during acquire cancels the hold, a late restore cannot block reentry',async()=>{
  const acquire=Promise.withResolvers(),release=Promise.withResolvers();
  const room=open(op=>op==='acquire'?acquire.promise:release.promise);
  await flush();
  const closing=room.close();
  assert.equal(veil.snapshot(),'idle');
  acquire.resolve(result('owned'));await flush();
  assert.equal(veil.snapshot(),'restoring');
  assert.equal(veil.wakeRamp(),undefined);
  assert.equal(veil.canWake(4,180),true);
  const next=open(async op=>result(op==='acquire'?'owned':'idle'));
  release.resolve(result('idle'));await closing;await flush();
  room.presented();room.presented();
  assert.equal(veil.snapshot(),'settling');
  next.presented();next.presented();
  assert.equal(veil.snapshot(),'idle');
  await next.close();
});
