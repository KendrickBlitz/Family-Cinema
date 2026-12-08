import { useEffect, useRef, useState, useCallback } from 'react';
import {
  ExternalE2EEKeyProvider,
  isE2EESupported,
  Room,
  RoomEvent,
  Track,
  type LocalAudioTrack,
  type Participant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type RemoteParticipant,
  type TrackProcessor,
  type AudioProcessorOptions,
} from 'livekit-client';
import { RnnoiseWorkletNode, loadRnnoise } from '@sapphi-red/web-noise-suppressor';
import rnnoiseWorkletPath from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url';
import rnnoiseWasmPath from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url';
import rnnoiseSimdWasmPath from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url';
import type { Socket } from 'socket.io-client';
import {
  getSeatPosition3D,
  type DenoiseMode,
  type ScreenSharePublishConfig,
  type TheaterMember,
} from '../types';

class RnnoiseTrackProcessor implements TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  name = 'rnnoise-wasm-processor';
  processedTrack?: MediaStreamTrack;
  private ctx?: AudioContext;
  private workletNode?: RnnoiseWorkletNode;
  private sourceNode?: MediaStreamAudioSourceNode;
  private destNode?: MediaStreamAudioDestinationNode;

  async init(opts: AudioProcessorOptions): Promise<void> {
    this.ctx = opts.audioContext || new AudioContext({ sampleRate: 48000 });
    const wasmBinary = await loadRnnoise({
      url: rnnoiseWasmPath,
      simdUrl: rnnoiseSimdWasmPath,
    });
    await this.ctx.audioWorklet.addModule(rnnoiseWorkletPath);

    this.sourceNode = this.ctx.createMediaStreamSource(new MediaStream([opts.track]));
    this.workletNode = new RnnoiseWorkletNode(this.ctx, {
      wasmBinary,
      maxChannels: 1,
    });
    this.destNode = this.ctx.createMediaStreamDestination();

    this.sourceNode.connect(this.workletNode);
    this.workletNode.connect(this.destNode);
    this.processedTrack = this.destNode.stream.getAudioTracks()[0];
  }

  async restart(opts: AudioProcessorOptions): Promise<void> {
    await this.destroy();
    await this.init(opts);
  }

  async destroy(): Promise<void> {
    this.sourceNode?.disconnect();
    this.workletNode?.disconnect();
    this.workletNode?.destroy();
    this.processedTrack?.stop();
  }
}

interface RemoteAudioPipeline {
  keepAliveEl: HTMLAudioElement;
  source: MediaStreamAudioSourceNode;
  gain: GainNode;
  panner: PannerNode;
}

interface ScreenShareAudioMixer {
  ctx: AudioContext;
  source: MediaStreamAudioSourceNode;
  gainNode: GainNode;
  limiter: DynamicsCompressorNode;
  analyser: AnalyserNode;
  dest: MediaStreamAudioDestinationNode;
  rafId: number;
}

interface UseVoiceAndScreenParams {
  livekitUrl: string | null;
  livekitToken: string | null;
  e2eePassphrase: string;
  e2eeRequired: boolean;
  socket: Socket | null;
  screenVideoRef: React.RefObject<HTMLVideoElement | null>;
  members: TheaterMember[];
  myUserId: string | null;
  masterVoiceVolume: number;
  screenAudioVolume: number;
  spatialAudioEnabled: boolean;
  autoDucking: boolean;
}

