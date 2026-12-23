import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { platformFromRoomUrl, roomFromUrl } from '../src/utils/streamSelection.ts';

test('sameStreamMedia detects stale media snapshots across new roomState object references', async () => {
  const result = await build({
    entryPoints: ['src/hooks/useRoomStreamSelection.ts'],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    plugins: [{
      name: 'stub-react',
      setup(b) {
        b.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: 'export const useEffect=()=>{}, useMemo=f=>f(), useRef=v=>({current:v}), useState=v=>[v,()=>{}];',
        }));
      },
    }],
    write: false,
  });
  const code = result.outputFiles[0].text;
  const { sameStreamMedia } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  const base = {
    streamUrl: 'https://example.com/a.m3u8',
    primaryAudioUrl: '',
    streamTitle: 'Match',
    referer: 'https://example.com/',
    secondaryStream: { streamUrl: 'https://example.com/b.flv', offsetSec: 0, streamTitle: 'Com', referer: '' },
  };
  assert.equal(sameStreamMedia(base, { ...base, members: [] }), true);
  assert.equal(sameStreamMedia(base, { ...base, streamUrl: 'https://example.com/c.m3u8' }), false);
  assert.equal(sameStreamMedia(base, {
    ...base,
    secondaryStream: { ...base.secondaryStream, offsetSec: 2.5 },
  }), false);
});

test('platformFromRoomUrl recognizes bare and m.* hosts across platforms', () => {
  assert.equal(platformFromRoomUrl('https://bilibili.com/video/BV1xx411c7mD'), 'bilibili');
  assert.equal(platformFromRoomUrl('https://m.bilibili.com/video/av12345'), 'bilibili');
  assert.equal(platformFromRoomUrl('https://huya.com/123456'), 'huya');
  assert.equal(platformFromRoomUrl('https://m.huya.com/abc_1'), 'huya');
  assert.equal(platformFromRoomUrl('https://douyu.com/99999'), 'douyu');
  assert.equal(platformFromRoomUrl('https://m.douyu.com/99999'), 'douyu');
  assert.equal(platformFromRoomUrl('https://douyin.com/12345'), 'douyin');
  assert.equal(platformFromRoomUrl('https://youtube.com/watch?v=dQw4w9WgXcQ'), 'youtube');
  assert.equal(platformFromRoomUrl('https://m.youtube.com/watch?v=dQw4w9WgXcQ'), 'youtube');
  assert.equal(platformFromRoomUrl('https://youtu.be/dQw4w9WgXcQ'), 'youtube');
  assert.equal(platformFromRoomUrl('https://twitch.tv/shroud'), 'twitch');
  assert.equal(platformFromRoomUrl('https://m.twitch.tv/shroud'), 'twitch');
  assert.equal(platformFromRoomUrl('https://evil.example.com/123'), undefined);
});

test('roomFromUrl extracts Douyu topic ?rid= parameter', () => {
  assert.deepEqual(roomFromUrl('https://www.douyu.com/topic/lpl2026?rid=123456'), {
    platformKey: 'douyu',
    roomId: '123456',
    originalUrl: 'https://www.douyu.com/topic/lpl2026?rid=123456',
  });
  assert.equal(roomFromUrl('https://m.douyu.com/topic/cs2?rid=654321')?.roomId, '654321');
  assert.equal(roomFromUrl('https://www.douyu.com/topic/cs2?rid=notdigits'), undefined);
});
