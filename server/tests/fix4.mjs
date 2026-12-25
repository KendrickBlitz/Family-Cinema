import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import Fastify from 'fastify';
import {NasLibraryManager} from '../dist/nasLibrary.js';
import {resolveStreamUrl} from '../dist/streamResolver.js';
import {execFileSync} from 'node:child_process';

test('NAS maps the selected audio track and respects a seek when remuxing',
  {skip:process.env.SS_TEST_FFMPEG !== '1', timeout:20000}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cinema-nas-'));
  const app = Fastify();
  t.after(async () => {
    await app.close();
    rmSync(dir, {recursive:true,force:true,maxRetries:5});
  });
  // Two silent tracks of different lengths let us check the actual mapped output.
  const path = join(dir, 'tracks.mp4');
  execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','color=s=128x128:r=10:d=3',
    '-f','s16le','-ar','48000','-ac','1','-i','pipe:0',
    '-map','0:v','-map','1:a','-map','1:a','-filter:a:0','atrim=duration=0.25',
    '-c:v','mpeg4','-g','5','-c:a','aac',path], {input:Buffer.alloc(3*48000*2), timeout:6000});
  const library = new NasLibraryManager(dir,'fixture');
  const info = await library.probeMedia('tracks.mp4');
  assert.equal(info.audioTracks.length,2);
  const ticket = library.issueActiveMovieTicket(info,1);
  app.get('/movie', async (req, reply) => library.streamMovie({
    req, reply, ticket, wanProfile:'original', isLanClient:true, startSec:Number(req.query.start)
  }));
  for (const start of [0,1]) {
    const res = await app.inject({url:'/movie?start='+start, headers:{range:'bytes=0-100'}});
    assert.equal(res.statusCode,200);
    const result = execFileSync('ffprobe', ['-v','error','-count_packets','-show_streams','-of','json','pipe:0'],
      {input:res.rawPayload,timeout:5000});
    const streams = JSON.parse(result).streams;
    assert.deepEqual(streams.map(s => s.codec_type), ['video','audio']);
    const seconds = Number(streams[1].nb_read_packets) * 1024 / Number(streams[1].sample_rate);
    assert.ok(Math.abs(seconds-(3-start)) < 0.2, `start ${start}, actual audio ${seconds}`);
  }
});

test('nasLibrary direct Range handles suffix, invalid, out-of-bounds, and 0-byte files', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nas-range-'));
  const app = Fastify();
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  writeFileSync(join(dir, 'sample.mp4'), '0123456789');
  writeFileSync(join(dir, 'empty.mp4'), '');
  const mgr = new NasLibraryManager(dir, 'test-secret');
  const sampleTicket = mgr.issueActiveMovieTicket({
    relPath: 'sample.mp4',
    filename: 'sample.mp4',
    sizeBytes: 10,
    durationSec: 10,
    videoCodec: 'h264',
    audioTracks: [{ index: 0, codec: 'aac' }],
    embeddedSubCount: 0,
    externalSubRelPath: null,
    needsAudioRemux: false,
  }, 0);

  app.get('/stream/:ticket', async (req, reply) => {
    return mgr.streamMovie({
      req,
      reply,
      ticket: req.params.ticket,
      wanProfile: 'original',
      startSec: 0,
      isLanClient: true,
    });
  });

  const rSuffix = await app.inject({ url: `/stream/${sampleTicket}`, headers: { range: 'bytes=-4' } });
  assert.equal(rSuffix.statusCode, 206);
  assert.equal(rSuffix.headers['content-range'], 'bytes 6-9/10');
  assert.equal(rSuffix.body, '6789');

  for (const bad of ['bytes=-', 'bytes=abc', 'bytes=0-abc', 'bytes=-0', 'bytes=10-12', 'bytes=5-2']) {
    const res = await app.inject({ url: `/stream/${sampleTicket}`, headers: { range: bad } });
    assert.equal(res.statusCode, 416, `expected 416 for ${bad}`);
    assert.equal(res.headers['content-range'], 'bytes */10');
  }

  const emptyTicket = mgr.issueActiveMovieTicket({
    relPath: 'empty.mp4',
    filename: 'empty.mp4',
    sizeBytes: 0,
    durationSec: 0,
    videoCodec: 'h264',
    audioTracks: [],
    embeddedSubCount: 0,
    externalSubRelPath: null,
    needsAudioRemux: false,
  }, 0);

  const rEmptyNoRange = await app.inject({ url: `/stream/${emptyTicket}` });
  assert.equal(rEmptyNoRange.statusCode, 200);
  assert.equal(rEmptyNoRange.headers['content-length'], '0');

  const rEmptyRange = await app.inject({ url: `/stream/${emptyTicket}`, headers: { range: 'bytes=0-0' } });
  assert.equal(rEmptyRange.statusCode, 416);
  assert.equal(rEmptyRange.headers['content-range'], 'bytes */0');
});

test('streamResolver detects protocol by pathname suffix and sets metadata', async () => {
  const direct = await resolveStreamUrl('https://cdn.example.com/live/stream.m3u8?foo=bar');
  assert.equal(direct.platformKey, 'direct');
  assert.equal(direct.roomId, null);
  assert.equal(direct.options[0].protocol, 'hls');
  assert.equal(direct.options[0].qualityLabel, 'Source');

  // Query containing ".m3u8" must not misclassify a .mp4 path as HLS.
  const queryTrick = await resolveStreamUrl('https://cdn.example.com/video.mp4?next=foo.m3u8');
  assert.equal(queryTrick.options[0].protocol, 'mp4');
});
