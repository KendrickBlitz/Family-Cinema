export interface AutoAlignResult {
  ok: boolean;
  deltaSec: number;
  confidence: number;
  message: string;
}

export const VISUAL_INTERVAL_MS = 500;
const HISTORY_LENGTH = 180;
const MAX_LAG = 150;
const MIN_OVERLAP = 8;
export const SAMPLE_W = 128;
export const SAMPLE_H = 72;
const GRID_X = 4;
const GRID_Y = 3;
const BLOCK_COUNT = GRID_X * GRID_Y;
const TRIMMED_BLOCKS = 8; // Best 8 of 12 blocks ignore up to 1/3 screen of webcam/HUD overlays.

const COS: number[][] = Array.from({ length: 4 }, (_, k) =>
  Array.from({ length: 8 }, (_, x) => Math.cos((Math.PI * (2 * x + 1) * k) / 16))
);

export function visualTick() {
  return Math.round(performance.now() / VISUAL_INTERVAL_MS);
}

function popcount16(bits: number): number {
  let x = bits & 0xffff;
  let count = 0;
  while (x) {
    x &= x - 1;
    count++;
  }
  return count;
}

function median15(values: Float64Array): number {
  const sorted = Array.from(values).sort((a, b) => a - b);
  return sorted[7];
}

export interface FrameSignature {
  hashes: Uint16Array;
  blockLuma: Float32Array;
  variance: number;
}

/**
 * Compute a 4x3 block DCT perceptual hash (15 AC bits per block) from a 128x72 grayscale buffer.
 * Modeled after Fy1Sync's frameHashCore: invariant to brightness/color shifts and resilient to
 * streamer webcams, borders, and chat overlays via trimmed block matching.
 */
export function computeFrameSignature(gray: Float32Array): FrameSignature | null {
  if (gray.length !== SAMPLE_W * SAMPLE_H) return null;
  let mean = 0;
  for (let i = 0; i < gray.length; i++) mean += gray[i];
  mean /= gray.length;
  let varSum = 0;
  for (let i = 0; i < gray.length; i++) {
    const d = gray[i] - mean;
    varSum += d * d;
  }
  const variance = Math.sqrt(varSum / gray.length);
  if (variance < 3.0) return null; // Reject black/flat loading screens.

  const hashes = new Uint16Array(BLOCK_COUNT);
  const blockLuma = new Float32Array(BLOCK_COUNT);
  const tile = new Float64Array(64);
  const coeffs = new Float64Array(15);

  for (let by = 0; by < GRID_Y; by++) {
    for (let bx = 0; bx < GRID_X; bx++) {
      const bIdx = by * GRID_X + bx;
      let blockSum = 0;
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          let sum = 0;
          const baseY = by * 24 + y * 3;
          const baseX = bx * 32 + x * 4;
          for (let yy = 0; yy < 3; yy++) {
            const row = (baseY + yy) * SAMPLE_W + baseX;
            sum += gray[row] + gray[row + 1] + gray[row + 2] + gray[row + 3];
          }
          const avg = sum / 12;
          tile[y * 8 + x] = avg;
          blockSum += avg;
        }
      }
      blockLuma[bIdx] = blockSum / 64;

      let cIdx = 0;
      for (let v = 0; v < 4; v++) {
        for (let u = 0; u < 4; u++) {
          if (u === 0 && v === 0) continue;
          let sum = 0;
          for (let y = 0; y < 8; y++) {
            const cv = COS[v][y];
            const row = y * 8;
            for (let x = 0; x < 8; x++) {
              sum += tile[row + x] * COS[u][x] * cv;
            }
          }
          coeffs[cIdx++] = sum;
        }
      }
      const med = median15(coeffs);
      let bits = 0;
      for (let i = 0; i < 15; i++) {
        if (coeffs[i] > med) bits |= 1 << i;
      }
      hashes[bIdx] = bits;
    }
  }
  return { hashes, blockLuma, variance };
}

export function signatureFromPixels(data: Uint8ClampedArray, gray: Float32Array) {
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }
  return computeFrameSignature(gray);
}

