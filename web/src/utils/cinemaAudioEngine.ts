import { getSeatPosition3D } from '../types';
import { createRemoteAudioInput } from './remoteAudioInput';

/**
 * 3D 电影院拟真多声道环绕声引擎（5 只固定影院音箱 + 轻度放映厅声学混响 + 无缝直通开关）
 *
 * 固定音箱坐标与 Theater3DStage.tsx 建筑严格对齐（观众朝向 -Z 银幕，-X 为左，+X 为右）：
 *  - FL 前左主箱:   (-5.2, 3.2, -8.5)
 *  - FC 银幕中置:   ( 0.0, 3.05, -8.8)
 *  - FR 前右主箱:   (+5.2, 3.2, -8.5)
 *  - SL 左侧墙环绕: (-6.8, 3.0, +0.2)
 *  - SR 右侧墙环绕: (+6.8, 3.0, +0.2)
 *
 * 关闭拟真音效时：100% 原生平衡立体声直通（零音染、零混响）。
 * 开启拟真音效时：声音从影院四周固定音箱发出，并随你当前所坐座位产生真实的声场方位与距离感微变。
 */

interface CinemaSpeakerSpec {
  id: 'FL' | 'FC' | 'FR' | 'SL' | 'SR';
  pos: [number, number, number];
}

const CINEMA_SPEAKERS: CinemaSpeakerSpec[] = [
  { id: 'FL', pos: [-5.2, 3.2, -8.5] },
  { id: 'FC', pos: [0.0, 3.05, -8.8] },
  { id: 'FR', pos: [5.2, 3.2, -8.5] },
  { id: 'SL', pos: [-6.8, 3.0, 0.2] },
  { id: 'SR', pos: [6.8, 3.0, 0.2] },
];

function createTheaterImpulseResponse(ctx: AudioContext): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const durationSec = 0.52;
  const length = Math.floor(sampleRate * durationSec);
  const ir = ctx.createBuffer(2, length, sampleRate);

  // 合成温和、高吸音私人影院脉冲响应（干净早期反射 + 柔和低频衰减，绝不浑浊）
  for (let ch = 0; ch < 2; ch++) {
    const data = ir.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const t = i / sampleRate;
      const env = Math.pow(1 - t / durationSec, 2.8) * Math.exp(-t * 5.2);
      const white = Math.random() * 2 - 1;
      // 温和低通，模拟影院绒布与吸音墙面
      lp = lp * 0.72 + white * 0.28;
      // 留出 14ms 预延迟避免掩蔽对白清晰度
      const preDelay = t < 0.014 ? 0 : 1;
      data[i] = lp * env * preDelay * 0.45;
    }
  }
  return ir;
}

export class CinemaAudioEngine {
  private ctx: AudioContext | null = null;
  private outDest: MediaStreamAudioDestinationNode | null = null;
  private outEl: HTMLAudioElement | null = null;
  private inputBus: GainNode | null = null;
  private dryGain: GainNode | null = null;
  private cinemaGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private panners = new Map<string, PannerNode>();

  private attachedMediaElements = new WeakSet<HTMLMediaElement>();
  private mediaElementSources = new Map<HTMLMediaElement, MediaElementAudioSourceNode>();
  private streamSources = new Map<
    string,
    { source: MediaStreamAudioSourceNode; gain: GainNode; delay?:DelayNode; input: ReturnType<typeof createRemoteAudioInput> }
  >();

  private enabled = false;
  private seatId: number | null = 11;
  private volume = 0.85;

  private initGraph(): AudioContext {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      if (this.outEl?.paused) {
        this.outEl.play().catch(() => {});
      }
      return this.ctx;
    }

    const ctx = new AudioContext();
    this.ctx = ctx;

    // 显式锁定标准右手坐标系听者朝向（面朝 -Z 银幕，+X 严格为右侧，-X 严格为左侧）
    try {
      const l = ctx.listener;
      if (l.positionX) {
        l.positionX.value = 0;
        l.positionY.value = 0;
        l.positionZ.value = 0;
        l.forwardX.value = 0;
        l.forwardY.value = 0;
        l.forwardZ.value = -1;
        l.upX.value = 0;
        l.upY.value = 1;
        l.upZ.value = 0;
      } else {
        l.setPosition(0, 0, 0);
        l.setOrientation(0, 0, -1, 0, 1, 0);
      }
    } catch {}

    // 输入总线强制双声道显式立体声（防止单声道流被误映射到纯左耳）
    const inputBus = ctx.createGain();
    inputBus.channelCount = 2;
    inputBus.channelCountMode = 'explicit';
    inputBus.channelInterpretation = 'speakers';
    this.inputBus = inputBus;

