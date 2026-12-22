import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { Texture } from 'three';
import { CinemaVideoTexture } from '../src/utils/cinemaVideoTexture.ts';
import { pictureAllowed, pictureSize, options, readPicture, presets } from '../src/utils/picture.ts';

const resolver = registerHooks({
  resolve(id, ctx, next) { return next(id === './picture' ? './picture.ts' : id, ctx); }
});
const { createPicturePass } = await import('../src/utils/picturePass.ts');
resolver.deregister();

test('picture defaults, invalid storage, custom values and preset isolation', () => {
  for (const mode of [undefined, 'toString', '__proto__', ['custom'], 'bad']) {
    assert.equal(options(readPicture({mode})), presets.original);
  }
  const smart=readPicture({mode:'smart',smartRtx:false});
  assert.equal(smart.smartRtx,false);
  assert.equal(options(smart),presets.smart);
  assert.equal(readPicture(null).mode,'original');
  const manual = readPicture({mode:'custom', custom:{sharpness:198, noise:-1, deband:NaN, scale:false}});
  assert.deepEqual(options(manual), {sharpness:100, noise:0, deband:22, scale:false});
  assert.equal(options({...manual, mode:'detail'}), presets.detail);
  assert.equal(options(manual).sharpness, 100);
});

test('original, sharing, low load, hidden and standby bypass processing', () => {
  const can = (p, ...flags) => pictureAllowed(readPicture(p), ...flags);
  assert.equal(can(null), false);
  assert.equal(can({mode:'custom', custom:presets.original}), false);
  for (const mode of ['quality','gaming','rtx','smart','detail','balanced','custom']) {
    assert.equal(can({mode}), true);
    for (let i=0; i<4; i++) assert.equal(can({mode}, ...[0,1,2,3].map(x=>x===i)), false);
  }
});

test('scale uses aspect fit, at most 2x and a bounded render target', () => {
  assert.deepEqual(pictureSize(640,360,3840,2160,true,8192), [1280,720]);
  assert.deepEqual(pictureSize(1920,1080,1280,800,true,8192), [1280,720]);
  assert.deepEqual(pictureSize(1920,1080,1280,800,false,8192), [1920,1080]);
  assert.deepEqual(pictureSize(3840,2160,7680,4320,true,8192), [2560,1440]);
  assert.deepEqual(pictureSize(540,960,1920,1080,true,1024), [576,1024]);
});

test('smart filter starts only one compile, keeps the previous target and waits for readiness', async()=>{
  const prior={};
  let bound=prior, calls=0, complete;
  const renderer={
    getRenderTarget:()=>bound, setRenderTarget:target=>{bound=target},
    compileAsync(){
      assert.equal(bound.width,1);
      calls++;
      return new Promise(resolve=>{complete=resolve});
    }
  };
  const pass=createPicturePass(renderer);
  assert.equal(pass.prepare(),false);
  assert.equal(bound,prior);
  assert.equal(pass.prepare(),false);
  assert.equal(calls,1);
  assert.equal(pass.held(),null);
  complete();
  await Promise.resolve();
  assert.equal(pass.prepare(),true);
  pass.dispose();
  renderer.compileAsync=async()=>{throw Error('lost')};
  const failed=createPicturePass(renderer);
  assert.equal(failed.prepare(),false);
  await Promise.resolve();
  assert.throws(()=>failed.prepare(),/unavailable/);
  assert.equal(bound,prior);
  failed.dispose();
});