export function createVisualSampler() {
  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_W;
  canvas.height = SAMPLE_H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const gray = new Float32Array(SAMPLE_W * SAMPLE_H);

  return (video: HTMLVideoElement | null): FrameSignature | null => {
    if (!ctx || !video || video.readyState < 2 || video.paused || video.seeking ||
        !video.videoWidth || !video.videoHeight) return null;

    try {
      ctx.drawImage(video, 0, 0, video.videoWidth, video.videoHeight, 0, 0, SAMPLE_W, SAMPLE_H);
      const data = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;
      return signatureFromPixels(data, gray);
    } catch {
      // A cross-origin frame taints the canvas. Reset it so the other stream can still be sampled.
      canvas.width = SAMPLE_W;
      return null;
    }
  };
}

interface Fingerprint {
  sig: FrameSignature;
  energy: number | null;
}

interface VisualSample {
  tick: number;
  primary: Fingerprint | null;
  secondary: Fingerprint | null;
}

function makeFingerprint(sig: FrameSignature | null, previous?: Fingerprint | null): Fingerprint | null {
  if (!sig) return null;
  if (!previous) return { sig, energy: null };
  let diff = 0;
  for (let i = 0; i < BLOCK_COUNT; i++) {
    diff += Math.abs(sig.blockLuma[i] - previous.sig.blockLuma[i]);
  }
  return { sig, energy: diff / BLOCK_COUNT };
}

/**
 * Trimmed block pHash similarity in [0, 1] using the best 8 of 12 blocks.
 * Random unrelated frames score ~0.55-0.62; matching frames score ~0.82-0.98.
 */
function phashSimilarity(a: FrameSignature, b: FrameSignature): number {
  const dists = new Uint8Array(BLOCK_COUNT);
  for (let i = 0; i < BLOCK_COUNT; i++) {
    dists[i] = popcount16(a.hashes[i] ^ b.hashes[i]);
  }
  dists.sort();
  let sum = 0;
  for (let i = 0; i < TRIMMED_BLOCKS; i++) sum += dists[i];
  return 1 - sum / (TRIMMED_BLOCKS * 15);
}

export class VisualFingerprintRing {
  private readonly samples = new Array<VisualSample | undefined>(HISTORY_LENGTH);

  clear() {
    this.samples.fill(undefined);
  }

  append(tick: number, primary: FrameSignature | null, secondary: FrameSignature | null) {
    const previous = this.at(tick - 1);
    this.samples[tick % HISTORY_LENGTH] = {
      tick,
      primary: makeFingerprint(primary, previous?.primary),
      secondary: makeFingerprint(secondary, previous?.secondary),
    };
  }

  snapshot(tick: number) {
    const samples = [];
    for (let i = Math.max(0, tick - HISTORY_LENGTH + 1); i <= tick; i++) samples.push(this.at(i));
    return samples;
  }

  private at(tick: number) {
    const sample = this.samples[tick % HISTORY_LENGTH];
    return sample?.tick === tick ? sample : undefined;
  }
}

export function findVisualLag(ring: VisualFingerprintRing, tick: number) {
  const samples = ring.snapshot(tick);
  const limit = Math.min(MAX_LAG, samples.length - MIN_OVERLAP);
  const scores: Array<{ lag: number; score: number; phashScore: number; energyScore: number; count: number }> = [];

  for (let lag = -limit; lag <= limit; lag++) {
    let simSum = 0;
    let count = 0;
    let eCount = 0;
    let sumP = 0;
    let sumS = 0;
    let sumPP = 0;
    let sumSS = 0;
    let sumPS = 0;
    const end = Math.min(samples.length, samples.length - lag);
    for (let i = Math.max(0, -lag); i < end; i++) {
      const p = samples[i]?.primary;
      const s = samples[i + lag]?.secondary;
      if (!p || !s) continue;
      simSum += phashSimilarity(p.sig, s.sig);
      count++;
      if (p.energy !== null && s.energy !== null) {
        eCount++;
        sumP += p.energy;
        sumS += s.energy;
        sumPP += p.energy * p.energy;
        sumSS += s.energy * s.energy;
        sumPS += p.energy * s.energy;
      }
    }
    if (count >= MIN_OVERLAP) {
      const phashScore = simSum / count;
      let energyScore = 0;
      if (eCount >= 10) {
        const cov = eCount * sumPS - sumP * sumS;
        const varP = eCount * sumPP - sumP * sumP;
        const varS = eCount * sumSS - sumS * sumS;
        const denom = Math.sqrt(Math.max(0, varP) * Math.max(0, varS));
        if (denom > 1e-6) energyScore = cov / denom;
      }
      // Combine trimmed pHash similarity with 1D shot-cut motion-energy correlation.
      const score = energyScore > 0.35
        ? Math.max(phashScore, phashScore * 0.65 + energyScore * 0.35)
        : phashScore;
      scores.push({ lag, score, phashScore, energyScore, count });
    }
  }

  scores.sort((a, b) => b.score - a.score || b.count - a.count);
  const best = scores[0];
  if (!best) return null;
  const competitor = scores.find(({ lag }) => Math.abs(lag - best.lag) > 2);
  const baseline = competitor?.score ?? scores[Math.floor(scores.length / 2)].score;
  const margin = best.score - baseline;
  return {
    deltaSec: best.lag === 0 ? 0 : (-best.lag * VISUAL_INTERVAL_MS) / 1000,
    score: best.score,
    phashScore: best.phashScore,
    energyScore: best.energyScore,
    count: best.count,
    margin,
  };
}

