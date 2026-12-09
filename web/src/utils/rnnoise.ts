import { loadRnnoise, RnnoiseWorkletNode } from '@sapphi-red/web-noise-suppressor';
import workletUrl from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url&no-inline';
import wasmUrl from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url&no-inline';
import simdUrl from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url&no-inline';

export async function createRnnoiseNode(ctx: AudioContext, signal: AbortSignal, onFailure: () => void) {
  if (ctx.sampleRate !== 48000) throw new Error('RNNoise requires 48 kHz');
  const [wasmBinary] = await Promise.all([
    loadRnnoise({ url: wasmUrl, simdUrl }),
    ctx.audioWorklet.addModule(workletUrl),
  ]);
  signal.throwIfAborted();
  if (!WebAssembly.validate(wasmBinary)) throw new Error('Invalid RNNoise WebAssembly binary');
  const node = new RnnoiseWorkletNode(ctx, { wasmBinary, maxChannels: 1 });
  node.addEventListener('processorerror', onFailure, { once: true });
  return {
    node,
    dispose() {
      node.removeEventListener('processorerror', onFailure);
      node.destroy();
      node.port.close();
    },
  };
}
