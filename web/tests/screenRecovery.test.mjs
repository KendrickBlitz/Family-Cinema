import test from 'node:test';
import assert from 'node:assert/strict';
import { ScreenRecovery, ScreenFlow, receipt } from '../src/utils/screenRecovery.ts';

function setup(t) {
  t.mock.timers.enable({apis:['setTimeout','Date'], now:1000});
  t.mock.method(performance, 'now', () => Date.now());
  const events = [];
  const queue = new ScreenRecovery(() => events.push('request'));
  const put = (id, key = false, size = 1000) =>
    queue.push(id, key, size, id * 16667, () => events.push(id));
  return { put, events, queue, wait: ms => t.mock.timers.tick(ms) };
}

test('stable input is immediate and does not acquire a fixed playout delay', t => {
  const {put,events,wait} = setup(t);
  for (let i=0; i<80; i++) {
    put(i, i===0);
    assert.equal(events.at(-1), i);
    wait(17);
  }
});

test('late frame and duplicates are ordered and burst playback is paced', t => {
  const {put,events,wait} = setup(t);
  put(1,true);
  wait(40);
  put(3);
  put(3);
  put(2);
  put(2);
  assert.deepEqual(events,[1,2]);
  wait(17);
  assert.deepEqual(events,[1,2,3]);
  wait(120);
  assert.deepEqual(events,[1,2,3]);
});

test('unrecoverable gap never passes dependent deltas, new keyframe resumes', t => {
  const {put,events,wait} = setup(t);
  put(1,true);
  put(3);
  wait(89);
  assert.deepEqual(events,[1]);
  wait(1);
  assert.deepEqual(events,[1,'request']);
  put(4,true);
  wait(20);
  put(5);
  assert.deepEqual(events,[1,'request',4,5]);
});

test('a new GOP bypasses a hole, reset cancels all pending output', t => {
  const {put,queue,events,wait} = setup(t);
  put(10,true);
  put(12);
  put(13,true);
  put(14);
  queue.reset();
  wait(100);
  put(1,true);
  assert.deepEqual(events,[10,13,1]);
});

test('large or excessive pending frames are bounded, including before first key', t => {
  const {put,events,wait} = setup(t);
  for(let i=1;i<=4;i++) put(i,false,2*1024*1024);
  assert.deepEqual(events,['request']);
  put(5,true);
  for(let i=7;i<=27;i++) put(i);
  wait(200);
  assert.deepEqual(events,['request',5,'request']);
});

function sender(t, count=1) {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const targets = [], requests = [];
  const flow = new ScreenFlow(8_000_000, bps => targets.push(bps));
  const peers = new Map(Array.from({length: count}, (_,i) => [String(i), {}]));
  const send = (id, key=false) => flow.allow(id,key,peers,()=>requests.push(id));
  const ack = (id, who='0', stream=11) => flow.acknowledge(who,11,receipt(stream,id));
  return { flow, targets, requests, send, ack, tick: ms => now+=ms };
}

test('unknown, stale or wrong-stream receipts never create congestion', t => {
  const {flow,send,ack,tick,targets} = sender(t);
  for (let i=0; i<100; i++) {
    assert.ok(send(i));
    tick(20);
    flow.acknowledge('0',11,new Uint8Array(7));
    ack(i+1);
    ack(i,'0',12);
    ack(i,'stranger');
  }
  assert.deepEqual(targets,[]);
});

test('one slow viewer cannot lower room quality with a healthy or legacy viewer', t => {
  const {send,ack,tick,targets} = sender(t,2);
  for(let i=0;i<180;i++) {
    assert.ok(send(i));
    tick(20);
    if (i%4===0) ack(Math.max(0,i-18));
    if (i>=80) ack(i,'1');
  }
  assert.deepEqual(targets,[]);
});

test('shared backlog pauses at whole frames, resumes on key and probes up to ceiling', t => {
  const {send,ack,tick,targets,requests} = sender(t);
  send(1,true);
  tick(10);
  ack(1);
  let last=1;
  for(let i=2;i<32;i++) {
    tick(20);
    if(send(i)) last=i;
  }
  assert.ok(last<31);
  assert.ok(targets[0]<8_000_000);
  ack(last);
  tick(50);
  assert.equal(send(32),false);
  assert.deepEqual(requests,[32]);
  assert.equal(send(33,true),true);
  for(let i=34;i<1050;i++) {
    tick(17);
    ack(i-1);
    assert.ok(send(i));
  }
  assert.equal(targets.at(-1),8_000_000);
  assert.ok(targets.every(bps=>bps<=8_000_000 && bps>=950_000));
});
