import workletUrl from './voicePreviewWorklet.js?url&no-inline';

function wave(samples: Float32Array, sampleRate: number): Blob {
  // Duplicate mono into left and right to give the diagnostic the same
  // centered playback on both ears without any preview codec.
  const bytes = new ArrayBuffer(44 + samples.length * 4);
  const header = new DataView(bytes);
  const tag = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) header.setUint8(offset + i, text.charCodeAt(i));
  };
  tag(0, 'RIFF');
  header.setUint32(4, bytes.byteLength - 8, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 2, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * 4, true);
  header.setUint16(32, 4, true);
  header.setUint16(34, 16, true);
  tag(36, 'data');
  header.setUint32(40, samples.length * 4, true);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    const pcm = Math.round(sample * (sample < 0 ? 32768 : 32767));
    header.setInt16(44 + i * 4, pcm, true);
    header.setInt16(46 + i * 4, pcm, true);
  }
  return new Blob([bytes], { type: 'audio/wav' });
}

export async function recordVoicePreview(
  before: AudioNode, after: AudioNode, ctx: AudioContext, signal: AbortSignal, onStart: () => void,
) {
  await ctx.audioWorklet.addModule(workletUrl);
  signal.throwIfAborted();
  const stereo = ctx.createChannelMerger(2);
  const recorder = new AudioWorkletNode(ctx, 'syncstage-voice-preview', {
    numberOfOutputs: 0,
    channelCount: 2,
    channelCountMode: 'explicit',
    channelInterpretation: 'discrete',
    processorOptions: { frames: ctx.sampleRate * 3 },
  });
  let beforeConnected = false;
  let afterConnected = false;
  try {
    return await new Promise<{ before: Blob; after: Blob }>((resolve, reject) => {
      const abort = () => { finish(); reject(signal.reason); };
      const error = () => { finish(); reject(new Error('Audio preview capture failed')); };
      const timeout = window.setTimeout(error, 6500);
      const finish = () => {
        window.clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
        recorder.removeEventListener('processorerror', error);
        recorder.port.onmessage = null;
      };
      signal.addEventListener('abort', abort, { once: true });
      recorder.addEventListener('processorerror', error, { once: true });
      recorder.port.onmessage = ({ data }) => {
        finish();
        resolve({ before: wave(data.before, ctx.sampleRate), after: wave(data.after, ctx.sampleRate) });
      };
      try {
        before.connect(stereo, 0, 0);
        beforeConnected = true;
        after.connect(stereo, 0, 1);
        afterConnected = true;
        stereo.connect(recorder);
        onStart();
      } catch (cause) {
        finish();
        reject(cause);
      }
    });
  } finally {
    if (beforeConnected) before.disconnect(stereo);
    if (afterConnected) after.disconnect(stereo);
    stereo.disconnect();
    try { recorder.port.postMessage('stop'); } catch { /* Already closed. */ }
    recorder.port.close();
  }
}
