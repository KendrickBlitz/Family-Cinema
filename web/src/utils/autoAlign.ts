export interface AutoAlignResult {
  ok: boolean;
  deltaSec: number;
  confidence: number;
  message: string;
}

const SAMPLE_W = 32;
const SAMPLE_H = 18;
const VEC_LEN = SAMPLE_W * SAMPLE_H;

function captureNormalizedLuma(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  roi: { x: number; y: number; w: number; h: number }
): Float32Array | null {
  if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return null;
  }
  const sx = Math.floor(video.videoWidth * roi.x);
  const sy = Math.floor(video.videoHeight * roi.y);
  const sw = Math.max(16, Math.floor(video.videoWidth * roi.w));
  const sh = Math.max(16, Math.floor(video.videoHeight * roi.h));

  try {
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, SAMPLE_W, SAMPLE_H);
    const data = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;
    const vec = new Float32Array(VEC_LEN);
    let mean = 0;
    for (let i = 0; i < VEC_LEN; i++) {
      const p = i * 4;
      const y = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      vec[i] = y;
      mean += y;
    }
    mean /= VEC_LEN;
    let normSq = 0;
    for (let i = 0; i < VEC_LEN; i++) {
      const d = vec[i] - mean;
      vec[i] = d;
      normSq += d * d;
    }
    const norm = Math.sqrt(normSq);
    if (norm < 1e-3) return null;
    for (let i = 0; i < VEC_LEN; i++) {
      vec[i] /= norm;
    }
    return vec;
  } catch {
    return null;
  }
}

function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/**
 * Fy1Sync 风格视觉互相关自动对齐：
 * 同时对主画面与副路解说流的有效 ROI（默认避开四周主播摄像头/LOGO 的中心 60% 区域）以 5fps 采样 5 秒，
 * 计算零均值归一化互相关 (NCC) 峰值，仅在置信度与峰值显著性达标时返回建议偏移秒数。
 */
export async function runVisualAutoAlign(
  primaryVideo: HTMLVideoElement | null,
  secondaryVideo: HTMLVideoElement | null,
  onProgress?: (pct: number) => void
): Promise<AutoAlignResult> {
  if (!primaryVideo || !secondaryVideo) {
    return {
      ok: false,
      deltaSec: 0,
      confidence: 0,
      message: '未检测到同时播放的主画面与副路解说视频元素',
    };
  }
  if (primaryVideo.readyState < 2 || secondaryVideo.readyState < 2) {
    return {
      ok: false,
      deltaSec: 0,
      confidence: 0,
      message: '请先等待主画面与副路解说画面均出图后再执行自动对齐',
    };
  }

  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_W;
  canvas.height = SAMPLE_H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { ok: false, deltaSec: 0, confidence: 0, message: '浏览器不支持 Canvas 采样' };
  }

  // 中心 60% ROI：自动避开角落主播摄像头与平台水印
  const roi = { x: 0.2, y: 0.2, w: 0.6, h: 0.6 };
  const intervalMs = 200; // 5 fps
  const totalFrames = 26; // ~5.2 秒采样窗口
  const pFrames: Array<Float32Array | null> = [];
  const sFrames: Array<Float32Array | null> = [];

  for (let i = 0; i < totalFrames; i++) {
    pFrames.push(captureNormalizedLuma(primaryVideo, canvas, ctx, roi));
    sFrames.push(captureNormalizedLuma(secondaryVideo, canvas, ctx, roi));
    onProgress?.(Math.round(((i + 1) / totalFrames) * 100));
    if (i < totalFrames - 1) {
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }

  const validP = pFrames.filter(Boolean).length;
  const validS = sFrames.filter(Boolean).length;
  if (validP < 10 || validS < 10) {
    return {
      ok: false,
      deltaSec: 0,
      confidence: 0,
      message:
        '无法读取视频像素（可能是跨域流未开启本地代理或副流为纯音频），请改用 ±0.5s / ±5s 手动微调',
    };
  }

  // 搜索 lag ∈ [-16, +16]（±3.2 秒内单次精准对齐）
  // lag > 0 表示 secondary[i + lag] ≈ primary[i]，即副路比主画面慢了 lag * 0.2s
  const scores: Array<{ lag: number; score: number }> = [];
  for (let lag = -16; lag <= 16; lag++) {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < totalFrames; i++) {
      const j = i + lag;
      if (j < 0 || j >= totalFrames) continue;
      const pf = pFrames[i];
      const sf = sFrames[j];
      if (!pf || !sf) continue;
      sum += dot(pf, sf);
      count++;
    }
    if (count >= 6) {
      scores.push({ lag, score: sum / count });
    }
  }

  if (scores.length === 0) {
    return { ok: false, deltaSec: 0, confidence: 0, message: '有效比对帧不足，请重试' };
  }

  const sortedByScore = [...scores].sort((a, b) => b.score - a.score);
  const best = sortedByScore[0];
  const median = sortedByScore[Math.floor(sortedByScore.length / 2)].score;
  const margin = best.score - median;

  if (best.score < 0.65 || margin < 0.05) {
    return {
      ok: false,
      deltaSec: 0,
      confidence: Number(best.score.toFixed(2)),
      message: `两路画面匹配置信度偏低 (${Math.round(best.score * 100)}%)，按安全策略未自动调整；请确认两路为同一比赛画面或使用手动微调`,
    };
  }

  // deltaSec 为需叠加到 secondaryStream.offsetSec 的修正值
  const deltaSec = Number((-best.lag * (intervalMs / 1000)).toFixed(2));
  return {
    ok: true,
    deltaSec,
    confidence: Number(best.score.toFixed(2)),
    message: `自动对齐成功（置信度 ${Math.round(best.score * 100)}%）：已自动修正 ${deltaSec >= 0 ? '+' : ''}${deltaSec}s`,
  };
}
