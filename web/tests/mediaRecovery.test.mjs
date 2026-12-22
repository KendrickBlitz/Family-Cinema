import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {RoomSignal,MediaRecovery,renewMedia} from '../src/utils/mediaRecovery.ts';

function env(t){
  const listeners=new Map(),jobs=new Map();
  let id=0;
  globalThis.window={
    setTimeout(fn,ms){jobs.set(++id,{fn,ms});return id},
    addEventListener(k,fn){listeners.set(k,fn)},
    removeEventListener(k){listeners.delete(k)}
  };
  t.mock.method(globalThis,'clearTimeout',n=>jobs.delete(n));
  t.after(()=>{delete globalThis.window});
  return {jobs,listeners};
}
test('single retry owner, bounded backoff and cancellation on disposal',async t=>{
  const {jobs,listeners}=env(t);
  let attempts=0,connected=false,release;
  const r=new MediaRecovery(async()=>{attempts++;if(attempts===1)await new Promise(resolve=>release=resolve);throw Error('down')},()=>connected,()=>{});
  const first=r.run();r.lost();r.retry();listeners.get('online')();
  assert.equal(attempts,1);
  release();await first;
  assert.equal(jobs.size,1);
  for(let i=0;i<8;i++)await r.run(true);
  assert.equal(jobs.size,1);
  assert([...jobs.values()][0].ms<=30350);
  connected=true;r.success();
  assert.equal(jobs.size,0);
  r.dispose();r.lost();assert.equal(jobs.size,0);assert.equal(listeners.size,0);
});
test('socket signaling ignores stale generations, resumes existing peer, and retires on exit',t=>{
  env(t);
  const socket=new EventEmitter();socket.connected=true;
  const local={identity:'a',sid:'m_'+'a'.repeat(32)},b={identity:'b',sid:'m_'+'b'.repeat(32)};
  const got=[]; const ch=new RoomSignal(socket,'a',()=>{},p=>got.push(p));
  socket.emit('mesh:roster',[local,b]);
  socket.emit('connect');
  socket.emit('mesh:roster',[{...local},{...b}]);
  const data={identity:'b',from:b.sid,to:local.sid,data:'test'};
  socket.emit('mesh:signal',data);assert.equal(got[0],b);
  socket.emit('mesh:roster',[local,{...b,sid:'m_'+'d'.repeat(32)}]);
  socket.emit('mesh:signal',data);assert.equal(got.length,1);
  assert.throws(()=>ch.send(b,'old'));
  ch.dispose();assert.equal(socket.listenerCount('connect'),0);
  assert.equal(socket.listenerCount('mesh:signal'),0);
});
test('renewal keeps trusted room URL and accepts only a matching response',async()=>{
  const socket={connected:true,timeout(){return this},emitWithAck:async()=>({url:'other',token:'new'})};
  assert.equal((await renewMedia(socket,'expected','old')).token,'old');
  socket.emitWithAck=async()=>({url:'expected',token:'new'});
  assert.equal((await renewMedia(socket,'expected','old')).token,'new');
});
