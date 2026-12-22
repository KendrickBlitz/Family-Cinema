import { test } from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { Texture } from 'three';
import { PictureBudget, keepNative, rtxSize } from '../src/utils/pictureBudget.ts';
import { options, pictureAllowed, presets, readPicture } from '../src/utils/picture.ts';

const resolver = registerHooks({
  resolve(id,ctx,next) {
    return next(['./pictureBudget','../hooks/useRtxStatus','./cinemaVideoTexture','./textureTransport'].includes(id)?id+'.ts':id,ctx);
  }
});
const { RtxPass } = await import('../src/utils/rtxPass.ts');
resolver.deregister();

test('RTX is opt in, protected by default, and respects the existing four bypasses', () => {
  assert.equal(readPicture({}).mode,'original');
  const p=readPicture({mode:'rtx'});
  assert.equal(p.protect,true);
  assert.deepEqual(options(p),presets.balanced);
  assert.equal(readPicture({...p,protect:false}).protect,false);
  for(let i=0;i<4;i++) assert.equal(pictureAllowed(p,...[0,1,2,3].map(x=>x===i)),false);
});

test('native-size, downsample, portrait, oversized and marginal zoom cases', () => {
  assert.ok(keepNative(1920,1080,1920,1080));
  assert.ok(keepNative(1920,1080,2000,1200));
  assert.ok(keepNative(1920,1080,1366,768));
  assert.ok(!keepNative(960,540,1920,1080));
  assert.deepEqual(rtxSize(960,540,3840,2160),[1920,1080]);
  assert.deepEqual(rtxSize(1920,1080,3840,2160),[2560,1440]);
  assert.deepEqual(rtxSize(720,1280,1080,1920),[1080,1920]);
  assert.equal(rtxSize(3840,2160,7680,4320),null);
  assert.equal(rtxSize(0,1080,1920,1080),null);
});

test('sustained overload steps down and good windows recover without rapid switching', () => {
  const budget=new PictureBudget();
  const run=(n,cost,misses=0,protect=true)=>{
    for(let i=0;i<n;i++)budget.observe(cost,20,misses,protect);
  };
  run(5,120);
  assert.equal(budget.level,3);
  run(50,19);
  assert.equal(budget.level,2);
  run(705,5);
  assert.equal(budget.level,2);
  run(50,5);
  assert.equal(budget.level,3);
  run(165,5,1);
  assert.equal(budget.level,0);
  const manual=new PictureBudget();
  for(let i=0;i<165;i++)manual.observe(40,20,0,false);
  assert.equal(manual.level,0);
});

test('one GPU request in flight, paused frame reuse, stale session rejection and cleanup',async t=>{
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const calls=[];
  class Video {
    currentSrc='blob:one';
    seeking=false;
  }
  const fake={
    HTMLVideoElement: Video,
    VideoFrame:class {
      visibleRect={width:160,height:144};
      async copyTo(){}
      close(){}
    },
    window:{syncstageDesktop:{openRtxVideo:([w,h,x,y],engine)=>{
      const s={
        engine,ready:Promise.resolve(new ArrayBuffer(4*(w*h+x*y))),
        count:0,closed:false,
        frame(){this.count++;return new Promise(ok=>{this.ok=ok})},
        close(){this.closed=true}
      };
      calls.push(s);return s;
    }}}
  };
  for (const [key,value] of Object.entries(fake)) {
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{if(previous)Object.defineProperty(globalThis,key,previous);else delete globalThis[key];});
  }
  const pass=new RtxPass();
  const input=new Texture(new Video());
  const draw=(width=320)=>pass.draw(input,160,144,width,288,true,performance.now());
  assert.equal(draw(160),'native');
  assert.equal(calls.length,0);
  assert.equal(draw(),null);
  await tick();
  draw();await tick();
  for(let i=0;i<100;i++)draw();
  assert.equal(calls[0].count,1);
  input.image.currentSrc='blob:two';
  draw();
  assert.ok(calls[0].closed);
  calls[0].ok();
  await tick();
  assert.equal(draw(),null);
  await tick();
  calls[1].ok();await tick();
  const enhanced=draw();
  assert.equal(enhanced.map.image.width,320);
  for(let i=0;i<100;i++)assert.equal(draw(),enhanced);
  assert.equal(calls[1].count,1);
  input.needsUpdate=true;
  draw();await tick();
  assert.equal(calls[1].count,2);
  pass.release();
  calls[1].ok();await tick();
  assert.ok(calls[1].closed);
  assert.equal(calls[1].engine,'rtx');
  const gaming=new RtxPass('gaming');
  const prefs=readPicture({mode:'gaming'});
  assert.equal(prefs.mode,'gaming');
  assert.deepEqual(options(prefs),presets.balanced);
  gaming.draw(input,160,144,320,288,true,performance.now());
  assert.equal(calls.length,2);
  gaming.release();
  window.syncstageDesktop.videoEngines=async()=>({});
  const available=new RtxPass('gaming');
  available.draw(input,160,144,320,288,true,performance.now());
  await tick();
  assert.equal(calls[2].engine,'gaming');
  available.release();
  delete window.syncstageDesktop.openRtxVideo;
  assert.equal(draw(),null);
  pass.release();
});

test('severe missed deadlines immediately reduce quality and bypass after nine misses', () => {
  const guard=new PictureBudget();
  for(let group=1;group<=3;group++) {
    for(let i=0;i<3;i++)guard.observe(55,33,1,true);
    assert.equal(guard.level,3-group);
  }
});

test('texture stream owns one frame, falls back on bad color, and skips HDR',async t=>{
  const tick=()=>new Promise(r=>setImmediate(r));
  const sessions=[],frames=[];
  let transfer='bt709';
  class Source {}
  const fake={
    HTMLVideoElement:Source,
    VideoFrame:class {
      visibleRect={width:160,height:144};
      colorSpace={transfer};
      close(){}
      async copyTo(){}
    },
    window:{syncstageDesktop:{openRtxVideo:([w,h,x,y],engine,texture)=>{
      const s={texture,closed:false,ready:Promise.resolve(texture?null:new ArrayBuffer((w*h+x*y)*4)),
        async frame(){},close(){this.closed=true},
        async exchange(){
          const frame={displayWidth:x,displayHeight:y,format:'NV12',close(){this.closed=true},
            colorSpace:{matrix:frames.length===2?'bt709':'smpte170m',fullRange:false,transfer:'smpte170m'}};
          frames.push(frame);return frame;
        }};
      sessions.push(s);return s;
    }}}
  };
  for(const [key,value] of Object.entries(fake)){
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{if(previous)Object.defineProperty(globalThis,key,previous);else delete globalThis[key]});
  }
  const pass=new RtxPass(),input=new Texture(new Source());
  const draw=()=>pass.draw(input,160,144,320,288,true,performance.now());
  draw();await tick();draw();await tick();
  assert.equal(draw().map.image,frames[0]);
  input.needsUpdate=true;draw();await tick();
  assert.ok(frames[0].closed);
  assert.equal(draw().map.image,frames[1]);
  input.needsUpdate=true;draw();await tick();
  assert.ok(frames[1].closed&&frames[2].closed&&sessions[0].closed);
  assert.equal(pass.transport,'rgba');
  draw();await tick();assert.equal(draw().map.image.width,320);
  pass.release();
  transfer='pq';
  draw();await tick();draw();await tick();
  assert.equal(draw(),'native');assert.equal(frames.length,3);
  pass.release();
});
