import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeFrameSignature,
  findFineVisualResidual,
  findVisualLag,
  matchHudClocks,
  parseClockTokens,
  runVisualAutoAlign,
  VisualFingerprintRing,
} from '../src/utils/autoAlign.ts';
import { liveRate, planHlsDelay } from '../src/utils/hlsDelay.ts';

test('live catch-up consumes buffer only when there is headroom', () => {
  for (const secondary of [false, true]) {
    assert.equal(liveRate(-2, 0.5, secondary), 1);
    assert.equal(liveRate(-2, NaN, secondary), 1);
    assert.ok(liveRate(2, 0.5, secondary) < 1);
    assert.ok(liveRate(-2, 4, secondary) > 1);
  }
  assert.equal(liveRate(-2, 2.1), 1);
  assert.equal(liveRate(-2, 2.1, true), 1.14);
});

test('parses HUD clock tokens and filters invalid or partial timestamps', () => {
  assert.deepEqual(parseClockTokens('1:45 0:32\n12:04 0:60 1:9 123:45 1:02:03 1:45'), [105, 32, 724]);
  assert.deepEqual(parseClockTokens('1 ： 45\n１２ ： ０４\n1 : 02 : 03'), [105, 724]);
});

test('countdown and count-up clocks delay the stream that is ahead (including 2-of-3 OCR frames)', () => {
  const countdownPrimary = ['5:00 1:10', '5:00 1:09', '5:00 1:08'];
  const countdownSecondary = ['1 ： 45', '1 ： 44', '1 ： 43'];
  const countupPrimary = ['12:45', '12:46', '12:47'];
  const countupSecondary = ['12:10', '12:11', '12:12'];
  assert.equal(matchHudClocks(countdownPrimary, countdownSecondary)?.deltaSec, -35);
  assert.equal(matchHudClocks(countupPrimary, countupSecondary)?.deltaSec, -35);
  assert.equal(matchHudClocks(countdownSecondary, countdownPrimary)?.deltaSec, 35);
  assert.equal(matchHudClocks(countupSecondary, countupPrimary)?.deltaSec, 35);
  assert.equal(matchHudClocks(['1:30', '1:29', '1:28'], ['2:30', '2:29', '2:28'])?.deltaSec, -60);
  // Tolerates a dropped OCR frame (e.g. WinRT missed the colon on frame 2).
  assert.equal(matchHudClocks(['1:10', 'garbled', '1:08'], ['1:45', '1:44', 'garbled'])?.deltaSec, -35);
  assert.equal(matchHudClocks(countdownPrimary, countupSecondary), null);
  assert.equal(matchHudClocks(['1:10', '1:08', '1:06'], ['1:45', '1:44', '1:42'])?.deltaSec, -35);
  assert.equal(matchHudClocks(['1:10', '1:09', '1:08'], ['2:41', '2:40', '2:39']), null);
  // Round-boundary inversion guard works in both directions.
  assert.equal(matchHudClocks(['1:45', '1:44', '1:43'], ['0:15', '0:14', '0:13']), null);
  assert.equal(matchHudClocks(['0:15', '0:14', '0:13'], ['1:45', '1:44', '1:43']), null);
  // Low-support tie does not discard a higher-support unanimous match.
  assert.equal(
    matchHudClocks(['1:10 4:00', '1:09 4:00', '1:08 3:59'], ['1:45 4:10', '1:44 4:09', '1:43 3:30'])?.deltaSec,
    -35
  );
});

function syntheticGrayFrame(seedStart) {
  let seed = seedStart >>> 0;
  const gray = new Float32Array(128 * 72);
  // Smooth low-frequency spatial pattern per block so DCT pHash has realistic structure.
  for (let by = 0; by < 3; by++) {
    for (let bx = 0; bx < 4; bx++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const fx = ((seed & 3) + 1) * 0.2;
      const fy = (((seed >> 2) & 3) + 1) * 0.25;
      const phase = ((seed >> 4) & 255) / 40;
      for (let y = 0; y < 24; y++) {
        for (let x = 0; x < 32; x++) {
          gray[(by * 24 + y) * 128 + (bx * 32 + x)] =
            128 + 80 * Math.sin(x * fx + phase) * Math.cos(y * fy - phase);
        }
      }
    }
  }
  return gray;
}

function withWebcamAndColorShift(gray) {
  const copy = new Float32Array(gray.length);
  // Global brightness/contrast shift (simulating Twitch vs Douyu transcode).
  for (let i = 0; i < gray.length; i++) {
    copy[i] = Math.max(0, Math.min(255, gray[i] * 0.82 + 28));
  }
  // Overwrite bottom-right 25% (3 blocks) with a static streamer webcam overlay.
  for (let y = 48; y < 72; y++) {
    for (let x = 64; x < 128; x++) {
      copy[y * 128 + x] = ((x + y) % 16) * 12;
    }
  }
  return copy;
}

