import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {RoomEvent} from 'livekit-client';
import {ScreenAudience, WATCH_TOPIC, effectiveMode} from '../src/utils/screenAudience.ts';

function setup(t) {
  t.mock.timers.enable({apis:['setTimeout']});
  const room = new EventEmitter(), messages = [], states = [];
  room.state = 'connected';
  room.remoteParticipants = new Map();
  room.localParticipant = {publishData:async (data,opts)=>messages.push([data[0],opts.destinationIdentities])};
  const audience = new ScreenAudience(room,s=>states.push(s));
  const join = id => {
    const peer = {identity:id,sid:'session-'+id};
    room.remoteParticipants.set(id,peer);
    room.emit(RoomEvent.ParticipantConnected,peer);
    return peer;
  };
  const send = (peer,value)=>room.emit(RoomEvent.DataReceived,new Uint8Array([value]),peer,undefined,WATCH_TOPIC);
  t.after(()=>audience.dispose());
  return {audience,room,join,send,states,messages,wait:ms=>t.mock.timers.tick(ms)};
}

test('background changes never re-enable an explicit stop or interrupt audio-only mode',()=>{
  for(const keep of [true,false])for(const hidden of [true,false]){
    assert.equal(effectiveMode('off',hidden,keep),'off');
    assert.equal(effectiveMode('audio',hidden,keep),'audio');
    assert.equal(effectiveMode('video',hidden,keep),hidden?(keep?'audio':'off'):'video');
  }
});

test('only the sender of a valid opt-out is removed and the last viewer wakes standby',t=>{
  const {audience,join,send,states,wait} = setup(t);
  const a=join('a'), b=join('b');
  audience.publish(true,true);
  send({...b},0);
  send(a,3);
  assert.deepEqual(audience.destinations,['a','b']);
  send(a,0);
  assert.deepEqual(audience.destinations,['b']);
  wait(7000);
  assert.equal(audience.standby,false);
  send(b,0);
  wait(4999);
  assert.equal(audience.standby,false);
  wait(1);
  assert.equal(audience.standby,true);
  send(a,1);
  assert.deepEqual(states.at(-1),{count:1,standby:false});
  assert.deepEqual(audience.destinations,['a']);
});

test('brief inactivity, disabled standby and stop cancel pending work',t=>{
  const {audience,wait,send,join} = setup(t);
  audience.publish(true,true);
  wait(4600);
  const a=join('a');
  wait(1000);
  assert.equal(audience.standby,false);
  send(a,0);
  audience.publish(true,false);
  wait(6000);
  assert.equal(audience.standby,false);
  audience.publish(true,true);
  audience.publish(false,true);
  wait(6000);
  assert.equal(audience.standby,false);
});

test('room recovery reports intent only to the active sharer and cleans up',t=>{
  const {audience,room,join,send,messages} = setup(t);
  const a=join('a'),b=join('b');
  audience.watch('a',false);
  send(b,2);
  send(a,2);
  room.emit(RoomEvent.Reconnected);
  assert.deepEqual(messages,Array(3).fill([0,['a']]));
  audience.watch('b',true);
  assert.deepEqual(messages.at(-1),[1,['b']]);
  audience.dispose();
  assert.equal(room.listenerCount(RoomEvent.DataReceived),0);
});

test('pair audio-only mode keeps sound independent from video demand and replays on probe',t=>{
  const {audience,join,send,messages} = setup(t);
  const peer=join('peer'), interests=[];
  audience.onInterest=(p,v,a)=>interests.push([p.identity,v,a]);
  audience.watch('peer',false,true);
  assert.deepEqual(messages.at(-1),[3,['peer']]);
  audience.publish(true,true);
  send(peer,2);
  assert.deepEqual(messages.at(-1),[3,['peer']]);
  send(peer,3);
  assert.deepEqual(audience.destinations,[]);
  send(peer,0);
  send(peer,1);
  assert.deepEqual(interests,[['peer',false,true],['peer',false,false],['peer',true,true]]);
});
