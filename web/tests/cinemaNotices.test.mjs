import test from 'node:test';
import assert from 'node:assert/strict';
import {CinemaNotices,knockChanges,loadNoticePreferences,saveNoticePreferences} from '../src/utils/cinemaNotices.ts';

function room(t){
  t.mock.timers.enable({apis:['setTimeout']});
  let now=0,rings=0;
  const store=new CinemaNotices({play:()=>rings++,stop(){}},()=>now);
  store.configure(true,true);
  store.focus(true);
  const tick=ms=>{now+=ms;t.mock.timers.tick(ms)};
  t.after(()=>store.reset());
  return {store,tick,rings:()=>rings};
}

test('empty first snapshot, first guest, replacements, duplicates and reconnect',()=>{
  const changes=knockChanges();
  assert(!changes([]));
  assert(changes(['one']));
  assert(!changes(['one','one']));
  assert(changes(['two']));
  assert(changes(['two','three']));
  assert(!changes(['three','two']));
  assert(!changes(['two']));
  const reconnect=knockChanges();
  assert(!reconnect(['two']));
  assert(reconnect(['three']));
});

test('knock preempts an anonymous message, batches updates and withdraws without replay',t=>{
  const {store,tick,rings}=room(t);
  store.message(true,true,store.ticket());
  assert.deepEqual(store.snapshot(),{kind:'message',count:0,serial:1});
  store.knocks(2,true);
  store.message(true,true,store.ticket());
  assert.deepEqual(store.snapshot(),{kind:'knock',count:2,serial:2});
  tick(800);store.knocks(3,true);
  assert.equal(store.snapshot().serial,2);
  store.knocks(1,false);
  assert.equal(store.snapshot().count,1);
  store.knocks(0,false);
  assert.equal(store.snapshot(),undefined);
  tick(5000);assert.equal(store.snapshot(),undefined);
  assert.equal(rings(),1);
});
test('a burst lasts at most six seconds, sound is limited to once in ten seconds',t=>{
  const {store,tick,rings}=room(t);
  store.knocks(1,true);
  tick(2800);store.knocks(2,true);
  tick(2800);store.knocks(3,true);
  tick(399);assert(store.snapshot());
  tick(1);assert.equal(store.snapshot(),undefined);
  tick(3000);store.knocks(4,true);
  assert.equal(rings(),1);
  tick(1000);store.knocks(5,true);
  assert.equal(rings(),2);
  tick(4000);assert.equal(store.snapshot(),undefined);
  store.configure(true,false);
  tick(10000);store.knocks(6,true);
  assert.equal(rings(),2);assert.equal(store.snapshot().count,6);
});
test('quiet, already read, stale requests and repeated replies never create new banners',t=>{
  const {store,tick}=room(t);
  const ticket=store.ticket();
  store.message(false,true,ticket);
  store.message(true,false,ticket);
  store.message(true,true);
  assert.equal(store.snapshot(),undefined);
  store.message(true,true,ticket);tick(2499);assert(store.snapshot());
  tick(1);assert.equal(store.snapshot(),undefined);
  store.message(true,true,ticket);
  store.message(false,false,ticket);
  assert.equal(store.snapshot(),undefined);
  store.reset();store.message(true,true,ticket);
  assert.equal(store.snapshot(),undefined);
});
test('privacy and focus transitions discard pending notifications and in-flight results',t=>{
  const {store,rings}=room(t);
  for(const toggle of [v=>store.configure(v,true),v=>store.focus(v)]){
    const ticket=store.ticket();
    store.message(true,true,ticket);
    assert(store.snapshot());
    toggle(false);
    assert.equal(store.ticket(),undefined);
    store.knocks(1,true);
    assert.equal(store.snapshot(),undefined);
    toggle(true);
    store.message(true,true,ticket);
    store.knocks(1,false);
    assert.equal(store.snapshot(),undefined);
  }
  assert.equal(rings(),0);
});
test('preferences stay local and do not require persistent storage',t=>{
  assert.deepEqual(loadNoticePreferences(),{privateMode:false,bell:true});
  let value='';
  const old=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:()=>value,setItem:(_,text)=>{value=text}
  }});
  t.after(()=>old?Object.defineProperty(globalThis,'localStorage',old):delete globalThis.localStorage);
  saveNoticePreferences({privateMode:true,bell:false});
  assert.deepEqual(loadNoticePreferences(),{privateMode:true,bell:false});
  value='invalid';
  assert.doesNotThrow(()=>loadNoticePreferences());
});