test('matches 60-75s visual lag with webcam overlay & brightness shift in milliseconds', (t) => {
  const primarySigs = [];
  const secondarySigs = [];
  for (let i = 0; i < 420; i++) {
    const raw = syntheticGrayFrame(1000 + i * 7919);
    primarySigs.push(computeFrameSignature(raw));
    secondarySigs.push(computeFrameSignature(withWebcamAndColorShift(raw)));
  }

  for (const lag of [120, -120, 150]) {
    const ring = new VisualFingerprintRing();
    for (let tick = 0; tick < 260; tick++) {
      if (tick % 31 !== 0) {
        ring.append(tick, primarySigs[tick + 150], secondarySigs[tick + 150 - lag]);
      }
    }
    assert.equal(ring.snapshot(259).length, 180);
    const start = performance.now();
    const result = findVisualLag(ring, 259);
    const elapsedMs = performance.now() - start;
    t.diagnostic(`lag ${lag / 2}s searched in ${elapsedMs.toFixed(1)}ms (phash=${result?.phashScore.toFixed(3)}, margin=${result?.margin.toFixed(3)})`);
    assert.equal(result?.deltaSec, -lag / 2);
    assert.ok(result.phashScore >= 0.85 && result.margin >= 0.10 && result.count >= 8);
    assert.equal(findVisualLag(ring, 440), null);
    ring.clear();
    assert.equal(findVisualLag(ring, 259), null);
  }
});

test('rejects ambiguous, static visual history', () => {
  const ring = new VisualFingerprintRing();
  const staticSig = computeFrameSignature(syntheticGrayFrame(42));
  for (let tick = 0; tick < 180; tick++) ring.append(tick, staticSig, staticSig);
  assert.equal(findVisualLag(ring, 179)?.margin, 0);
});

test('cancels while waiting for fresh visual samples', async () => {
  globalThis.window = {};
  try {
    const ctrl = new AbortController();
    const video = { readyState: 2 };
    const result = await runVisualAutoAlign(video, video, new VisualFingerprintRing(), () => {
      setTimeout(() => ctrl.abort(), 10);
    }, ctrl.signal);
    assert.equal(result.ok, false);
    assert.match(result.message, /取消/);
  } finally {
    delete globalThis.window;
  }
});

test('HLS back-seeks into retained history or holds until the full delay has accumulated', () => {
  const target = 68;
  assert.equal(planHlsDelay(198, 100, 200, target, null, false).time, 132);
  assert.equal(planHlsDelay(198, 180, 200, target, null, false).hold, true);
  assert.equal(planHlsDelay(255, 180, 264, target, 198, false).time, 198);
  assert.equal(planHlsDelay(198, 180, 265.4, target, 198, false).hold, true);
  assert.equal(planHlsDelay(198, 180, 265.5, target, 198, false).hold, false);
  assert.equal(planHlsDelay(198, 180, 270, target, 198, false).time, 202);
  assert.equal(planHlsDelay(198, 180, 270, 20, null, true).time, 250);
});

test('15 FPS fine residual matcher resolves sub-100ms residuals with webcam overlay & rejects static video', (t) => {
  // Build a 15 FPS sequence (every 66ms) with 25% webcam overlay + color shift on secondary.
  const baseFrames = Array.from({ length: 120 }, (_, i) => syntheticGrayFrame(5000 + i * 3571));
  const primary = [];
  const secondary = [];
  // Primary is 0.65s ahead of secondary => secondary shows frame k at t + 650ms => residualSec = -0.65s.
  const trueShiftMs = 650;
  for (let i = 0; i < 52; i++) {
    const wall = i * 66;
    primary.push({ wallMs: wall, sig: computeFrameSignature(baseFrames[i + 20]) });
    const secIdx = Math.round((wall - trueShiftMs) / 66) + 20;
    secondary.push({ wallMs: wall, sig: computeFrameSignature(withWebcamAndColorShift(baseFrames[secIdx])) });
  }
  const start = performance.now();
  const fine = findFineVisualResidual(primary, secondary, 2.5);
  t.diagnostic(`fine residual=${fine.residualSec}s (expected -0.65s), conf=${fine.confidence.toFixed(3)}, margin=${fine.margin.toFixed(3)}, in ${(performance.now() - start).toFixed(1)}ms`);
  assert.equal(fine.ok, true);
  assert.ok(Math.abs(fine.residualSec - (-0.65)) <= 0.06, `Expected within 60ms of -0.65s, got ${fine.residualSec}`);

  // Static video must be rejected.
  const staticSig = computeFrameSignature(baseFrames[0]);
  const staticSeq = Array.from({ length: 50 }, (_, i) => ({ wallMs: i * 66, sig: staticSig }));
  assert.equal(findFineVisualResidual(staticSeq, staticSeq, 2.5).ok, false);
});