export function parseClockTokens(text: string): number[] {
  // WinRT can insert spaces and full-width punctuation or digits for some OCR languages.
  const normalized = text.normalize('NFKC').replace(/[^\S\r\n]*[:：;][^\S\r\n]*/g, ':');
  return Array.from(new Set(Array.from(normalized.matchAll(/(?<![\d:])(\d{1,2}):([0-5]\d)(?![\d:])/g),
    ([, minutes, seconds]) => Number(minutes) * 60 + Number(seconds))));
}

interface TickingTrack {
  direction: number;
  points: Array<{ idx: number; sec: number }>;
}

/**
 * Find monotonic ticking clocks across 2+ of N samples (tolerating dropped OCR frames).
 */
function tickingClocks(samples: number[][]): TickingTrack[] {
  const tracks: TickingTrack[] = [];
  const n = samples.length;
  for (let i = 0; i < n; i++) {
    for (const t0 of samples[i]) {
      for (const direction of [-1, 1]) {
        for (let j = i + 1; j < n; j++) {
          const dt = j - i;
          for (const t1 of samples[j]) {
            const diff = (t1 - t0) * direction;
            if (diff < Math.max(1, dt - 1) || diff > dt + 1) continue;
            const points = [{ idx: i, sec: t0 }, { idx: j, sec: t1 }];
            for (let k = j + 1; k < n; k++) {
              const dk = k - i;
              const match = samples[k].find((tk) => {
                const d = (tk - t0) * direction;
                return d >= dk - 1 && d <= dk + 1;
              });
              if (match !== undefined) points.push({ idx: k, sec: match });
            }
            tracks.push({ direction, points });
          }
        }
      }
    }
  }
  // Prefer longer tracks (3-4 matching frames over 2-frame tracks).
  tracks.sort((a, b) => b.points.length - a.points.length);
  return tracks;
}

