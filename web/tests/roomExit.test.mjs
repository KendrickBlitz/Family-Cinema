import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { HOST_ENDED, observeRoomExit } from '../src/utils/roomExit.ts';

function setup(t,viewer=true) {
  t.mock.timers.enable({apis:['setTimeout']});
  const socket=new EventEmitter(), events=[];
  const stop=observeRoomExit(socket,viewer,msg=>events.push(msg));
  t.after(stop);
  const present=()=>socket.emit('room:state',{members:[{role:'host'},{role:'viewer'}]});
  const offline=()=>socket.emit('room:members',[{role:'viewer'}]);
  present();
  return {socket,events,stop,present,offline,tick:ms=>t.mock.timers.tick(ms)};
}

test('explicit close takes precedence over disconnect and cancels delayed exit', t=>{
  const {socket,offline,tick,events}=setup(t);
  offline();
  socket.emit('room:closed');
  socket.emit('disconnect','io server disconnect');
  tick(70000);
  assert.deepEqual(events,[HOST_ENDED]);
});
test('short host and viewer disconnects do not end a room',t=>{
  const {socket,offline,tick,present,events}=setup(t);
  offline();tick(59000);present();tick(7000);
  socket.emit('disconnect','transport close');
  tick(59000);present();tick(7000);
  assert.deepEqual(events,[]);
  offline();tick(64000);offline();tick(1000);
  assert.match(events[0],/房主离线/);
});
test('unavailable server times out, while manual exit and old callbacks are ignored',t=>{
  const {socket,events,tick,stop}=setup(t);
  socket.emit('disconnect','io client disconnect');
  tick(70000);assert.equal(events.length,0);
  socket.emit('disconnect','transport close');
  tick(65000);assert.match(events[0],/中断/);
  stop();assert.equal(socket.eventNames().length,0);
});
test('a kick, expired session and server close have distinct reasons',t=>{
  const {socket,events,stop}=setup(t);
  socket.emit('room:kicked',{reason:'移出'});
  socket.emit('disconnect','io server disconnect');
  assert.deepEqual(events,['移出']);
  stop();
  const unsubscribe=observeRoomExit(socket,true,msg=>events.push(msg));
  socket.emit('connect_error',Error('SESSION_EXPIRED_REKNOCK_REQUIRED'));
  assert.match(events[1],/过期/);
  unsubscribe();
  observeRoomExit(socket,true,msg=>events.push(msg))();
  socket.emit('room:closed');assert.equal(events.length,2);
});
test('malformed null or missing members room:state payloads do not throw',t=>{
  const {socket,events}=setup(t);
  assert.doesNotThrow(()=>{
    socket.emit('room:state',null);
    socket.emit('room:state',undefined);
    socket.emit('room:state',{});
  });
  assert.deepEqual(events,[]);
});
