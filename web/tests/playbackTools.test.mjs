import assert from 'node:assert/strict';
import test from 'node:test';
import { availableLanes, takeLane } from '../src/utils/danmakuLayout.ts';
import { playbackReport, recordEvent, sessionLog } from '../src/utils/playbackReport.ts';
import { observeDvrDrift, planHlsDelay } from '../src/utils/hlsDelay.ts';

test('diagnostics never include raw text, paths, credentials, endpoints or invalid numbers', () => {
  const secret = 'Cookie: TEST_PRIVATE https://invalid.test/123#e2ee=test C:\\Users\\name 192.168.5.5:3001';
  recordEvent('error', secret);
  const report = playbackReport({ version: secret, source: secret, error: secret,
    lowLoad: true, drift: secret, videos: [{ width: 1920, height: 1080, ready: 4, total: 60, dropped: secret }] });
  assert.match(report, /1920×1080/);
  assert.doesNotMatch(report + sessionLog(), /TEST_PRIVATE|invalid|e2ee|Users|192\.168|name|cookie/i);
});

test('lanes never overlap during bursts or after stalled frames', () => {
  const tails = new Float32Array(8);
  const active = [{ x: 1000, width: 230, row: 0 }, { x: 220, width: 50, row: 0 }];
  availableLanes(tails, active);
  for (let i = 1; i < 8; i++) assert.equal(takeLane(tails, 1280, 8), i);
  assert.equal(takeLane(tails, 1280, 8), -1);
  active[0].x -= 90;
  availableLanes(tails, active);
  assert.equal(takeLane(tails, 1280, 5), 0);
  for (let i = 1; i < 5; i++) assert.equal(takeLane(tails, 1280, 5), i);
  assert.equal(takeLane(tails, 1280, 5), -1);
});

test('DVR lock tolerates manifest steps and recovers after sustained drift in either direction', () => {
  assert.equal(observeDvrDrift(2.1, 1, 9000, true).recover, false);
  assert.equal(observeDvrDrift(7, 1, 9000, false).since, undefined);
  for (const drift of [7, -7]) {
    const first = observeDvrDrift(drift, undefined, 400, true);
    assert.equal(first.recover, false);
    assert.equal(observeDvrDrift(drift, first.since, 5000, true).recover, true);
    assert.equal(planHlsDelay(60 + drift, 0, 90, 30, null, true).time, 60);
  }
  assert.equal(planHlsDelay(1, 30, 60, 45, 1, false).hold, false);
});
