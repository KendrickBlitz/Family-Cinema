import type { DenoiseMode } from '../types';
import { createRnnoiseNode } from './rnnoise';
import { recordVoicePreview } from './voicePreview';

export type VoiceInputMode = 'open' | 'activity' | 'ptt';
export interface VoiceSettings {
  input: string;
  output: string;
  denoise: DenoiseMode;
  gain: number;
  mode: VoiceInputMode;
  sensitivity: number | null;
  key: string;
}

export const defaultVoiceSettings: VoiceSettings = {
  input: '', output: '', denoise: 'browser', gain: 1, mode: 'open', sensitivity: null, key: 'KeyV',
};

export function readVoiceSettings(): VoiceSettings {
  const defaults = defaultVoiceSettings;
  try {
    const data = JSON.parse(localStorage.getItem('syncstage_voice_settings') ?? '{}');
    const denoise = data.denoise === 'deepfilter' || data.denoise === 'nnnoiseless' ? 'rnnoise' : data.denoise;
    return {
      input: typeof data.input === 'string' ? data.input : '',
      output: typeof data.output === 'string' ? data.output : '',
      denoise: (['browser', 'rnnoise', 'off'] as const).find(mode => mode === denoise) ?? defaults.denoise,
      gain: typeof data.gain === 'number' ? Math.max(0, Math.min(2, data.gain)) : defaults.gain,
      mode: (['open', 'activity', 'ptt'] as const).find(mode => mode === data.mode) ?? defaults.mode,
      sensitivity: typeof data.sensitivity === 'number' ? Math.max(-70, Math.min(-15, data.sensitivity)) : null,
      key: virtualKey(data.key) ? data.key : defaults.key,
    };
  } catch {
    return defaults;
  }
}

export function virtualKey(code: unknown): number {
  if (typeof code !== 'string') return 0;
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^Digit[0-9]$/.test(code)) return code.charCodeAt(5);
  if (/^F(?:[1-9]|1[0-2])$/.test(code)) return 0x6f + Number(code.slice(1));
  return 0;
}

export function setVoiceOutput(element: HTMLMediaElement, device: string): Promise<void> {
  if (typeof element.setSinkId === 'function') return element.setSinkId(device);
  return device ? Promise.reject(new Error('当前 WebView2 无法指定语音输出设备')) : Promise.resolve();
}

export async function createVoiceInput(
  input: string, mode: DenoiseMode, onEnded: () => void, onProcessorFailure: () => void, signal: AbortSignal,
) {
  const ctx = new AudioContext({ sampleRate: 48000 });
  let stream: MediaStream | undefined;
  let noise: Awaited<ReturnType<typeof createRnnoiseNode>> | undefined;
  const destination = ctx.createMediaStreamDestination();
  destination.channelCount = 1;
  const track = destination.stream.getAudioTracks()[0];
  track.enabled = false;
  const end = () => {
    track.stop();
    stream?.getTracks().forEach(item => item.stop());
    noise?.dispose();
    if (ctx.state !== 'closed') void ctx.close().catch(() => {});
  };
  signal.addEventListener('abort', end, { once: true });
  void ctx.resume().catch(() => {});
  try {
    if (mode === 'rnnoise') {
      try {
        noise = await createRnnoiseNode(ctx, signal, onProcessorFailure);
      } catch (error) {
        signal.throwIfAborted();
        console.warn('RNNoise initialization failed; using browser noise suppression:', error);
        mode = 'browser';
      }
    }
    signal.throwIfAborted();
    // The RNNoise dry tap must match the direct mode. Leave browser gain
    // adaptation and noise suppression together in the browser preset.
    const browserProcessing = mode === 'browser';
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(input ? { deviceId: { exact: input } } : {}),
        echoCancellation: true,
        autoGainControl: browserProcessing,
        noiseSuppression: browserProcessing,
        channelCount: 1,
      },
    });
    signal.throwIfAborted();
    const captured = stream.getAudioTracks()[0];
    captured.addEventListener('ended', onEnded, { once: true });
    const source = ctx.createMediaStreamSource(stream);
    // Some interfaces return stereo even when capture requests mono. Fold both
    // channels down before the single-channel denoiser.
    const mono = new GainNode(ctx, {
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
    });
    source.connect(mono);
    const detector = ctx.createAnalyser();
    detector.fftSize = 1024;
    const gain = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    const meter = ctx.createAnalyser();
    meter.fftSize = 1024;
    if (noise) mono.connect(noise.node).connect(detector);
    else mono.connect(detector);
    detector.connect(gain).connect(limiter).connect(meter);
    const delay = ctx.createDelay(0.12);
    const gate = ctx.createGain();
    gate.gain.value = 0;
    meter.connect(delay).connect(gate).connect(destination);
    const samples = new Float32Array(1024);
    function level(analyser: AnalyserNode) {
      analyser.getFloatTimeDomainData(samples);
      let power = 0;
      for (const sample of samples) power += sample * sample;
      return Math.max(-90, 10 * Math.log10(power / samples.length));
    }
    return {
      ctx, track, mode,
      captureLabel: captured.label,
      captureSettings: captured.getSettings(),
      recordPreview: (abort: AbortSignal, onStart: () => void) => recordVoicePreview(mono, meter, ctx, abort, onStart),
      setGain: (value: number) => gain.gain.setTargetAtTime(value, ctx.currentTime, 0.01),
      setDelay: (value: number) => { delay.delayTime.value = value; },
      setSending: (enabled: boolean, fromPtt = false) => {
        const now = ctx.currentTime;
        gate.gain.cancelScheduledValues(now);
        if (!enabled) track.enabled = false;
        // Flush audio captured before key-down from the model and playout buffers.
        const delay = enabled && fromPtt && noise ? 0.075 : 0;
        gate.gain.setValueAtTime(enabled && !delay ? 1 : 0, now);
        if (delay) gate.gain.setValueAtTime(1, now + delay);
        if (enabled) track.enabled = true;
      },
      inputLevel: () => level(detector),
      outputLevel: () => level(meter),
      createDenoiseMeter: () => {
        const before = ctx.createAnalyser();
        before.fftSize = detector.fftSize;
        mono.connect(before);
        return {
          read: () => ({ before: level(before), after: level(detector) }),
          dispose: () => mono.disconnect(before),
        };
      },
    };
  } catch (error) {
    end();
    throw error;
  }
}