export function matchHudClocks(primary: string[], secondary: string[]) {
  if (primary.length < 2 || primary.length !== secondary.length) return null;
  const pTracks = tickingClocks(primary.map(parseClockTokens));
  const sTracks = tickingClocks(secondary.map(parseClockTokens));
  let best: { deltaSec: number; primarySec: number; secondarySec: number; support: number; ambiguous: boolean } | null = null;

  for (const p of pTracks) {
    for (const s of sTracks) {
      if (p.direction !== s.direction) continue;
      // Compute delta at every overlapping frame index (or extrapolate by 1s per index step).
      const deltas: number[] = [];
      for (const pp of p.points) {
        const sp = s.points.find((pt) => pt.idx === pp.idx);
        if (sp) {
          deltas.push((sp.sec - pp.sec) * p.direction);
        }
      }
      if (deltas.length === 0) {
        // Extrapolate from first point of each track when OCR succeeded on disjoint frames.
        const p0 = p.points[0];
        const s0 = s.points[0];
        const sAtP0 = s0.sec - (s0.idx - p0.idx) * s.direction;
        deltas.push((sAtP0 - p0.sec) * p.direction);
      }
      deltas.sort((a, b) => a - b);
      const deltaSec = deltas[Math.floor(deltas.length / 2)] || 0;
      if (deltas[deltas.length - 1] - deltas[0] > 2 || Math.abs(deltaSec) > 90) continue;
      const pFirst = p.points[0].sec;
      const sFirst = s.points[0].sec;
      // Guard against CS2/Valorant round-boundary inversion in both directions.
      if (
        p.direction === -1 &&
        ((deltaSec > 65 && sFirst < 25 && pFirst > 85) ||
          (deltaSec < -65 && pFirst < 25 && sFirst > 85))
      ) continue;
      const support = p.points.length + s.points.length;
      if (!best || support > best.support) {
        best = { deltaSec, primarySec: pFirst, secondarySec: sFirst, support, ambiguous: false };
      } else if (best.support === support && Math.abs(best.deltaSec - deltaSec) > 2) {
        best.ambiguous = true;
      }
    }
  }
  return best && !best.ambiguous
    ? { deltaSec: best.deltaSec, primarySec: best.primarySec, secondarySec: best.secondarySec }
    : null;
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

function hudPng(video: HTMLVideoElement, ctx: CanvasRenderingContext2D) {
  const { videoWidth: w, videoHeight: h } = video;
  ctx.drawImage(video, w * 0.26, 0, w * 0.48, h * 0.17, 0, 0, 640, 128);
  return ctx.canvas.toDataURL('image/png').split(',')[1];
}

async function recognizeClocks(primary: HTMLVideoElement, secondary: HTMLVideoElement, signal?: AbortSignal) {
  const ocr = window.syncstageDesktop?.ocrHudImage;
  if (!ocr) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 128;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return null;
  ctx.filter = 'grayscale(1) contrast(1.4)';

  const start = performance.now();
  const requests = [];
  try {
    for (let i = 0; i < 3; i++) {
      if (i > 0) await sleep(Math.max(0, start + i * 1000 - performance.now()), signal);
      if (signal?.aborted || primary.readyState < 2 || secondary.readyState < 2) return null;
      const p = hudPng(primary, ctx);
      const s = hudPng(secondary, ctx);
      requests.push(Promise.all([ocr(p), ocr(s)]).catch(() => null));
    }
  } catch {
    return null;
  }

  const timeout = new AbortController();
  const cancel = () => timeout.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const results = await Promise.race([
      Promise.all(requests),
      sleep(Math.max(1200, start + 4200 - performance.now()), timeout.signal).then(() => null),
    ]);
    if (!results || signal?.aborted) return null;
    return matchHudClocks(results.map((pair) => pair?.[0].text ?? ''),
      results.map((pair) => pair?.[1].text ?? ''));
  } finally {
    timeout.abort();
    signal?.removeEventListener('abort', cancel);
  }
}

const signed = (delta: number) => `${delta >= 0 ? '+' : ''}${delta}s`;
const clockLabel = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const failure = (message: string, confidence = 0): AutoAlignResult => ({ ok: false, deltaSec: 0, confidence, message });