export function useVoiceAndScreen({
  livekitUrl,
  livekitToken,
  e2eePassphrase,
  e2eeRequired,
  socket,
  screenVideoRef,
  members,
  myUserId,
  masterVoiceVolume,
  screenAudioVolume,
  spatialAudioEnabled,
  autoDucking,
}: UseVoiceAndScreenParams) {
  const roomRef = useRef<Room | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  // Chromium AEC 修复 (crbug.com/687574)：Web Audio 空间音效必须经由 MediaStreamAudioDestinationNode -> <audio> 输出，
  // 浏览器回声消除引擎才能拿到参考信号，彻底杜绝说话回声
  const spatialOutDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const spatialOutElRef = useRef<HTMLAudioElement | null>(null);
  const remoteAudioMap = useRef<Map<string, RemoteAudioPipeline>>(new Map());
  const screenAudioEls = useRef<Map<string, HTMLAudioElement>>(new Map());

  // OBS-style screen share local media & pre-publish audio mixer refs
  const rawScreenStreamRef = useRef<MediaStream | null>(null);
  const publishedScreenVideoTrackRef = useRef<MediaStreamTrack | null>(null);
  const publishedScreenAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  const screenMixerRef = useRef<ScreenShareAudioMixer | null>(null);

  const [connected, setConnected] = useState(false);
  const [e2eeMediaActive, setE2eeMediaActive] = useState(false);
  const [e2eeError, setE2eeError] = useState<string | null>(null);
  const [micEnabled, setMicEnabled] = useState(false);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [screenAudioGain, setScreenAudioGainState] = useState(1.0);
  const [screenAudioMuted, setScreenAudioMutedState] = useState(false);
  const [screenAudioLevel, setScreenAudioLevel] = useState(0);
  const [screenCaptureInfo, setScreenCaptureInfo] = useState<{
    sourceName: string;
    width: number;
    height: number;
    fps: number;
    hasAudio: boolean;
  } | null>(null);

  const [denoiseMode, setDenoiseMode] = useState<DenoiseMode>('rnnoise');
  const [denoiseStatus, setDenoiseStatus] = useState('AI 深度降噪待命');
  const [activeSpeakers, setActiveSpeakers] = useState<string[]>([]);
  const [isSomeoneSpeaking, setIsSomeoneSpeaking] = useState(false);
  const [memberVolumes, setMemberVolumes] = useState<Record<string, number>>({});

  const speakCooldownTimer = useRef<number | null>(null);

  const ensureAudioContext = useCallback(() => {
    if (!audioCtxRef.current) {
      audioCtxRef.current = new AudioContext();
    }
    if (audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {});
    }
    if (!spatialOutDestRef.current) {
      const dest = audioCtxRef.current.createMediaStreamDestination();
      spatialOutDestRef.current = dest;
      const el = document.createElement('audio');
      el.autoplay = true;
      el.srcObject = dest.stream;
      el.style.display = 'none';
      document.body.appendChild(el);
      el.play().catch(() => {});
      spatialOutElRef.current = el;
    } else if (spatialOutElRef.current?.paused) {
      spatialOutElRef.current.play().catch(() => {});
    }
    return audioCtxRef.current;
  }, []);

  const cleanupScreenMixer = useCallback(() => {
    const mixer = screenMixerRef.current;
    if (mixer) {
      cancelAnimationFrame(mixer.rafId);
      try {
        mixer.source.disconnect();
        mixer.gainNode.disconnect();
        mixer.limiter.disconnect();
        mixer.analyser.disconnect();
        mixer.ctx.close().catch(() => {});
      } catch {}
      screenMixerRef.current = null;
    }
    setScreenAudioLevel(0);
  }, []);

  const stopScreenShare = useCallback(async () => {
    const room = roomRef.current;
    if (room) {
      if (publishedScreenVideoTrackRef.current) {
        await room.localParticipant
          .unpublishTrack(publishedScreenVideoTrackRef.current, true)
          .catch(() => {});
      }
      if (publishedScreenAudioTrackRef.current) {
        await room.localParticipant
          .unpublishTrack(publishedScreenAudioTrackRef.current, true)
          .catch(() => {});
      }
    }
    publishedScreenVideoTrackRef.current?.stop();
    publishedScreenVideoTrackRef.current = null;
    publishedScreenAudioTrackRef.current?.stop();
    publishedScreenAudioTrackRef.current = null;

    rawScreenStreamRef.current?.getTracks().forEach((t) => t.stop());
    rawScreenStreamRef.current = null;
    cleanupScreenMixer();

    if (screenVideoRef.current) {
      screenVideoRef.current.srcObject = null;
    }
    setIsScreenSharing(false);
    setScreenCaptureInfo(null);
    socket?.emit('screenshare:announce', { active: false });
  }, [cleanupScreenMixer, screenVideoRef, socket]);

  const attachRemoteMicTrack = useCallback(
    (participantId: string, track: RemoteTrack) => {
      const mediaStreamTrack = track.mediaStreamTrack;
      if (!mediaStreamTrack) return;

      const prev = remoteAudioMap.current.get(participantId);
      if (prev) {
        prev.source.disconnect();
        prev.gain.disconnect();
        prev.panner.disconnect();
        prev.keepAliveEl.pause();
        prev.keepAliveEl.srcObject = null;
        prev.keepAliveEl.remove();
      }

      const keepAliveEl = track.attach() as HTMLAudioElement;
      keepAliveEl.autoplay = true;
      keepAliveEl.style.display = 'none';
      document.body.appendChild(keepAliveEl);

      const ctx = ensureAudioContext();
      const source = ctx.createMediaStreamSource(new MediaStream([mediaStreamTrack]));
      const gain = ctx.createGain();
      const panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 2.0;
      panner.maxDistance = 25.0;
      panner.rolloffFactor = 0.75;

      const userVol = memberVolumes[participantId] ?? 1.0;
      const effVol = Math.max(0, Math.min(2, userVol * masterVoiceVolume));

      if (spatialAudioEnabled && spatialOutDestRef.current) {
        keepAliveEl.muted = true;
        gain.gain.value = effVol;
      } else {
        // 关闭 3D 空间音效时直通原生 <audio> 播放，零延迟 + 100% 原生硬件回声消除
        keepAliveEl.muted = false;
        keepAliveEl.volume = Math.min(1, effVol);
        gain.gain.value = 0;
      }
      keepAliveEl.play().catch(() => {});

      source.connect(gain);
      gain.connect(panner);
      if (spatialOutDestRef.current) {
        panner.connect(spatialOutDestRef.current);
      }

      remoteAudioMap.current.set(participantId, { keepAliveEl, source, gain, panner });
    },
    [ensureAudioContext, masterVoiceVolume, memberVolumes, spatialAudioEnabled]
  );

  useEffect(() => {
    const myMember = members.find((m) => m.userId === myUserId);
    const myPos = myMember?.seatId ? getSeatPosition3D(myMember.seatId) : [0, 0.6, 0.35];

    for (const [uid, pipe] of remoteAudioMap.current.entries()) {
      const individualVol = memberVolumes[uid] ?? 1.0;
      const effVol = Math.max(0, Math.min(2, individualVol * masterVoiceVolume));

      if (!spatialAudioEnabled) {
        pipe.gain.gain.value = 0;
        pipe.keepAliveEl.muted = false;
        pipe.keepAliveEl.volume = Math.min(1, effVol);
      } else {
        pipe.keepAliveEl.muted = true;
        pipe.gain.gain.value = effVol;
        const targetMember = members.find((m) => m.userId === uid);
        const targetPos = targetMember?.seatId
          ? getSeatPosition3D(targetMember.seatId)
          : [0, 0.6, -1.5];
        pipe.panner.positionX.value = targetPos[0] - myPos[0];
        pipe.panner.positionY.value = targetPos[1] - myPos[1];
        pipe.panner.positionZ.value = targetPos[2] - myPos[2];
      }
    }
  }, [members, myUserId, masterVoiceVolume, memberVolumes, spatialAudioEnabled]);

  useEffect(() => {
    const factor = autoDucking && isSomeoneSpeaking ? 0.35 : 1.0;
    for (const el of screenAudioEls.current.values()) {
      el.volume = Math.max(0, Math.min(1, screenAudioVolume * factor));
    }
  }, [screenAudioVolume, autoDucking, isSomeoneSpeaking]);

  useEffect(() => {
    if (!livekitUrl || !livekitToken) return;

    let cancelled = false;
    let e2eeWorker: Worker | null = null;
    const useE2ee = Boolean(e2eePassphrase);

    if (useE2ee && !isE2EESupported()) {
      setE2eeError(
        '当前浏览器不支持 WebRTC 帧级端到端加密，为防云端泄密已阻断音视频连接，请使用桌面端或现代 Chromium/Safari 浏览器'
      );
      if (e2eeRequired) return;
    } else {
      setE2eeError(null);
    }

    const keyProvider = useE2ee && isE2EESupported() ? new ExternalE2EEKeyProvider() : null;
    if (keyProvider) {
      e2eeWorker = new Worker(new URL('livekit-client/e2ee-worker', import.meta.url));
    }

    const room = new Room({
      // 禁用 adaptiveStream 与 dynacast：3D 银幕通过离屏 <video> 喂给 WebGL VideoTexture 且投屏为单层无 simulcast，
      // 避免 LiveKit 误判不可见或瞬时暂停推送导致静止帧
      adaptiveStream: false,
      dynacast: false,
      ...(keyProvider && e2eeWorker
        ? {
            e2ee: {
              keyProvider,
              worker: e2eeWorker,
            },
          }
        : {}),
      audioCaptureDefaults: {
        echoCancellation: true,
        autoGainControl: true,
        noiseSuppression: false,
      },
    });
    roomRef.current = room;

    room.on(RoomEvent.Connected, () => setConnected(true));
    room.on(RoomEvent.Disconnected, () => {
      setConnected(false);
      setE2eeMediaActive(false);
      setMicEnabled(false);
      setIsScreenSharing(false);
      setScreenCaptureInfo(null);
      cleanupScreenMixer();
    });

    room.on(RoomEvent.EncryptionError, () => {
      setE2eeError('检测到端到端密钥不匹配！请确认你和房主填写了完全一致的 E2EE 暗语');
    });

    room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
      const ids = speakers.map((s) => s.identity);
      setActiveSpeakers(ids);

      if (ids.length > 0) {
        if (speakCooldownTimer.current) {
          window.clearTimeout(speakCooldownTimer.current);
          speakCooldownTimer.current = null;
        }
        setIsSomeoneSpeaking(true);
      } else {
        speakCooldownTimer.current = window.setTimeout(() => {
          setIsSomeoneSpeaking(false);
        }, 600);
      }
    });

    room.on(
      RoomEvent.TrackSubscribed,
      (track: RemoteTrack, pub: RemoteTrackPublication, participant: RemoteParticipant) => {
        if (pub.source === Track.Source.Microphone && track.kind === Track.Kind.Audio) {
          attachRemoteMicTrack(participant.identity, track);
        } else if (pub.source === Track.Source.ScreenShare && track.kind === Track.Kind.Video) {
          if (screenVideoRef.current) {
            screenVideoRef.current.muted = true;
            screenVideoRef.current.autoplay = true;
            screenVideoRef.current.playsInline = true;
            track.attach(screenVideoRef.current);
            screenVideoRef.current.play().catch(() => {});
          }
        } else if (pub.source === Track.Source.ScreenShareAudio && track.kind === Track.Kind.Audio) {
          const el = track.attach() as HTMLAudioElement;
          el.volume = screenAudioVolume;
          el.play().catch(() => {});
          screenAudioEls.current.set(participant.identity, el);
        }
      }
    );

    room.on(
      RoomEvent.TrackUnsubscribed,
      (track: RemoteTrack, pub: RemoteTrackPublication, participant: RemoteParticipant) => {
        track.detach();
        if (pub.source === Track.Source.Microphone) {
          const pipe = remoteAudioMap.current.get(participant.identity);
          if (pipe) {
            pipe.source.disconnect();
            pipe.gain.disconnect();
            pipe.panner.disconnect();
            pipe.keepAliveEl.pause();
            pipe.keepAliveEl.srcObject = null;
            pipe.keepAliveEl.remove();
            remoteAudioMap.current.delete(participant.identity);
          }
        } else if (pub.source === Track.Source.ScreenShareAudio) {
          screenAudioEls.current.delete(participant.identity);
        }
      }
    );

    room.on(RoomEvent.LocalTrackPublished, (pub) => {
      if (pub.source === Track.Source.ScreenShare && pub.videoTrack && screenVideoRef.current) {
        screenVideoRef.current.muted = true;
        screenVideoRef.current.autoplay = true;
        screenVideoRef.current.playsInline = true;
        pub.videoTrack.attach(screenVideoRef.current);
        screenVideoRef.current.play().catch(() => {});
      }
    });

    room.on(RoomEvent.LocalTrackUnpublished, (pub) => {
      if (pub.source === Track.Source.ScreenShare) {
        setIsScreenSharing(false);
        setScreenCaptureInfo(null);
        socket?.emit('screenshare:announce', { active: false });
      }
    });

    (async () => {
      try {
        if (keyProvider) {
          await keyProvider.setKey(e2eePassphrase);
          await room.setE2EEEnabled(true);
          if (!cancelled) setE2eeMediaActive(true);
        } else {
          setE2eeMediaActive(false);
        }
        if (!cancelled) {
          await room.connect(livekitUrl, livekitToken);
        }
      } catch (err) {
        console.error('LiveKit E2EE 连接异常:', err);
      }
    })();

    return () => {
      cancelled = true;
      for (const pipe of remoteAudioMap.current.values()) {
        pipe.source.disconnect();
        pipe.gain.disconnect();
        pipe.panner.disconnect();
        pipe.keepAliveEl.pause();
        pipe.keepAliveEl.srcObject = null;
        pipe.keepAliveEl.remove();
      }
      remoteAudioMap.current.clear();
      if (spatialOutElRef.current) {
        spatialOutElRef.current.pause();
        spatialOutElRef.current.srcObject = null;
        spatialOutElRef.current.remove();
        spatialOutElRef.current = null;
      }
      spatialOutDestRef.current = null;
      screenAudioEls.current.clear();
      rawScreenStreamRef.current?.getTracks().forEach((t) => t.stop());
      rawScreenStreamRef.current = null;
      cleanupScreenMixer();
      room.disconnect();
      e2eeWorker?.terminate();
      roomRef.current = null;
    };
  }, [livekitUrl, livekitToken, e2eePassphrase, e2eeRequired, cleanupScreenMixer]);

  const applyDenoiseModeToTrack = useCallback(async (mode: DenoiseMode) => {
    const room = roomRef.current;
    if (!room) return;
    const pub = room.localParticipant.getTrackPublication(Track.Source.Microphone);
    const audioTrack = pub?.audioTrack as LocalAudioTrack | undefined;
    if (!audioTrack) return;

    await audioTrack.stopProcessor().catch(() => {});

    if (mode === 'rnnoise') {
      try {
        await audioTrack.restartTrack({
          echoCancellation: true,
          autoGainControl: true,
          noiseSuppression: false,
        });
        await audioTrack.setProcessor(new RnnoiseTrackProcessor());
        setDenoiseStatus('RNNoise AI 深度降噪运行中');
      } catch (err) {
        console.warn('RNNoise WASM 启用失败，回退浏览器降噪:', err);
        await audioTrack.restartTrack({
          echoCancellation: true,
          autoGainControl: true,
          noiseSuppression: true,
        });
        setDenoiseStatus('浏览器原生降噪（回退保护）');
      }
    } else {
      await audioTrack.restartTrack({
        echoCancellation: mode === 'browser',
        autoGainControl: mode === 'browser',
        noiseSuppression: mode === 'browser',
      });
      setDenoiseStatus(mode === 'browser' ? '浏览器标准降噪' : '原声高保真直通');
    }
  }, []);

  const setMicActive = useCallback(
    async (enable: boolean) => {
      const room = roomRef.current;
      if (!room) return;
      ensureAudioContext();
      await room.localParticipant.setMicrophoneEnabled(enable, {
        echoCancellation: true,
        autoGainControl: true,
        noiseSuppression: denoiseMode === 'browser',
      });
      setMicEnabled(enable);
      if (enable) {
        await applyDenoiseModeToTrack(denoiseMode);
      }
    },
    [denoiseMode, applyDenoiseModeToTrack, ensureAudioContext]
  );

  const toggleMic = useCallback(async () => {
    await setMicActive(!micEnabled);
  }, [micEnabled, setMicActive]);

  const switchDenoiseMode = useCallback(
    async (mode: DenoiseMode) => {
      setDenoiseMode(mode);
      if (micEnabled) {
        await applyDenoiseModeToTrack(mode);
      }
    },
    [micEnabled, applyDenoiseModeToTrack]
  );

  /**
   * OBS 风格高级投屏：支持指定屏幕/窗口采集、分辨率/FPS/码率/内容提示、推流前独立音量增益+防爆音限幅+实时电平表
   */
  const startScreenShare = useCallback(
    async (config: ScreenSharePublishConfig): Promise<{ ok: boolean; error?: string }> => {
      const room = roomRef.current;
      if (!room || !connected) {
        return { ok: false, error: 'LiveKit 音视频引擎未连接，请确认服务器已开启 LiveKit (端口 7880)' };
      }

      try {
        await stopScreenShare();

        if (window.syncstageDesktop?.prepareCapture) {
          await window.syncstageDesktop.prepareCapture({
            sourceId: config.sourceId,
            audioMode: config.audioMode,
          });
        }

        const resMap = {
          '720p': { width: 1280, height: 720 },
          '1080p': { width: 1920, height: 1080 },
          '1440p': { width: 2560, height: 1440 },
        };
        const targetRes = resMap[config.resolution] || resMap['1080p'];

        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            width: { ideal: targetRes.width },
            height: { ideal: targetRes.height },
            frameRate: { ideal: config.fps, max: config.fps },
          },
          audio:
            config.audioMode === 'system'
              ? {
                  echoCancellation: false,
                  noiseSuppression: false,
                  autoGainControl: false,
                }
              : false,
        });

        rawScreenStreamRef.current = stream;
        const videoTrack = stream.getVideoTracks()[0];
        if (!videoTrack) {
          stream.getTracks().forEach((t) => t.stop());
          return { ok: false, error: '未获取到有效画面轨' };
        }

        try {
          videoTrack.contentHint = config.contentHint;
        } catch {}

        videoTrack.onended = () => {
          stopScreenShare();
        };

        publishedScreenVideoTrackRef.current = videoTrack;
        await room.localParticipant.publishTrack(videoTrack, {
          source: Track.Source.ScreenShare,
          simulcast: false,
          videoEncoding: {
            maxBitrate: Math.max(800, config.maxBitrateKbps) * 1000,
            maxFramerate: config.fps,
          },
          degradationPreference:
            config.contentHint === 'detail' ? 'maintain-resolution' : 'maintain-framerate',
        });

        // 本地无回声预览已由 RoomEvent.LocalTrackPublished 统一 attach，避免重复覆盖 srcObject 打断播放管线
        if (screenVideoRef.current && !screenVideoRef.current.srcObject) {
          screenVideoRef.current.muted = true;
          screenVideoRef.current.autoplay = true;
          screenVideoRef.current.srcObject = new MediaStream([videoTrack]);
          screenVideoRef.current.play().catch(() => {});
        }

        // OBS 风格推流前音频混音管线：GainNode（独立音量/静音）→ DynamicsCompressorNode（防爆音限幅）→ AnalyserNode（实时电平表）
        const rawAudioTrack = stream.getAudioTracks()[0];
        let hasAudio = false;
        setScreenAudioGainState(config.audioGain);
        setScreenAudioMutedState(config.audioMuted);

        if (rawAudioTrack && config.audioMode === 'system') {
          hasAudio = true;
          const mixCtx = new AudioContext({ sampleRate: 48000 });
          const source = mixCtx.createMediaStreamSource(new MediaStream([rawAudioTrack]));
          const gainNode = mixCtx.createGain();
          gainNode.gain.value = config.audioMuted ? 0 : Math.max(0, Math.min(2, config.audioGain));

          const limiter = mixCtx.createDynamicsCompressor();
          limiter.threshold.value = -2;
          limiter.knee.value = 6;
          limiter.ratio.value = 12;
          limiter.attack.value = 0.003;
          limiter.release.value = 0.1;

          const analyser = mixCtx.createAnalyser();
          analyser.fftSize = 256;

          const dest = mixCtx.createMediaStreamDestination();
          source.connect(gainNode);
          gainNode.connect(limiter);
          limiter.connect(analyser);
          limiter.connect(dest);

          const dataArr = new Uint8Array(analyser.fftSize);
          let rafId = 0;
          const tickMeter = () => {
            rafId = requestAnimationFrame(tickMeter);
            analyser.getByteTimeDomainData(dataArr);
            let sumSq = 0;
            for (let i = 0; i < dataArr.length; i++) {
              const v = (dataArr[i] - 128) / 128;
              sumSq += v * v;
            }
            const rms = Math.sqrt(sumSq / dataArr.length);
            setScreenAudioLevel(Math.min(1, rms * 2.6));
          };
          rafId = requestAnimationFrame(tickMeter);
          screenMixerRef.current = {
            ctx: mixCtx,
            source,
            gainNode,
            limiter,
            analyser,
            dest,
            rafId,
          };

          const processedAudioTrack = dest.stream.getAudioTracks()[0];
          if (processedAudioTrack) {
            publishedScreenAudioTrackRef.current = processedAudioTrack;
            await room.localParticipant.publishTrack(processedAudioTrack, {
              source: Track.Source.ScreenShareAudio,
              dtx: false,
              red: true,
              audioPreset: { maxBitrate: 128_000 },
            });
          }
        }

        const settings = videoTrack.getSettings();
        setScreenCaptureInfo({
          sourceName: config.sourceName || videoTrack.label || '共享画面',
          width: settings.width || targetRes.width,
          height: settings.height || targetRes.height,
          fps: Math.round(settings.frameRate || config.fps),
          hasAudio,
        });

        setIsScreenSharing(true);
        socket?.emit('room:set_screen_transform', config.transform);
        socket?.emit('screenshare:announce', { active: true });
        return { ok: true };
      } catch (err) {
        await stopScreenShare();
        return {
          ok: false,
          error: err instanceof Error ? err.message : '取消或无法开启桌面投屏',
        };
      }
    },
    [connected, screenVideoRef, socket, stopScreenShare]
  );

  const setScreenAudioGain = useCallback(
    (gain: number) => {
      const clamped = Math.max(0, Math.min(2, gain));
      setScreenAudioGainState(clamped);
      if (screenMixerRef.current && !screenAudioMuted) {
        screenMixerRef.current.gainNode.gain.setTargetAtTime(
          clamped,
          screenMixerRef.current.ctx.currentTime,
          0.02
        );
      }
    },
    [screenAudioMuted]
  );

  const setScreenAudioMuted = useCallback(
    (muted: boolean) => {
      setScreenAudioMutedState(muted);
      if (screenMixerRef.current) {
        screenMixerRef.current.gainNode.gain.setTargetAtTime(
          muted ? 0 : screenAudioGain,
          screenMixerRef.current.ctx.currentTime,
          0.02
        );
      }
    },
    [screenAudioGain]
  );

  const setIndividualVolume = useCallback((userId: string, vol: number) => {
    setMemberVolumes((prev) => ({ ...prev, [userId]: vol }));
  }, []);

  return {
    connected,
    e2eeMediaActive,
    e2eeError,
    micEnabled,
    setMicActive,
    toggleMic,
    isScreenSharing,
    startScreenShare,
    stopScreenShare,
    screenAudioGain,
    setScreenAudioGain,
    screenAudioMuted,
    setScreenAudioMuted,
    screenAudioLevel,
    screenCaptureInfo,
    denoiseMode,
    denoiseStatus,
    switchDenoiseMode,
    activeSpeakers,
    isSomeoneSpeaking,
    memberVolumes,
    setIndividualVolume,
    unlockAudio: ensureAudioContext,
  };
}
