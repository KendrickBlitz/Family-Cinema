import test from 'node:test';
import assert from 'node:assert/strict';
import { apronProfile, bakeScreenTransfer, cols, rows, width, height, layers, vault, vaultScale } from '../src/utils/screenTransport.ts';
import { CanvasTexture, MeshBasicMaterial, SRGBColorSpace, ShaderChunk } from 'three';
import { bindCinemaTexture, CinemaCanvasTexture, CinemaVideoTexture, decodeScreenSRGB } from '../src/utils/cinemaVideoTexture.ts';

const data = bakeScreenTransfer();

test('native screen uses RGBA8 with one shader conversion and switches cleanly to video', () => {
  const material = new MeshBasicMaterial();
  material.defines = { KEEP: 1 };
  const native = new CinemaCanvasTexture({ width: 1920, height: 1080 });
  const video = new CinemaVideoTexture(new EventTarget());
  const hardware = new CanvasTexture({});
  hardware.colorSpace = SRGBColorSpace;
  assert.equal(native.internalFormat, 'RGBA8');
  assert.equal(native.colorSpace, SRGBColorSpace);
  assert.equal(native.generateMipmaps, false);
  assert.equal(decodeScreenSRGB(native), true);
  assert.equal(decodeScreenSRGB(video), true);
  assert.equal(decodeScreenSRGB(hardware), false);
  assert.match(ShaderChunk.map_fragment, /#ifdef DECODE_VIDEO_TEXTURE[\s\S]*sRGBTransferEOTF/);
  for (const texture of [native, video, native, video]) {
    const version = material.version;
    bindCinemaTexture(material, texture);
    assert.equal(material.map, texture);
    assert.equal(material.version, version+1);
    assert.equal(material.defines.KEEP, 1);
    assert.equal('DECODE_VIDEO_TEXTURE' in material.defines, texture === native);
  }
  for (const item of [native,video,hardware,material]) item.dispose();
});
function energy(layer, x, y, accept = () => true) {
  const offset = ((layers.indexOf(layer) * height + y) * width + x) * rows * cols;
  let sum = 0;
  for (let i = 0; i < cols * rows; i++) {
    if (accept(i % cols, Math.floor(i / cols))) sum += (data[offset + i] / 255) ** 2 / 16;
  }
  return sum;
}

test('screen transport is bounded and left/right symmetric, with directional spill', () => {
  assert.equal(data.length, layers.length * width * height * cols * rows);
  for (const layer of layers) for (let x=0; x<width; x++) for (let y=0; y<height; y++) {
    assert(energy(layer, x, y) <= 1);
  }
  const left = x => x < cols/2;
  const right = x => !left(x);
  assert(Math.abs(energy('left',2,6,left) - energy('right',2,6,right)) < 1e-5);
  assert(energy('left',2,6,left) > 4 * energy('right',2,6,left));
  assert(energy('left',2,10,(_,y) => y>4) > energy('left',2,10,(_,y) => y<4));
});

test('roof spill follows the raked shell and mirrors across both shoulders',()=>{
  assert(vaultScale(6)>vaultScale(-8));
  for(const layer of ['ceiling','floor']){
    for(let i=0;i<width/2;i++)for(let j=1;j<height;j++){
      const left=energy(layer,i,j,x=>x<cols/2);
      const right=energy(layer,width-1-i,j,x=>x>=cols/2);
      assert(Math.abs(left-right)<1e-5);
    }
  }
  assert(energy('ceiling',2,3)>energy('ceiling',2,10));
});

test('apron meets the front row flush and stays below the curtain',()=>{
  assert.equal(apronProfile(-2.875).y,vault.base);
  assert.equal(apronProfile(-2.875).slope,0);
  assert(apronProfile(-8.56).y<3.14-5.95/2);
  for(let z=-8.5;z< -3;z+=.25){
    const derivative=(apronProfile(z+.001).y-apronProfile(z-.001).y)/.002;
    assert(Math.abs(derivative+apronProfile(z).slope)<1e-6);
  }
});

test('front seats receive more light and the carpet behind seats is shadowed', () => {
  assert(energy('audience',9,1) > 2 * energy('audience',9,10));
  assert(energy('aisle',9,10) < .3 * energy('aisle',2,10));
});

test('light capture and screen render share one upload even without frame callbacks', () => {
  const video = Object.assign(new EventTarget(), { currentTime:0, readyState:4, srcObject:{}, paused:false });
  const texture = new CinemaVideoTexture(video);
  for (let i=1; i<=60; i++) {
    texture.prepareFrame(i*1000/60);
    texture.update();
    texture.update();
    assert.equal(texture.version,i);
  }
  texture.dispose();
});