test('filter runs once per frame and invalidates on crop, resize, preset or source change', () => {
  let calls=0, bound=null, bounds;
  const renderer = {
    capabilities:{maxTextureSize:8192}, domElement:{width:1920,height:1080},
    getRenderTarget:()=>bound, setRenderTarget:target=>{bound=target},
    render(scene) {
      assert.ok(bound);
      bounds = scene.children[0].material.uniforms.bounds.value.toArray();
      calls++;
    }
  };
  const pass=createPicturePass(renderer);
  const texture=new Texture();
  const draw=(input=texture,prefs=presets.detail)=>pass.draw(input,960,540,prefs);
  const screen=draw();
  for(let i=0;i<100;i++) assert.equal(draw(), screen);
  assert.equal(calls,1);
  texture.needsUpdate=true;
  draw();
  assert.equal(calls,2);
  texture.offset.x=.15; texture.repeat.x=.75;
  draw();draw();
  assert.equal(calls,3);
  assert.ok(bounds[0]>.15 && bounds[2]<.9);
  assert.ok(screen.map.offset.equals(texture.offset) && screen.map.repeat.equals(texture.repeat));
  renderer.domElement.width=1280;
  draw();draw();
  assert.equal(calls,4);
  draw(texture,presets.balanced);
  const next=new Texture();
  next.needsUpdate=true;
  draw(next,presets.balanced);
  assert.equal(calls,6);
  assert.equal(pass.held(),screen);
  assert.equal(bound,null);
  pass.release();
  assert.equal(pass.held(),null);
  assert.equal(screen.map,null);
  renderer.render=()=>{throw Error('render failed')};
  assert.throws(()=>draw(),/render failed/);
  assert.equal(bound,null);
  pass.dispose();
});

test('duplicate presentation callbacks do not reupload and skipped frames coalesce', () => {
  let cb;
  const video=Object.assign(new EventTarget(), {
    readyState:4, currentTime:0, requestVideoFrameCallback(fn){cb=fn;return 1;}
  });
  const t=new CinemaVideoTexture(video);
  cb(1,{presentedFrames:5});
  t.prepareFrame(2);
  const start=t.version;
  video.currentTime=.001;
  cb(4,{presentedFrames:5});
  t.prepareFrame(5);
  assert.equal(t.version,start);
  cb(20,{presentedFrames:6});
  cb(37,{presentedFrames:7});
  t.prepareFrame(38);
  assert.equal(t.version,start+1);
  video.dispatchEvent(new Event('emptied'));
  t.prepareFrame(39);
  assert.equal(t.version,start+2);
  t.dispose();
});

test('without callbacks use actual frames, not the advancing playback clock', () => {
  let totalVideoFrames=10;
  const video=Object.assign(new EventTarget(), {
    readyState:4,currentTime:0,
    getVideoPlaybackQuality(){return {totalVideoFrames,droppedVideoFrames:1};}
  });
  const t=new CinemaVideoTexture(video);
  t.prepareFrame(0);
  video.currentTime=.01;
  t.prepareFrame(10);
  const prev=t.version;
  video.currentTime=.02;
  t.prepareFrame(20);
  assert.equal(t.version,prev);
  totalVideoFrames++;
  video.currentTime=.03;
  t.prepareFrame(30);
  assert.equal(t.version,prev+1);
  t.dispose();
});


test('screen filter preserves sRGB, clips to crop and leaves the close-up shader untouched', async () => {
  const { ShaderLib }=await import('three');
  const renderer={
    capabilities:{maxTextureSize:8192},domElement:{width:1920,height:1080},
    getRenderTarget:()=>null,setRenderTarget(){},render(){}
  };
  const pass=createPicturePass(renderer);
  const texture=new Texture();
  texture.repeat.set(.5,.8);
  texture.offset.set(.1,.1);
  const far=pass.draw(texture,1920,1080,presets.balanced,{width:1020,height:575});
  const shader={uniforms:{},fragmentShader:ShaderLib.basic.fragmentShader};
  far.onBeforeCompile(shader,renderer);
  assert.ok(shader.fragmentShader.includes('screenSample( map, vMapUv )'));
  assert.ok(shader.fragmentShader.includes('sRGBTransferEOTF( sampledDiffuseColor )'));
  assert.ok(!shader.fragmentShader.includes('\\n'));
  const bounds=shader.uniforms.cinemaBounds.value;
  assert.ok(bounds.x>.1 && bounds.z<.6 && bounds.w<.9);
  const close=pass.draw(texture,1920,1080,presets.balanced,{width:1760,height:990});
  assert.notEqual(close,far);
  assert.equal(close.map,far.map);
  const custom=pass.draw(texture,1920,1080,{...presets.balanced,scale:false},{width:600,height:337});
  assert.equal(custom,close);
  pass.dispose();
});