    const dryGain = ctx.createGain();
    dryGain.gain.value = this.enabled ? 0 : 1;
    this.dryGain = dryGain;

    const cinemaGain = ctx.createGain();
    cinemaGain.gain.value = this.enabled ? 1 : 0;
    this.cinemaGain = cinemaGain;

    const masterGain = ctx.createGain();
    masterGain.gain.value = 1.0;
    this.masterGain = masterGain;

    // 路径 A：正常看视频直通立体声
    inputBus.connect(dryGain);
    dryGain.connect(masterGain);

    // 路径 B：拟真电影院 5 声道四周固定音箱 + 影院混响
    const splitter = ctx.createChannelSplitter(2);
    inputBus.connect(splitter);

    const makePanner = (spec: CinemaSpeakerSpec) => {
      const p = ctx.createPanner();
      p.panningModel = 'HRTF';
      p.distanceModel = 'inverse';
      p.refDistance = 5.5;
      p.maxDistance = 30.0;
      p.rolloffFactor = 0.32;
      this.panners.set(spec.id, p);
      return p;
    };

    const flPanner = makePanner(CINEMA_SPEAKERS[0]);
    const fcPanner = makePanner(CINEMA_SPEAKERS[1]);
    const frPanner = makePanner(CINEMA_SPEAKERS[2]);
    const slPanner = makePanner(CINEMA_SPEAKERS[3]);
    const srPanner = makePanner(CINEMA_SPEAKERS[4]);

    // 前置左右主箱（主力声场）
    const flGain = ctx.createGain();
    flGain.gain.value = 0.88;
    const frGain = ctx.createGain();
    frGain.gain.value = 0.88;
    splitter.connect(flGain, 0);
    splitter.connect(frGain, 1);
    flGain.connect(flPanner);
    frGain.connect(frPanner);

    // 银幕中置锚点（确保坐偏座时人声对白仍稳固落在银幕正中）
    const fcGain = ctx.createGain();
    fcGain.gain.value = 0.22;
    splitter.connect(fcGain, 0);
    splitter.connect(fcGain, 1);
    fcGain.connect(fcPanner);

    // 两侧墙环绕箱（16/18ms 哈斯延迟 + 柔和高频滚降，营造影院四面环绕包围感）
    const slDelay = ctx.createDelay(0.05);
    slDelay.delayTime.value = 0.016;
    const slFilter = ctx.createBiquadFilter();
    slFilter.type = 'lowpass';
    slFilter.frequency.value = 6500;
    const slGain = ctx.createGain();
    slGain.gain.value = 0.26;
    splitter.connect(slDelay, 0);
    slDelay.connect(slFilter);
    slFilter.connect(slGain);
    slGain.connect(slPanner);

    const srDelay = ctx.createDelay(0.05);
    srDelay.delayTime.value = 0.018;
    const srFilter = ctx.createBiquadFilter();
    srFilter.type = 'lowpass';
    srFilter.frequency.value = 6500;
    const srGain = ctx.createGain();
    srGain.gain.value = 0.26;
    splitter.connect(srDelay, 1);
    srDelay.connect(srFilter);
    srFilter.connect(srGain);
    srGain.connect(srPanner);

    flPanner.connect(cinemaGain);
    fcPanner.connect(cinemaGain);
    frPanner.connect(cinemaGain);
    slPanner.connect(cinemaGain);
    srPanner.connect(cinemaGain);

    // 轻度放映厅空间混响
    const convolver = ctx.createConvolver();
    convolver.buffer = createTheaterImpulseResponse(ctx);
    const reverbGain = ctx.createGain();
    reverbGain.gain.value = 0.12;
    inputBus.connect(convolver);
    convolver.connect(reverbGain);
    reverbGain.connect(cinemaGain);

    // 柔和限幅防叠加削波
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1.5;
    limiter.knee.value = 6;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.12;

    cinemaGain.connect(limiter);
    limiter.connect(masterGain);

    // 经由 MediaStreamAudioDestinationNode -> <audio> 输出，保持 Chromium 硬件 AEC 参考链路畅通
    const dest = ctx.createMediaStreamDestination();
    dest.channelCount = 2;
    masterGain.connect(dest);
    this.outDest = dest;

    const el = document.createElement('audio');
    el.autoplay = true;
    el.srcObject = dest.stream;
    el.style.display = 'none';
    document.body.appendChild(el);
    el.play().catch(() => {});
    this.outEl = el;

