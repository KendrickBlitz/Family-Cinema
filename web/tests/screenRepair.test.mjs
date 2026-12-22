import test from 'node:test';
import assert from 'node:assert/strict';
import { ScreenGaps, ScreenHistory } from '../src/utils/screenRepair.ts';

function clock(t) {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:5000});
  t.mock.method(performance,'now',()=>Date.now());
  return ms=>t.mock.timers.tick(ms);
}
function request(stream,id,...indices) {
  const bytes=new Uint8Array(8+indices.length);
  const v=new DataView(bytes.buffer);
  v.setUint32(0,stream);
  v.setUint32(4,id);
  bytes.set(indices,8);
  return bytes;
}
test('repair uses only the original fragments of the current stream and viewer session',t=>{
  const tick=clock(t);
  const cache=new ScreenHistory();
  const packets=[new Uint8Array([7]),new Uint8Array([9])];
  cache.remember(99,13,2,packets,new Set(['B','C']));
  for(const bad of [request(98,13),request(99,14),request(99,13,2),request(99,13,1,1),new Uint8Array(7)]){
    assert.equal(cache.select('B',bad),undefined);
  }
  assert.equal(cache.select('D',request(99,13)),undefined);
  const repair=cache.select('B',request(99,13,1));
  assert.equal(repair.packets.length,1);
  assert.equal(repair.packets[0],packets[1]);
  assert.equal(cache.select('B',request(99,13,1)),undefined);
  tick(245);
  assert.equal(cache.select('C',request(99,13)),undefined);
  cache.remember(100,2,2,packets,new Set(['C']));
  cache.clear(99);
  assert.equal(cache.select('C',request(100,2)).packets,packets);
  cache.clear();
  assert.equal(cache.frames.size,0);
});
test('short network reorder never asks for a repair, only missing parts are accepted',t=>{
  const tick=clock(t);
  const sent=[];
  const gaps=new ScreenGaps(v=>sent.push(v),id=>id===7?[0,3]:[]);
  gaps.seen(9,4);gaps.done(4);
  gaps.seen(9,6);gaps.done(6);
  tick(4);gaps.seen(9,5);gaps.done(5);tick(10);
  assert.equal(sent.length,0);
  gaps.seen(9,7);gaps.seen(9,8);gaps.done(8);
  assert.equal(gaps.accepts(7,0),false);
  tick(8);
  assert.deepEqual(sent,[request(9,7,0,3)]);
  assert(gaps.accepts(7,0));
  assert(!gaps.accepts(7,1));
  gaps.done(7);
  assert(!gaps.accepts(7,3));
  gaps.seen(9,10);gaps.done(10);tick(9);
  assert.deepEqual(sent[1],request(9,9));
  assert(gaps.accepts(9,2));
  tick(160);
  assert(!gaps.accepts(9,2));
  gaps.seen(9,12);gaps.reset();tick(15);
  assert.equal(sent.length,2);
  gaps.seen(55,24000);gaps.done(24000);tick(10);
  assert.equal(sent.length,2);
});
test('repeated repairs are scoped to the affected viewer and bounded in count and bytes',t=>{
  const tick=clock(t);
  const cache=new ScreenHistory();
  const pkt=new Uint8Array(12288);
  const viewers=new Set(['B','C']);
  for(let id=1;id<=11;id++){
    cache.remember(1,id,pkt.length,[pkt],viewers);
    const r=cache.select('B',request(1,id));
    if(id<=10)assert.equal(r.sustained,id>=3);
    else assert.equal(r,undefined);
    tick(21);
  }
  assert(!cache.select('C',request(1,11)).sustained);
  tick(1001);
  cache.remember(1,12,pkt.length*7,Array(7).fill(pkt),viewers);
  assert.equal(cache.select('B',request(1,12)),undefined);
  assert(!cache.select('B',request(1,12,3)).sustained);
  for(let i=13;i<80;i++)cache.remember(1,i,64*pkt.length,Array(64).fill(pkt),viewers);
  assert(cache.bytes<=3*1024*1024);
  assert.equal(cache.select('B',request(1,13,2)),undefined);
});

test('a silent direct route can use the playout clock but a pause cannot poll forever',t=>{
  const tick=clock(t);
  const sent=[];
  const gaps=new ScreenGaps(v=>sent.push(v),()=>[]);
  for(let i=1;i<=20;i++){
    gaps.seen(1,i);gaps.done(i);
    tick(16);gaps.playing(1,i-4);
  }
  assert.equal(sent.length,0);
  for(let i=0;i<12;i++){tick(17);gaps.playing(1,17+i)}
  tick(1);
  assert.deepEqual(sent,[21,22,23,24].map(id=>request(1,id)));
  gaps.reset();
  for(let i=1;i<=20;i++){
    gaps.seen(2,i,false,false);gaps.done(i);tick(16);
  }
  tick(75);gaps.playing(2,20);tick(20);
  assert.equal(sent.length,4);
});

test('isolated lost pictures need four hits in a short window to switch routes',t=>{
  const tick=clock(t);
  const cache=new ScreenHistory();
  for (let i=0;i<4;i++) {
    cache.remember(7,i*4,8,[new Uint8Array(8)],new Set(['B']));
    assert.equal(cache.select('B',request(7,i*4)).sustained,i===3);
    tick(66);
  }
});

test('handover sends only recent original fragments, once, to existing viewers',t=>{
  const tick=clock(t),cache=new ScreenHistory(),out=[];
  for(let i=0;i<8;i++){cache.remember(8,i,16000,[new Uint8Array([i])],new Set(['B']));tick(16)}
  const send=p=>!!out.push(p[0]);
  cache.rescue(7,'B',send);
  cache.rescue(8,'C',send);
  assert.deepEqual(out,[]);
  cache.rescue(8,'B',send);cache.rescue(8,'B',send);
  assert.deepEqual(out,[3,4,5,6,7]);
  tick(1500);cache.rescue(8,'B',send);
  assert.equal(out.length,5);
});
