import test from 'node:test';
import assert from 'node:assert/strict';
import { CinemaVideoTexture } from '../src/utils/cinemaVideoTexture.ts';

function player() {
  const video = Object.assign(new EventTarget(), {
    currentTime: 2, currentSrc: 'blob:film1', readyState: 4, paused: false,
    seeking: false, srcObject: null, error: null,
    getAttribute(name) { return name === 'src' ? this.currentSrc : null; },
  });
  const texture = new CinemaVideoTexture(video);
  return { video, texture };
}

test('pause/seek keeps the uploaded picture until the new frame is ready', () => {
  const { video, texture } = player();
  texture.prepareFrame(10);
  video.paused = true;
  video.seeking = true;
  video.readyState = 1;
  assert.equal(texture.canHoldFrame(), false, 'no GPU upload yet');
  texture.onUpdate();
  const version = texture.version;
  assert.equal(texture.canHoldFrame(), true);
  texture.update();
  assert.equal(texture.version, version);
  video.readyState = 4;
  video.seeking = false;
  video.dispatchEvent(new Event('seeked'));
  texture.prepareFrame(40);
  assert.equal(texture.version, version + 1);
  texture.dispose();
});

test('a held picture does not leak through a source change, stop, error or screen share', () => {
  const { video, texture } = player();
  texture.prepareFrame(10);
  texture.onUpdate();
  video.paused = true;
  video.readyState = 1;
  video.srcObject = {};
  assert.equal(texture.canHoldFrame(), false);
  video.srcObject = null;
  video.error = {};
  assert.equal(texture.canHoldFrame(), false);
  video.error = null;
  video.currentSrc = 'blob:film2';
  assert.equal(texture.canHoldFrame(), false);
  video.currentSrc = '';
  video.dispatchEvent(new Event('emptied'));
  video.currentSrc = 'blob:film1';
  assert.equal(texture.canHoldFrame(), false);
  texture.dispose();
});

test('a remux restart can reuse a frame only from the same NAS movie', () => {
  const { video, texture } = player();
  texture.prepareFrame(10, 'movie-1');
  texture.onUpdate();
  video.readyState = 0;
  video.dispatchEvent(new Event('emptied'));
  video.currentSrc = 'blob:remux';
  assert.equal(texture.canHoldFrame('movie-1'), true);
  assert.equal(texture.canHoldFrame('movie-2'), false);
  assert.equal(texture.canHoldFrame(), false);
  video.currentSrc = '';
  assert.equal(texture.canHoldFrame('movie-1'), false);
  texture.dispose();
});