    this.applySeatPositions();
    return ctx;
  }

  private applySeatPositions() {
    if (!this.ctx) return;
    const myPos = this.seatId ? getSeatPosition3D(this.seatId) : [0, 0.58, 0.35];
    const myEarY = myPos[1] + 0.86;
    const now = this.ctx.currentTime;

    for (const spec of CINEMA_SPEAKERS) {
      const p = this.panners.get(spec.id);
      if (!p) continue;
      const dx = spec.pos[0] - myPos[0];
      const dy = spec.pos[1] - myEarY;
      const dz = spec.pos[2] - myPos[2];
      p.positionX.setTargetAtTime(dx, now, 0.05);
      p.positionY.setTargetAtTime(dy, now, 0.05);
      p.positionZ.setTargetAtTime(dz, now, 0.05);
    }
  }

  public unlock() {
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (this.outEl?.paused) {
      this.outEl.play().catch(() => {});
    }
  }

  public setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (!this.ctx || !this.dryGain || !this.cinemaGain) return;
    const now = this.ctx.currentTime;
    this.dryGain.gain.setTargetAtTime(enabled ? 0 : 1, now, 0.04);
    this.cinemaGain.gain.setTargetAtTime(enabled ? 1 : 0, now, 0.04);
  }

  public setSeatId(seatId: number | null) {
    this.seatId = seatId;
    this.applySeatPositions();
  }

  public setVolume(vol: number) {
    this.volume = Math.max(0, Math.min(1.5, vol));
    if (this.ctx) {
      const now = this.ctx.currentTime;
      for (const item of this.streamSources.values()) {
        item.gain.gain.setTargetAtTime(this.volume, now, 0.03);
      }
    }
  }

  /**
   * 挂载一个 MediaStream（例如 LiveKit ScreenShareAudio），彻底消除单声道偏耳与错误座位定位
   */
  public attachMediaStream(id: string, track: MediaStreamTrack) {
    this.detachMediaStream(id);
    const ctx = this.initGraph();
    if (!this.inputBus) return;
    const input = createRemoteAudioInput(track);
    const src = ctx.createMediaStreamSource(input.stream);
    const gain = ctx.createGain();
    gain.gain.value = this.volume;
    src.connect(gain);
    gain.connect(this.inputBus);
    this.streamSources.set(id, { source: src, gain, input });
  }

  // Insert a single delay only on opted-in screen audio. Never add a dry
  // parallel path and never touch the microphone graph or media elements.
  public delayScreen(id:string,ms:number) {
    const node=this.streamSources.get(id),ctx=this.ctx;
    if(!ctx||!node||!id.startsWith('screen_'))return;
    if(!node.delay){
      if(ms<=0)return;
      const delay=ctx.createDelay(.25);
      delay.delayTime.value=Math.min(170,ms)/1000;
      node.source.disconnect(node.gain);
      node.source.connect(delay);
      delay.connect(node.gain);
      node.delay=delay;
      return;
    }
    const param=node.delay.delayTime;
    param.setTargetAtTime(Math.max(0,Math.min(ms,170))/1000,ctx.currentTime,.24);
  }

  public detachMediaStream(id: string) {
    const existing = this.streamSources.get(id);
    if (!existing) return;
    try {
      existing.source.disconnect();
      existing.delay?.disconnect();
      existing.gain.disconnect();
    } catch {}
    existing.input.dispose();
    this.streamSources.delete(id);
  }

  /**
   * 挂载点播/直播/NAS 的 <video>/<audio> 元素（按需惰性接管，避免未开启拟真音效时干扰原生播放）
   */
  public attachMediaElement(el: HTMLMediaElement | null) {
    if (!el || this.attachedMediaElements.has(el)) return;
    try {
      const ctx = this.initGraph();
      if (!this.inputBus) return;
      const src = ctx.createMediaElementSource(el);
      src.connect(this.inputBus);
      this.attachedMediaElements.add(el);
      this.mediaElementSources.set(el, src);
    } catch (err) {
      console.warn('CinemaAudioEngine attachMediaElement skipped:', err);
    }
  }

  public isElementAttached(el: HTMLMediaElement | null): boolean {
    return Boolean(el && this.attachedMediaElements.has(el));
  }

  public detachAllMediaStreams() {
    for (const id of Array.from(this.streamSources.keys())) {
      this.detachMediaStream(id);
    }
  }

  public dispose() {
    this.detachAllMediaStreams();
    for (const src of this.mediaElementSources.values()) {
      try {
        src.disconnect();
      } catch {}
    }
    this.mediaElementSources.clear();
    if (this.outEl) {
      this.outEl.pause();
      this.outEl.srcObject = null;
      this.outEl.remove();
      this.outEl = null;
    }
    this.outDest = null;
    if (this.ctx && this.ctx.state !== 'closed') {
      this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.inputBus = null;
    this.dryGain = null;
    this.cinemaGain = null;
    this.masterGain = null;
    this.panners.clear();
  }
}
