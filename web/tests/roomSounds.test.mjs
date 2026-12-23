import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

async function loadRoomSounds() {
  const result = await build({
    entryPoints: ['src/utils/roomSounds.ts'],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
  });
  const code = result.outputFiles[0].text;
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  return mod.RoomSounds;
}

test('RoomSounds keeps autoplay-blocked BGM pending gesture unlock instead of failing and refetching', async (t) => {
  const RoomSounds = await loadRoomSounds();
  const notices = [];
  const listeners = new Map();
  let playCalls = 0;
  let shouldBlock = true;
  let createdAudios = 0;

  class FakeAudio {
    constructor() {
      createdAudios++;
      this.loop = false;
      this.volume = 1;
      this.duration = 120;
      this.currentTime = 0;
      this.playbackRate = 1;
      this.readyState = 4;
      this.seeking = false;
      this.paused = true;
      this.oncanplay = null;
      this.onerror = null;
      this.onended = null;
      this._src = '';
    }
    set src(value) {
      this._src = value;
      if (value && this.oncanplay) queueMicrotask(() => this.oncanplay?.());
    }
    get src() {
      return this._src;
    }
    removeAttribute() {
      this._src = '';
    }
    load() {}
    pause() {
      this.paused = true;
    }
    play() {
      playCalls++;
      if (shouldBlock) {
        const err = new Error('Autoplay blocked');
        err.name = 'NotAllowedError';
        return Promise.reject(err);
      }
      this.paused = false;
      return Promise.resolve();
    }
  }

  const prevAudio = globalThis.Audio;
  const prevWindow = globalThis.window;
  globalThis.Audio = FakeAudio;
  globalThis.window = {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type, fn) {
      if (listeners.get(type) === fn) listeners.delete(type);
    },
  };
  t.after(() => {
    globalThis.Audio = prevAudio;
    globalThis.window = prevWindow;
  });

  const sounds = new RoomSounds({
    serverUrl: 'http://localhost:3000',
    token: 'tok',
    key: '',
    lab: false,
    clock: () => 1000,
    notice: (msg) => notices.push(msg),
  });
  t.after(() => sounds.close());
  sounds.volume(0.5);

  const track = {
    soundId: 'bgm1',
    name: 'Test BGM',
    emoji: '🎵',
    url: '/uploads/sounds/builtin_bgm.mp3',
    startedAt: 0,
    isPlaying: true,
    encrypted: false,
  };
  sounds.state(track, 1000);
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(playCalls, 1);
  assert.equal(createdAudios, 1);
  assert.deepEqual(notices, []);
  assert.ok(listeners.has('pointerdown'));

  // Subsequent room:state snapshots with the same track must NOT recreate/refetch.
  sounds.state({ ...track }, 2000);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(createdAudios, 1);
  assert.deepEqual(notices, []);

  // Once user interacts, audio unlocks and plays cleanly.
  shouldBlock = false;
  listeners.get('pointerdown')();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(playCalls, 2);
  assert.equal(listeners.size, 0);
  assert.deepEqual(notices, []);
});
