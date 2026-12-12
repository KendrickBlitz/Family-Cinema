import test from 'node:test';
import assert from 'node:assert/strict';
import { CinemaVideoTexture } from '../src/utils/cinemaVideoTexture.ts';
import { createDanmakuSurface } from '../src/utils/danmakuSurface.ts';
import { danmakuGeometry, defaults } from '../src/utils/danmakuPreferences.ts';
import { videoSampler } from '../src/utils/videoSampler.ts';

test('280 Hz rendering follows new video frames and cancels pending callbacks on source change', () => {
  let token = 0, callback;
  const video = Object.assign(new EventTarget(), {
    currentTime:0, readyState:4,
    requestVideoFrameCallback(fn) { callback = fn; return ++token; },
    cancelVideoFrameCallback(id) { assert.equal(id,token); callback = null; },
  });
  const texture = new CinemaVideoTexture(video);
  for (let i=0;i<280;i++) {
    video.currentTime = i/280;
    if (i%10===0) callback();
    texture.update(i*1000/280);
  }
  assert.equal(texture.version,28);
  video.dispatchEvent(new Event('seeked'));
  texture.update(1000);
  assert.equal(texture.version,29);
  video.currentTime += 0.15;
  texture.update(1150);
  assert.equal(texture.version,30);
  const old = callback;
  texture.dispose();
  old();
  assert.equal(callback,null);
});

test('video without frame callbacks honors paused frames and new media', () => {
  const video = Object.assign(new EventTarget(),{readyState:2,currentTime:0});
  const texture = new CinemaVideoTexture(video);
  texture.update(0); texture.update(500);
  assert.equal(texture.version,1);
  video.currentTime = 1;
  texture.update(510);
  video.dispatchEvent(new Event('loadeddata'));
  texture.update(515);
  assert.equal(texture.version,3);
  texture.dispose();
});

test('moving comments only update vertices, with clipping, size invalidation and slot reuse', t => {
  let paints = 0;
  const pen = { clearRect(){}, strokeText(){paints++;}, fillText(){}, getImageData(){return {data:new Uint8ClampedArray(4)}} };
  globalThis.document = {createElement: () => ({ getContext:()=>pen })};
  t.after(()=>{ delete globalThis.document; });
  const surface = createDanmakuSurface();
  const layout = danmakuGeometry(defaults,720,false);
  const line = {text:'测试',row:0,x:200,color:'#fff',width:70};
  for (let i=0;i<180;i++) {line.x--;surface.draw([line],layout);}
  assert.equal(paints,1);
  const mesh = surface.group.children[0];
  assert.equal(mesh.geometry.drawRange.count,6);
  assert.equal(mesh.material.uniforms.atlas.value.version,1);
  surface.draw([line],{...layout,alpha:.2});
  assert.equal(mesh.material.uniforms.opacity.value,.2);
  assert.equal(paints,1);
  surface.draw([line],danmakuGeometry({...defaults,size:125},720,false));
  assert.equal(paints,2);
  surface.draw([],layout);
  assert.equal(mesh.visible,false);
  for (let n=0;n<100;n++) surface.draw([{...line,x:-n*300,width:100000}],layout);
  assert.equal(surface.group.children.length,1);
  assert(mesh.geometry.drawRange.count<=36);
  for(const x of mesh.geometry.attributes.position.array) assert(Math.abs(x)<=4.801);
  surface.dispose();
  assert.equal(surface.group.children.length,0);
});

test('worker takes one sample at a time and does not deliver to a disposed stage',t=>{
  let sent=0, closed=0, replies=0, worker;
  const env = {VideoFrame:class {},OffscreenCanvas:class {},window:globalThis,Worker:class {
    constructor(){worker=this}
    postMessage(){sent++}
    terminate(){closed++}
  }};
  for(const [k,v] of Object.entries(env)){
    const old=globalThis[k];globalThis[k]=v;
    t.after(()=>{if(old===undefined) delete globalThis[k];else globalThis[k]=old;});
  }
  const sampler = videoSampler(8,4);
  for(let i=0;i<300;i++) sampler.sample([{}],()=>replies++);
  assert.equal(sent,1);
  worker.onmessage({data:[{}]});
  assert.equal(replies,1);
  sampler.sample([{}],()=>replies++);
  sampler.dispose();
  worker.onmessage({data:[{}]});
  assert.equal(replies,1);
  assert.equal(closed,1);
});
