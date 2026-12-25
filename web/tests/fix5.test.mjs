import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {AccountActions} from '../src/utils/accountActions.ts';
import {voiceClip} from '../src/utils/voiceClip.ts';
import {validRoster} from '../src/utils/roomExit.ts';

function replaceGlobal(t,key,value){
  const old=Object.getOwnPropertyDescriptor(globalThis,key);
  Object.defineProperty(globalThis,key,{configurable:true,value});
  t.after(()=>old?Object.defineProperty(globalThis,key,old):delete globalThis[key]);
}

test('interactive account changes queue behind refresh, discard stale work and recover after failures',async()=>{
  const actions=new AccountActions(),calls=[];
  let session=1;
  const run=(name,auto=false)=>actions.enqueue(name,auto,()=>session===1,async()=>{
    calls.push(name);
    if(name==='logout')session++;
    if(name==='error')throw Error('offline');
    return true;
  });
  const tasks=[run('me',true),run('profile'),run('profile'),run('resume',true),run('logout'),run('password')];
  assert(actions.busy);
  assert.deepEqual(await Promise.all(tasks),[true,true,false,false,true,false]);
  assert.deepEqual(calls,['me','profile','logout']);
  assert(!actions.busy);
  session=1;
  await assert.rejects(run('error'),/offline/);
  assert(await run('me'));
});

test('ignore malformed snapshots without discarding valid empty rosters',()=>{
  for(const m of [undefined,null,{},[null],[{role:42}]])assert.equal(validRoster(m),false);
  assert(validRoster([]));assert(validRoster([{role:'host'}]));
});

function microphone(t){
  const m={starts:0,ends:0,delivered:0,errors:0};
  const stream={getTracks:()=>[{stop:()=>m.ends++}]};
  m.ask=async()=>stream;
  replaceGlobal(t,'navigator',{mediaDevices:{getUserMedia:()=>m.ask()}});
  replaceGlobal(t,'window',{setTimeout:fn=>{m.timeout=fn}});
  replaceGlobal(t,'MediaRecorder',class {
    constructor(stream){this.stream=stream;m.last=this}
    start(){this.state='recording';m.starts++}
    stop(){this.state='inactive';this.ondataavailable({data:new Blob([new Uint8Array(220)])})}
  });
  m.clip=voiceClip(v=>m.recording=v,async(blob,current)=>{
    assert.equal(blob.size,220);
    await Promise.resolve();
    if(current())m.delivered++;
  },()=>m.errors++);
  return m;
}
test('late permission results release tracks without starting or disturbing a newer take',async t=>{
  const m=microphone(t),ask=m.ask;
  let resolve;
  m.ask=()=>new Promise(done=>resolve=done);
  const pending=m.clip.start();
  m.clip.finish(true);
  m.ask=ask;
  await m.clip.start();
  resolve(await ask());await pending;
  assert.equal(m.starts,1);assert.equal(m.ends,1);assert(m.recording);
  m.clip.finish(false);
  await m.last.onstop();
  assert.equal(m.ends,2);assert.equal(m.delivered,0);
});
test('five second cap sends once, closing panel during encryption cancels delivery',async t=>{
  const m=microphone(t);
  await m.clip.start();m.timeout();m.clip.finish(true);
  await m.last.onstop();
  assert.equal(m.ends,1);assert.equal(m.delivered,1);
  await m.clip.start();m.clip.finish(true);
  const sending=m.last.onstop();
  m.clip.finish(false);await sending;
  assert.equal(m.delivered,1);
  await m.clip.start();m.last.onerror();
  assert(!m.recording);assert.equal(m.errors,1);
});
test('a blocked sound waits for input, realigns once, expires and never resumes after leaving',async t=>{
  const result=await build({entryPoints:[import.meta.dirname+'/../src/utils/roomSounds.ts'],bundle:true,write:false,format:'esm'});
  const {RoomSounds}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
  const win=Object.assign(new EventTarget(),{setTimeout,setInterval});
  replaceGlobal(t,'window',win);
  let el,plays=0,clock=1000,allow=false;
  replaceGlobal(t,'Audio',class {
    constructor(){el=this;this.duration=2}
    async play(){plays++;if(!allow)throw new DOMException('blocked','NotAllowedError')}
    pause(){}removeAttribute(){}load(){}
  });
  const player=new RoomSounds({serverUrl:'',token:'',key:'',lab:false,clock:()=>clock,notice(){}});
  t.after(()=>player.close());
  player.volume(.5);
  async function trigger(){
    player.effect({url:'/fixture',serverStartTime:clock});
    el.oncanplay();await Promise.resolve();
  }
  await trigger();clock+=500;allow=true;
  win.dispatchEvent(new Event('pointerdown'));win.dispatchEvent(new Event('keydown'));
  assert.equal(plays,2);assert.equal(el.currentTime,.5);
  el.onended();allow=false;await trigger();clock+=3000;
  win.dispatchEvent(new Event('keydown'));assert.equal(plays,3);
  await trigger();player.close();win.dispatchEvent(new Event('keydown'));assert.equal(plays,4);
});
