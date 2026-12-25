import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createVoiceOutput,setVoiceOutput} from '../src/utils/voiceOutput.ts';

function fixture(t,{rejectClock=false}={}){
  const calls=[],errors=[],clocks=[];
  const track={stopped:false,stop(){this.stopped=true}};
  const element={
    paused:true,style:{},removed:false,
    async setSinkId(device){calls.push(device)},
    async play(){this.paused=false},
    pause(){this.paused=true},
    remove(){this.removed=true},
  };
  class Context{
    state='suspended';
    constructor(options){
      clocks.push(options);
      if(options&&rejectClock)throw new TypeError('unsupported sink');
    }
    setSinkId(){}
    createMediaStreamDestination(){return {stream:{getTracks:()=>[track]}}}
    async resume(){this.state='running'}
    async close(){this.state='closed'}
  }
  const doc={createElement(tag){assert.equal(tag,'audio');return element},
    body:{appendChild(node){assert.equal(node,element)}}};
  for(const [key,value] of Object.entries({AudioContext:Context,document:doc})){
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>previous?Object.defineProperty(globalThis,key,previous):delete globalThis[key]);
  }
  return {element,track,calls,errors,clocks,create:id=>createVoiceOutput(id,m=>errors.push(m))};
}

test('default voice output uses one media element without re-selecting the default sink',async t=>{
  const {create,element,track,calls,clocks}=fixture(t);
  const out=create('');
  assert.equal(clocks.length,1);
  assert.equal(clocks[0].sinkId.type,'none');
  assert.equal(out.destination.stream,element.srcObject);
  assert.equal(element.paused,false);
  out.ctx.state='suspended';
  element.pause();
  out.resume();
  assert.equal(out.ctx.state,'running');
  assert.equal(element.paused,false);
  assert.deepEqual(calls,[]);
  await out.select('headset');
  await out.select('headset');
  await out.select('');
  assert.deepEqual(calls,['headset','headset','']);
  out.dispose();
  out.dispose();
  out.resume();
  assert.ok(track.stopped&&element.paused&&element.removed&&!element.srcObject);
  assert.equal(out.ctx.state,'closed');
});

test('initial custom device is selected before playing and unavailable output falls back',async t=>{
  const {create,element,calls,errors,clocks}=fixture(t,{rejectClock:true});
  const done=Promise.withResolvers();
  element.setSinkId=async id=>{
    calls.push(id);
    if(id==='missing')throw Error('device unplugged');
  };
  const play=element.play;
  element.play=function(){done.resolve();return play.call(this)};
  const out=create('missing');
  out.resume();
  assert.equal(element.paused,true);
  await done.promise;
  assert.deepEqual(clocks.map(Boolean),[true,false]);
  assert.deepEqual(calls,['missing','']);
  assert.match(errors.at(-1),/系统默认/);
  await out.select('working');
  assert.equal(errors.at(-1),'');
  out.dispose();
});

test('rapid output changes and disconnect ignore stale results, including rejected requests',async t=>{
  const {create,element,calls,errors}=fixture(t);
  const pending=Promise.withResolvers();
  element.setSinkId=id=>{calls.push(id);return id==='old'?pending.promise:Promise.resolve()};
  const out=create('old');
  await Promise.resolve();
  void out.select('intermediate');
  const final=out.select('latest');
  pending.reject(Error('unplugged'));
  await final;
  assert.deepEqual(calls,['old','latest']);
  assert.deepEqual(errors,['']);
  const late=Promise.withResolvers();
  element.setSinkId=()=>late.promise;
  const change=out.select('delayed');
  await Promise.resolve();
  out.dispose();
  late.reject(Error('stale'));
  await change;
  assert.deepEqual(errors,['']);
  assert.ok(element.paused&&element.removed);
});

test('default playback remains available without output selection support',async()=>{
  await setVoiceOutput({},'');
  await assert.rejects(setVoiceOutput({},'external'),/无法指定/);
});
