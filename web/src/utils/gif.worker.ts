import { GIFEncoder, quantize, applyPalette } from 'gifenc';

// At most one bitmap in flight. Hold the indexed frame until the next timestamp
// so skipped samples on slower machines don't speed up playback.
const encoder = GIFEncoder();
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let pending: { pixels: Uint8Array; palette: number[][]; time: number } | undefined;
self.onmessage = ({data}: MessageEvent<{frame?: ImageBitmap; time: number}>) => {
  const { frame, time } = data;
  try {
    if (pending && ctx) {
      encoder.writeFrame(pending.pixels, ctx.canvas.width, ctx.canvas.height, {
        palette: pending.palette, delay: Math.max(40, time - pending.time), repeat: 0,
      });
    }
    if (!frame) {
      if (!pending) throw Error('没有可编码的帧');
      encoder.finish();
      const bytes = encoder.bytes();
      self.postMessage({ bytes }, { transfer: [bytes.buffer] });
      return;
    }
    const { width, height } = frame;
    ctx ??= new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
    if (!ctx) throw Error('无法创建画布');
    ctx.drawImage(frame, 0, 0);
    const rgba = ctx.getImageData(0, 0, width, height).data;
    // Estimate the palette from a sparse sample, but map every pixel at full
    // frame resolution. An odd stride avoids repeatedly missing the same HUD columns.
    const pixels = new Uint32Array(rgba.buffer);
    const stride = pixels.length > 40_000 ? 17 : 1;
    const sample = new Uint32Array(Math.ceil(pixels.length / stride));
    for (let i = 0; i < sample.length; i++) sample[i] = pixels[i * stride];
    const palette = quantize(new Uint8ClampedArray(sample.buffer), 256);
    pending = { pixels: applyPalette(rgba, palette), palette, time };
    self.postMessage({ ready: true });
  } catch {
    self.postMessage({ error: true });
  } finally { frame?.close(); }
};
