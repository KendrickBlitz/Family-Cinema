import type { DenoiseMode } from '../types';
import { createRnnoiseNode } from './rnnoise';
import { recordVoicePreview } from './voicePreview';

import { initialTuning, parseDevices, parseTuning, type Devices, type MicTuning } from './micTuning';

export type VoiceInputMode = 'open' | 'activity' | 'ptt';
export interface VoiceSettings extends MicTuning {
  input: string;
  output: string;
  denoise: DenoiseMode;
  devices: Devices;
  distance: number;
  mode: VoiceInputMode;
  key: string;
}

export const defaultVoiceSettings: VoiceSettings = {
  input: '', output: '', denoise: 'browser', ...initialTuning, devices:[], distance:.75, mode: 'open', key: 'KeyV',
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
      ...parseTuning(data),devices:parseDevices(data.devices),
      distance: typeof data.distance==='number'?Math.max(0,Math.min(1.5,data.distance)):.75,
      mode: (['open', 'activity', 'ptt'] as const).find(mode => mode === data.mode) ?? defaults.mode,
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

export { setVoiceOutput } from './voiceOutput';

export async function createVoiceInput(
  input: string, mode: DenoiseMode, onEnded: () => void, onProcessorFailure: () => void, signal: AbortSignal, autoGain:boolean|null=null,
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
    // Unset preserves the original processing policy, including fallback.
    const browserProcessing = mode === 'browser';
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(input ? { deviceId: { exact: input } } : {}),
        echoCancellation: true,
        autoGainControl: autoGain ?? browserProcessing,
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
    let resumeAt=0;
    function reading(analyser: AnalyserNode) {
      analyser.getFloatTimeDomainData(samples);
      let power=0,peak=0;
      for(const sample of samples){power+=sample*sample;peak=Math.max(peak,Math.abs(sample))}
      return {rms:Math.max(-90,10*Math.log10(power/samples.length)),peak:Math.max(-90,20*Math.log10(peak))};
    }
    function level(analyser:AnalyserNode){
      analyser.getFloatTimeDomainData(samples);
      let power=0;
      for(const sample of samples) power+=sample*sample;
      return Math.max(-90,10*Math.log10(power/samples.length));
    }
    return {
      ctx, track, mode,
      captureLabel: captured.label,
      captureSettings: captured.getSettings(),
      recordPreview: (abort: AbortSignal, onStart: () => void) => recordVoicePreview(mono, meter, ctx, abort, onStart),
      setGain: (value: number) => gain.gain.setTargetAtTime(value, ctx.currentTime, 0.01),
      setDelay: (value: number) => { delay.delayTime.value = value; },
      // Keep the tail of local tests out of the delay and denoiser buffers
      // when reopening the gate, including after a quick off/on transition.
      endTest:()=>{resumeAt=ctx.currentTime+.18},
      setSending: (enabled: boolean, fromPtt = false) => {
        const now = ctx.currentTime;
        gate.gain.cancelScheduledValues(now);
        if (!enabled) track.enabled = false;
        // Flush audio captured before key-down from the model and playout buffers.
        const delay = enabled ? Math.max(resumeAt-now,fromPtt && noise ? 0.075 : 0) : 0;
        gate.gain.setValueAtTime(enabled && !delay ? 1 : 0, now);
        if (delay) gate.gain.setValueAtTime(1, now + delay);
        if (enabled) track.enabled = true;
      },
      inputLevel: () => level(detector),
      readInput: () => reading(detector),
      reduction: () => limiter.reduction,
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
