import test from 'node:test';
import assert from 'node:assert/strict';
import { bakeScreenTransfer, cols, rows, width, height, layers } from '../src/utils/screenTransport.ts';
import { CinemaVideoTexture } from '../src/utils/cinemaVideoTexture.ts';

const data = bakeScreenTransfer();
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