export async function runVisualAutoAlign(
  primaryVideo: HTMLVideoElement | null,
  secondaryVideo: HTMLVideoElement | null,
  ring: VisualFingerprintRing,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<AutoAlignResult> {
  if (!primaryVideo || !secondaryVideo) return failure('未检测到主画面与副路视频');
  if (primaryVideo.readyState < 2 || secondaryVideo.readyState < 2) {
    return failure('请等待主副画面均出图后再自动对齐');
  }

  // Fast path 1: check existing 90s pHash history ring IMMEDIATELY (<10ms!) before waiting on OCR!
  const instantMatch = findVisualLag(ring, visualTick());
  const isStrongMatch = (m: ReturnType<typeof findVisualLag>) => Boolean(
    m && m.count >= MIN_OVERLAP && (
      (m.phashScore >= 0.78 && m.margin >= 0.045) ||
      (m.score >= 0.76 && m.margin >= 0.06) ||
      (m.energyScore >= 0.72 && m.margin >= 0.12 && m.count >= 12)
    )
  );
  if (isStrongMatch(instantMatch) && instantMatch) {
    onProgress?.(100);
    return {
      ok: true,
      deltaSec: instantMatch.deltaSec,
      confidence: instantMatch.score,
      message: `⚡ 历史画面指纹秒对齐成功（置信度 ${Math.round(instantMatch.score * 100)}%）：已修正 ${signed(instantMatch.deltaSec)}`,
    };
  }

  const start = performance.now();
  const deadline = start + 65_000;
  onProgress?.(8);
  const clock = await recognizeClocks(primaryVideo, secondaryVideo, signal);
  if (signal?.aborted) return failure('已取消自动对齐');
  if (clock) {
    const { deltaSec, primarySec, secondarySec } = clock;
    onProgress?.(100);
    return {
      ok: true,
      deltaSec,
      confidence: 1,
      message: `⚡ 比分栏计时对齐成功（主 ${clockLabel(primarySec)} / 副 ${clockLabel(secondarySec)}）：已修正 ${signed(deltaSec)}`,
    };
  }

  let match: ReturnType<typeof findVisualLag> = null;
  let checkedFine = false;
  while (!signal?.aborted) {
    match = findVisualLag(ring, visualTick());
    if (isStrongMatch(match) && match) {
      const { deltaSec, score } = match;
      onProgress?.(100);
      return {
        ok: true,
        deltaSec,
        confidence: score,
        message: `实时画面指纹对齐成功（置信度 ${Math.round(score * 100)}%）：已修正 ${signed(deltaSec)}`,
      };
    }

    // Neighbouring coarse bins can tie for small residuals. Validate once at
    // higher temporal resolution instead of waiting out a full history window.
    if (!checkedFine && match && Math.abs(match.deltaSec) <= 2 && match.phashScore >= 0.72) {
      checkedFine = true;
      const fine = await measureFineVisualResidual(primaryVideo, secondaryVideo,
        { durationMs: 3200, maxLagSec: 2.4, signal });
      if (signal?.aborted) return failure('已取消自动对齐');
      if (fine.ok && fine.confidence >= 0.82 && fine.margin >= 0.05) {
        return { ok: true, deltaSec: fine.residualSec, confidence: fine.confidence,
          message: '相近画面已精细匹配，测得偏差 ' + signed(fine.residualSec) };
      }
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    onProgress?.(Math.min(99, Math.max(12, Math.round((1 - remaining / 65_000) * 100))));
    await sleep(Math.min(1000, remaining), signal);
  }
  if (signal?.aborted) return failure('已取消自动对齐');
  return failure('未找到相同画面，若两路延迟差 30~60 秒请多播一会儿再点自动对齐，或先手动微调', match?.score);
}

export interface TimedFrame {
  wallMs: number;
  sig: FrameSignature;
}

export interface FineResidualResult {
  ok: boolean;
  /** Signed residual in seconds: negative => primary is ahead (slow down primary); positive => primary is behind (speed up primary). */
  residualSec: number;
  confidence: number;
  margin: number;
  count: number;
}

function hasVisualMotion(frames: TimedFrame[]): boolean {
  if (frames.length < 4) return false;
  const lumaDiffs: number[] = [];
  const hashDiffs: number[] = [];
  for (let i = 1; i < frames.length; i++) {
    let sum = 0;
    const a = frames[i - 1].sig.blockLuma;
    const b = frames[i].sig.blockLuma;
    for (let k = 0; k < BLOCK_COUNT; k++) sum += Math.abs(b[k] - a[k]);
    lumaDiffs.push(sum / BLOCK_COUNT);
    hashDiffs.push(1 - phashSimilarity(frames[i - 1].sig, frames[i].sig));
  }
  lumaDiffs.sort((a, b) => a - b);
  hashDiffs.sort((a, b) => a - b);
  const p75 = Math.floor(lumaDiffs.length * 0.75);
  return lumaDiffs[p75] >= 0.8 || hashDiffs[p75] >= 0.03;
}

/**
 * Search fine lag between two ~15 FPS frame streams in [-maxLagSec, +maxLagSec] at 50ms steps
 * with parabolic sub-bin interpolation (~20ms effective precision).
 */
export function findFineVisualResidual(
  primary: TimedFrame[],
  secondary: TimedFrame[],
  maxLagSec = 2.6,
): FineResidualResult {
  const empty: FineResidualResult = { ok: false, residualSec: 0, confidence: 0, margin: 0, count: 0 };
  if (primary.length < 14 || secondary.length < 14) return empty;
  if (!hasVisualMotion(primary) || !hasVisualMotion(secondary)) return empty;

  const stepMs = 50;
  const maxSteps = Math.round((maxLagSec * 1000) / stepMs);
  const scores: Array<{ step: number; lagMs: number; score: number; count: number }> = [];
  const scoreByStep = new Map<number, number>();

  for (let step = -maxSteps; step <= maxSteps; step++) {
    const lagMs = step * stepMs;
    let simSum = 0;
    let count = 0;
    let j = 0;
    for (let i = 0; i < primary.length; i++) {
      const targetWall = primary[i].wallMs + lagMs;
      while (j + 1 < secondary.length && secondary[j + 1].wallMs <= targetWall) j++;
      let bestIdx = j;
      let bestDiff = Math.abs(secondary[j].wallMs - targetWall);
      if (j + 1 < secondary.length) {
        const nextDiff = Math.abs(secondary[j + 1].wallMs - targetWall);
        if (nextDiff < bestDiff) {
          bestDiff = nextDiff;
          bestIdx = j + 1;
        }
      }
      if (bestDiff <= 45) {
        simSum += phashSimilarity(primary[i].sig, secondary[bestIdx].sig);
        count++;
      }
    }
    if (count >= 12) {
      const score = simSum / count;
      scores.push({ step, lagMs, score, count });
      scoreByStep.set(step, score);
    }
  }

  if (scores.length < 5) return empty;
  scores.sort((a, b) => b.score - a.score || b.count - a.count);
  const best = scores[0];
  const competitor = scores.find((item) => Math.abs(item.lagMs - best.lagMs) >= 250);
  const baseline = competitor?.score ?? scores[Math.floor(scores.length / 2)].score;
  const margin = best.score - baseline;

  // Parabolic peak interpolation across [best.step - 1, best.step, best.step + 1].
  let refinedLagMs = best.lagMs;
  const left = scoreByStep.get(best.step - 1);
  const right = scoreByStep.get(best.step + 1);
  if (left !== undefined && right !== undefined) {
    const denom = 2 * (left - 2 * best.score + right);
    if (Math.abs(denom) > 1e-6) {
      const shift = Math.max(-0.5, Math.min(0.5, (left - right) / denom));
      refinedLagMs = best.lagMs + shift * stepMs;
    }
  }

  const ok = best.score >= 0.78 && margin >= 0.035;
  const residualSec = Number((-refinedLagMs / 1000).toFixed(3));
  return {
    ok,
    residualSec: Math.abs(residualSec) < 0.005 ? 0 : residualSec,
    confidence: best.score,
    margin,
    count: best.count,
  };
}

/**
 * Capture ~15 FPS frames from both live video elements for `durationMs` and measure sub-100ms residual.
 */
export async function measureFineVisualResidual(
  primaryVideo: HTMLVideoElement | null,
  secondaryVideo: HTMLVideoElement | null,
  options: { durationMs?: number; maxLagSec?: number; signal?: AbortSignal } = {},
): Promise<FineResidualResult> {
  const empty: FineResidualResult = { ok: false, residualSec: 0, confidence: 0, margin: 0, count: 0 };
  if (!primaryVideo || !secondaryVideo) return empty;
  if (
    primaryVideo.readyState < 2 || secondaryVideo.readyState < 2 ||
    primaryVideo.paused || secondaryVideo.paused ||
    primaryVideo.seeking || secondaryVideo.seeking
  ) {
    return empty;
  }

  const durationMs = options.durationMs ?? 3200;
  const intervalMs = 66; // ~15 FPS
  const sampler = createVisualSampler();
  const primaryFrames: TimedFrame[] = [];
  const secondaryFrames: TimedFrame[] = [];
  const start = performance.now();
  const end = start + durationMs;

  while (performance.now() < end) {
    if (options.signal?.aborted) return empty;
    if (
      primaryVideo.paused || secondaryVideo.paused ||
      primaryVideo.seeking || secondaryVideo.seeking
    ) {
      return empty;
    }
    const t0 = performance.now();
    const pSig = sampler(primaryVideo);
    const t1 = performance.now();
    const sSig = sampler(secondaryVideo);
    if (pSig) primaryFrames.push({ wallMs: t0, sig: pSig });
    if (sSig) secondaryFrames.push({ wallMs: t1, sig: sSig });
    const nextDue = start + primaryFrames.length * intervalMs;
    await sleep(Math.max(20, Math.min(intervalMs, nextDue - performance.now())), options.signal);
  }

  if (options.signal?.aborted) return empty;
  return findFineVisualResidual(primaryFrames, secondaryFrames, options.maxLagSec ?? 2.6);
}
