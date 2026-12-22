import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {HdrRoom} from '../src/utils/hdrManager.ts';

function fixture(bridge){
  const commands=[],states=[];
  const room=new HdrRoom(async action=>{
    commands.push(action);
    return bridge?bridge(action):{state:action==='acquire'?'owned':'idle',enabled:action==='acquire',device:'LCD'};
  },state=>states.push(state),()=>{});
  room.display('LCD',false);
  return {commands,states,room};
}
test('Entering a room or playing without consent never takes a lease',async()=>{
  const {commands,room}=fixture();
  room.demand();room.setEnabled(true);
  await room.close();assert.deepEqual(commands,[]);
});
test('Per-room demand is idempotent and the release is explicit',async()=>{
  const {commands,room}=fixture();
  room.setEnabled(true);room.demand();await wait(1);
  for(let i=0;i<120;i++){room.display('LCD',true);room.demand()}
  await room.close();await room.close();
  assert.deepEqual(commands,['acquire','release']);
});
test('Exit before Windows completes must serialize restoration before reopening',async()=>{
  let resolve;
  const {room,commands}=fixture(async op=>{
    if(op==='acquire')await new Promise(r=>{resolve=r});
    return {device:'LCD',enabled:true,state:'owned'};
  });
  room.setEnabled(true);room.demand();await wait(1);
  const end=room.close();
  const next=fixture(op=>{commands.push('next '+op);return {device:'LCD',state:'active',enabled:true}});
  next.room.setEnabled(true);next.room.demand();resolve();await end;await wait(1);
  await next.room.close();
  assert.deepEqual(commands,['acquire','release','next acquire','next release']);
});
test('Manual change wins until user explicitly opts back in',async()=>{
  const {room,commands,states}=fixture(op=>({device:'LCD',state:op==='status'?'manual':'active',enabled:op!=='status'}));
  room.setEnabled(true);room.demand();await wait(1);
  room.display('LCD',false);await wait(1);
  assert.equal(states.at(-1),'manual');
  room.demand();room.display('LCD',true);room.display('LCD',false);room.demand();
  await room.close();
  assert.deepEqual(commands,['acquire','status','release']);
});
test('Transient move cancels, stable new display requests one native transition',async()=>{
  const {room,commands}=fixture();
  room.setEnabled(true);room.demand();await wait(1);
  room.display('TV',false);room.display('LCD',true);
  await wait(670);assert.equal(commands.length,1);
  room.display('TV',false);await wait(670);
  assert.equal(commands.length,2);
  await room.close();
});
test('A rejected request fails closed without retrying on every video frame',async()=>{
  const {room,states,commands}=fixture(()=>{throw Error('unsupported')});
  room.setEnabled(true);room.demand();await wait(1);
  assert.equal(states.at(-1),'failed');
  room.demand();room.demand();
  assert.equal(commands.length,1);await room.close();
});

test('short SDR gaps keep a lease, stable SDR restores once, next HDR may request again',async t=>{
  const {commands,states,room}=fixture();
  t.mock.timers.enable({apis:['setTimeout']});
  room.setEnabled(true);
  room.demand();await wait(1);
  room.ordinary();
  t.mock.timers.tick(5900);
  room.demand();
  t.mock.timers.tick(3000);
  await wait(1);
  assert.deepEqual(commands,['acquire']);
  room.ordinary();
  t.mock.timers.tick(2000);
  room.ordinary();
  t.mock.timers.tick(4000);
  await wait(1);
  assert.deepEqual(commands,['acquire','release']);
  assert.equal(states.at(-1),'waiting');
  room.demand();await wait(1);
  await room.close();
  assert.deepEqual(commands,['acquire','release','acquire','release']);
});
