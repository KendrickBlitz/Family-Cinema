import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {setImmediate as drain} from 'node:timers/promises';
import {combinedSize,overlayWhite,roomExposureFor} from '../src/utils/hdrOutput.ts';

const resolver=registerHooks({
  resolve(id,ctx,next){
    return next(ctx.parentURL?.includes('/web/src/')&&/^\.{1,2}\/[^.]+$/.test(id)?id+'.ts':id,ctx);
  }
});
const {HdrCinema}=await import('../src/utils/hdrCinema.ts');
resolver.deregister();

const panel={device:'A',active:true,white:480,peak:507.6,bits:10};
test('desktop reference white cancels once in linear light, without a black offset',()=>{
  for(const white of [80,100,160,203,240,480,600]){
    const gain=roomExposureFor({...panel,white});
    for(const value of [0,.0015,.01,.18,.5,1])
      assert.ok(Math.abs(value*gain*white-value*80)<1e-10);
  }
  for(const white of [null,undefined,0,60,NaN,Infinity,601])
    assert.equal(roomExposureFor({...panel,white}),1);
  assert.equal(roomExposureFor({...panel,active:false}),1);
  assert.equal(roomExposureFor(null),1);
});

test('room follows the active Windows monitor while idle and rejects stale replies',async t=>{
  const pending=[];
  globalThis.window=Object.assign(new EventTarget(),{
    syncstageDesktop:{viewerDisplay:()=>new Promise(resolve=>pending.push(resolve))}
  });
  globalThis.matchMedia=()=>Object.assign(new EventTarget(),{matches:false});
  const room=new HdrCinema({});
  t.after(()=>{room.dispose();delete globalThis.window;delete globalThis.matchMedia});
  const idle=now=>room.update(now,null,null,null,null,undefined,false);
  const moved=()=>window.dispatchEvent(new Event('syncstage-display'));
  const reply=async display=>{pending.shift()(display);await drain()};
  room.reset();
  await reply(panel);
  assert.equal(room.roomExposure,1/6);
  const now=performance.now();
  for(let i=0;i<120;i++)idle(now+i*16);
  assert.equal(pending.length,0);
  idle(now+3600);
  await reply({...panel,white:160});
  assert.equal(room.roomExposure,.5);
  moved();moved();
  await reply(panel);
  assert.equal(room.roomExposure,.5);
  idle(now+3700);
  await reply({...panel,device:'B',active:false,white:80});
  assert.equal(room.roomExposure,1);
  moved();
  await reply(panel);
  assert.equal(room.roomExposure,1/6);
});

test('UI compensates the 480 nit desktop without boosting darker displays',()=>{
  const encoded=overlayWhite(panel);
  assert.ok(Math.abs(((encoded+.055)/1.055)**2.4*480-140)<1e-6);
  for(const white of [0,80,140,null,NaN,Infinity])assert.equal(overlayWhite({...panel,white}),1);
  assert.equal(overlayWhite({...panel,windowsHdr:false}),1);
});
test('joint RTX limits upload size and does not downscale or stretch sources',()=>{
  assert.deepEqual(combinedSize(1280,720,1.5),[1920,1080]);
  assert.deepEqual(combinedSize(1280,720,1.2),[1600,900]);
  for(const size of [[1281,720,2],[1280,720,1.05],[1920,1080,1.4],[2560,1440,2]])
    assert.equal(combinedSize(...size),undefined);
});
