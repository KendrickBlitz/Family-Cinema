import { gatherWindow } from './useNetworkProfile';
import { useScreenWatching } from './useScreenWatching';
import { ScreenAudience, type AudienceState } from '../utils/screenAudience';
import { cinemaUploads } from '../utils/cinemaVideoTexture';
import { TurnScreenRecovery, withTurnScreenStart } from '../utils/turnScreenRecovery';
import { UploadWindow } from '../utils/smartCodec';
import { NetworkSampler, estimateBudget, usableUpload, routeNames, type ExitChoice, type RoomNetwork } from '../utils/roomNetwork';
import { MediaRecovery, RoomSignal, renewMedia } from '../utils/mediaRecovery';
import { PairMedia, pairMedia, publishMedia, unpublishMedia, type MediaPath, type MemberPaths } from '../utils/pairMedia';
import { efficientReceiveMask, avcReceiveTier, receiveScreen, type DecodedScreen } from '../utils/webcodecsScreen';
import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  ExternalE2EEKeyProvider,
  ConnectionError,
  ConnectionErrorReason,
  isE2EESupported,
  Room,
  RoomEvent,
  Track,
  LocalVideoTrack,
  type Participant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type RemoteParticipant,
} from 'livekit-client';
import type { Socket } from 'socket.io-client';
import {
  getSeatPosition3D,
  type ScreenSharePublishConfig,
  type TheaterMember,
} from '../types';
import { publishNativeScreen, type NativeShare } from '../utils/nativeScreenShare';
import { useVoiceInput } from './useVoiceInput';
import { setVoiceOutput } from '../utils/voiceInput';
import { createVoicePlayback } from '../utils/voicePlayback';
import { createRemoteAudioInput } from '../utils/remoteAudioInput';
import { CinemaAudioEngine } from '../utils/cinemaAudioEngine';
import {
  probeVideoCodecCapabilities,
  resolvePublishVideoCodec,
} from '../utils/codecCapabilities';

import wasapiWorkletUrl from '../utils/wasapiPcmWorklet.js?url&no-inline';


interface RemoteAudioPipeline {
  input: ReturnType<typeof createRemoteAudioInput>;
  source: MediaStreamAudioSourceNode;
  track: MediaStreamTrack;
  playback: ReturnType<typeof createVoicePlayback>;
}

function updateVoice(pipe: RemoteAudioPipeline, uid: string, members: TheaterMember[], self: string | null, volume: number, spatial: boolean) {
  if (!spatial) {
    pipe.playback.update(volume);
    return;
  }
  const listener = members.find(m => m.userId === self)?.seatId;
  const speaker = members.find(m => m.userId === uid)?.seatId;
  const a = listener ? getSeatPosition3D(listener) : [0, 0.6, 0.35];
  const b = speaker ? getSeatPosition3D(speaker) : [0, 0.6, -1.5];
  pipe.playback.update(volume, [b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
}

function disposeVoice(pipe: RemoteAudioPipeline) {
  pipe.source.disconnect();
  pipe.playback.disconnect();
  pipe.input.dispose();
}

function directPreview(track:MediaStreamTrack) {
  const stream = new MediaStream([track]);
  return {
    attachedElements: [] as HTMLMediaElement[],
    attach(el:HTMLMediaElement) { el.srcObject=stream; this.attachedElements=[el]; },
    detach(el:HTMLMediaElement) { if (el.srcObject===stream) el.srcObject=null; this.attachedElements=[]; },
  };
}

interface ScreenShareAudioMixer {
  ctx: AudioContext;
  source: AudioNode;
  gainNode: GainNode;
  limiter: DynamicsCompressorNode;
  analyser: AnalyserNode;
  dest: MediaStreamAudioDestinationNode;
  meterTimerId: number;
  unsubWasapi?: () => void;
}

interface UseVoiceAndScreenParams {
  livekitUrl: string | null;
  livekitToken: string | null;
  e2eePassphrase: string;
  e2eeRequired: boolean;
  publicRoom?: boolean;
  preferDirect?: boolean;
  syncPlayout?: boolean;
  adaptiveRate?: boolean;
  treeBudget?: number;
  treeRole?: import('../utils/videoTree').TreeRole;
  socket: Socket | null;
  screenSharerIdentity?: string | null;
  screenVideoRef: React.RefObject<HTMLVideoElement | null>;
  directVideoRef?: React.RefObject<HTMLVideoElement | null>;
  primaryAudioRef?: React.RefObject<HTMLAudioElement | null>;
  members: TheaterMember[];
  myUserId: string | null;
  masterVoiceVolume: number;
  screenAudioVolume: number;
  spatialAudioEnabled: boolean;
  cinemaAudioEnabled: boolean;
  hasMediaElements?: boolean;
  autoDucking: boolean;
  levelMeterActive?: boolean;
}

export function useVoiceAndScreen({
  livekitUrl,
  livekitToken,
  e2eePassphrase,
  e2eeRequired,
  publicRoom = false,
  preferDirect,
  treeRole, treeBudget, syncPlayout, adaptiveRate,
  socket,
  screenVideoRef,
  screenSharerIdentity,
  directVideoRef,
  primaryAudioRef,
  members,
  myUserId,
  masterVoiceVolume,
  screenAudioVolume,
  spatialAudioEnabled,
  cinemaAudioEnabled,
  hasMediaElements = true,
  autoDucking,
  levelMeterActive = false,
}: UseVoiceAndScreenParams) {
  const roomRef = useRef<Room | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  // Chromium AEC 修复 (crbug.com/687574)：Web Audio 空间音效必须经由 MediaStreamAudioDestinationNode -> <audio> 输出，
  // 浏览器回声消除引擎才能拿到参考信号，彻底杜绝说话回声
  const spatialOutDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const spatialOutElRef = useRef<HTMLAudioElement | null>(null);
  const remoteAudioMap = useRef<Map<string, RemoteAudioPipeline>>(new Map());
  const cinemaEngineRef = useRef<CinemaAudioEngine | null>(null);
  const nativeShareRef = useRef<NativeShare | null>(null);
  const decodedScreenRef = useRef<DecodedScreen | null>(null);
  const remoteScreenTrackRef = useRef<RemoteTrack | null>(null);
  const sharerRef = useRef(screenSharerIdentity);
  sharerRef.current = screenSharerIdentity;
  const [screenNotice, setScreenNotice] = useState('');
  const closeNativeShare = useCallback(async () => {
    const share = nativeShareRef.current;
    nativeShareRef.current = null;
    await share?.close().catch(() => {});
  }, []);
  const statsTimerRef = useRef<number | null>(null);

  // OBS-style screen share local media & pre-publish audio mixer refs
  const rawScreenStreamRef = useRef<MediaStream | null>(null);
  const publishedScreenVideoTrackRef = useRef<MediaStreamTrack | null>(null);
  const publishedScreenAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  const screenMixerRef = useRef<ScreenShareAudioMixer | null>(null);

  const [routeLabels,setRouteLabels]=useState<Record<string,string>>({});
  const sampleNetwork = useMemo(()=>{
    let windowed=new UploadWindow();
    let lastRoom:Room|undefined;
    let sampler = new NetworkSampler();
    let budget=0;
    return async (probe?:number,exit?:ExitChoice):Promise<RoomNetwork>=>{
      const room=roomRef.current;
      const pair=room && pairMedia(room);
      if(!room) return {};
      if(lastRoom!==room){lastRoom=room;sampler=new NetworkSampler();budget=0;windowed=new UploadWindow()}
      const reports=pair ? await pair.connectionStats() : new Map<string,RTCStatsReport>();
      if(!pair){
        const manager=room.engine?.pcManager;
        await Promise.all([manager?.publisher,manager?.subscriber].map(async (pc,i)=>{
          const report=await pc?.getStats()?.catch(()=>undefined);
          if(report)reports.set(i?'subscribe':'publish',report);
        }));
      }
      if(room!==roomRef.current)return {};
      const stats={...sampler.sample(reports,cinemaUploads),links:sampler.links,
        server:sampler.server,video:pair?.topology(),viewers:pair?.watchSummary(),recovery:pair?.recovery()};
      if(pair){
        pair.observeRoutes(stats.links,stats.server?.rtt);
        const labels=Object.fromEntries(Object.entries(stats.links).map(([id,link])=>[id,routeNames[link.kind]]));
        setRouteLabels(before=>Object.keys(before).length===Object.keys(labels).length &&
          Object.keys(labels).every(id=>before[id]===labels[id]) ? before : labels);
      }
      if(!pair?.tree || !preferDirect)return stats;
      stats.sharedExit=exit?.shared??stats.sharedExit;
      const measured={...stats,probe,uplink:exit?.uplink};
      const estimate=usableUpload(measured,pair.rate?.compressed);
      const startupBudget=pair.playout && adaptiveRate ? windowed.sample(performance.now(),estimate,
        JSON.stringify([stats.sharedExit,exit?.uplink,Object.values(stats.links).map(link=>link.kind).sort()])) : estimate;
      // During streaming VideoTree already confirms three consecutive
      // capacity increases. Do not apply a second ramp to those samples.
      const sourceBudget=pair.tree.currentStream===undefined?startupBudget:estimate;
      pair.updateDistribution(sourceBudget,stats.links,stats.server?.rtt,stats.sharedExit,stats.loss,stats.rtt);
      if(treeRole!=='auto')return {...stats,sourceBudget};
      budget=treeBudget ? Math.min(treeBudget,sourceBudget??treeBudget) : estimateBudget(budget,measured);
      pair.tree?.setBudget(budget);
      return {...stats,budget,sourceBudget,automatic:!treeBudget};
    };
  },[treeRole,treeBudget,preferDirect,livekitToken,adaptiveRate]);
  const [treeStatus,setTreeStatus] = useState('');
  const [memberPaths,setMemberPaths] = useState<MemberPaths>({});
  const [mediaPath,setMediaPath] = useState<MediaPath>('relay');
  const [connected, setConnected] = useState(false);
  const [connectionError, setConnectionError] = useState('');
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const recoveryRef=useRef<MediaRecovery>();
  const smartSocket = preferDirect===undefined ? null : socket;
  const retryConnection = () => {
    if(recoveryRef.current)recoveryRef.current.retry();
    else setConnectionAttempt((attempt) => attempt + 1);
  };
  const voiceInput = useVoiceInput(roomRef, connected);
  const currentVoice = useRef(voiceInput);
  currentVoice.current = voiceInput;
  const resetVoiceInput = voiceInput.reset;
  const suspendVoiceInput = voiceInput.suspend;
  const voiceOutputId = useRef(voiceInput.settings.output);
  voiceOutputId.current = voiceInput.settings.output;
  const [outputError, setOutputError] = useState('');
  const outputRequest = useRef(Promise.resolve());
  const applyVoiceOutput = useCallback(async (element: HTMLAudioElement, device: string) => {
    outputRequest.current = outputRequest.current.then(async () => {
      if (voiceOutputId.current !== device || spatialOutElRef.current !== element) return;
      try {
        await setVoiceOutput(element, device);
        if (voiceOutputId.current === device) setOutputError('');
      } catch {
        if (voiceOutputId.current !== device) return;
        await setVoiceOutput(element, '').catch(() => {});
        if (voiceOutputId.current === device) setOutputError('所选语音输出不可用，正在使用系统默认设备');
      }
    });
    await outputRequest.current;
  }, []);
  useEffect(() => {
    if (spatialOutElRef.current) void applyVoiceOutput(spatialOutElRef.current, voiceInput.settings.output);
    else setOutputError('');
  }, [applyVoiceOutput, voiceInput.settings.output]);
  useEffect(() => {
    const refresh = () => {
      if (spatialOutElRef.current) void applyVoiceOutput(spatialOutElRef.current, voiceOutputId.current);
    };
    navigator.mediaDevices?.addEventListener('devicechange', refresh);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', refresh);
  }, [applyVoiceOutput]);
  const [e2eeMediaActive, setE2eeMediaActive] = useState(false);
  const [e2eeError, setE2eeError] = useState<string | null>(null);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [localPreview, setLocalPreview] = useState<LocalVideoTrack | ReturnType<typeof directPreview> | null>(null);
  const watching = useScreenWatching(screenSharerIdentity, isScreenSharing,
    !!preferDirect && (treeRole === 'branch' || treeRole === 'auto'));
  const volunteerRef = useRef(watching.volunteer);
  volunteerRef.current = watching.volunteer;
  const audienceRef = useRef<ScreenAudience | undefined>(undefined);
  const [audience, setAudience] = useState<AudienceState>({count:0, standby:false});
  const syncWatch = useRef<(() => void) | undefined>(undefined);
  const modeRef = useRef(watching.mode);
  modeRef.current = watching.mode;
  const localPreviewSuspended = watching.previewPaused;
  const [shareEpoch, setShareEpoch] = useState(0);
  useEffect(()=>{
    if(!smartSocket || !isScreenSharing)return;
    // Socket loss clears the server's screen owner, even when WebRTC stayed up.
    // Resume only a capture which is still running. Never reopen the picker.
    const resume=()=>{
      if(nativeShareRef.current||publishedScreenVideoTrackRef.current?.readyState==='live')
        smartSocket.emit('screenshare:resume');
    };
    smartSocket.on('connect',resume);
    return ()=>{smartSocket.off('connect',resume)};
  },[smartSocket,isScreenSharing]);
  useEffect(() => {
    syncWatch.current?.();
    audienceRef.current?.publish(isScreenSharing, watching.standby);
  }, [connected, screenSharerIdentity, watching.mode, watching.volunteer, isScreenSharing, watching.standby, shareEpoch]);

  useEffect(() => {
    if (!isScreenSharing) return;
    const sleep = audience.standby && !!audienceRef.current;
    nativeShareRef.current?.setPolicy(localPreviewSuspended, sleep);
    const el = screenVideoRef.current;
    if (!localPreview || !el) return;
    const raw = publishedScreenVideoTrackRef.current;
    if (raw) window.syncstageDesktop?.setVideoStandby?.(raw, sleep);
    if (localPreview instanceof LocalVideoTrack) {
      if (sleep) void localPreview.pauseUpstream().catch(() => {});
      else void localPreview.resumeUpstream().catch(() => {});
    }
    if (localPreviewSuspended || sleep) {
      if (localPreview.attachedElements.includes(el)) localPreview.detach(el);
    } else if (!localPreview.attachedElements.includes(el)) {
      el.muted = true;
      el.autoplay = true;
      localPreview.attach(el);
      void el.play().catch(() => {});
    }
    return () => {
      if (localPreview.attachedElements.includes(el)) localPreview.detach(el);
    };
  }, [localPreview, isScreenSharing, localPreviewSuspended, audience.standby, screenVideoRef, shareEpoch]);
  const [screenAudioGain, setScreenAudioGainState] = useState(1.0);
  const [screenAudioMuted, setScreenAudioMutedState] = useState(false);
  const [screenAudioLevel, setScreenAudioLevel] = useState(0);
  const [screenCaptureInfo, setScreenCaptureInfo] = useState<{
    sourceName: string;
    width: number;
    height: number;
    fps: number;
    hasAudio: boolean;
    codec?: string;
    limitation?: string;
    encoder?: string;
    encodeMs?: number;
    captureFps?: number;
    sendDelayMs?: number;
    bweBps?: number;
    targetBps?: number;
    encodedBps?: number;
    rateRejected?: boolean;
  } | null>(null);

  const [activeSpeakers, setActiveSpeakers] = useState<string[]>([]);
  const [mediaParticipants, setMediaParticipants] = useState<string[]>([]);
  const [isSomeoneSpeaking, setIsSomeoneSpeaking] = useState(false);
  const [memberVolumes, setMemberVolumes] = useState<Record<string, number>>({});

  const speakCooldownTimer = useRef<number | null>(null);

  // 用 Ref 持有动态依赖，彻底避免 LiveKit 事件回调捕获进房瞬间的陈旧闭包（尤其是初始为 null 的 socket）
  const socketRef = useRef<Socket | null>(socket);
  socketRef.current = socket;
  const voiceVolume = voiceInput.deafened ? 0 : masterVoiceVolume;
  const masterVoiceVolRef = useRef(voiceVolume);
  masterVoiceVolRef.current = voiceVolume;
  const screenAudioVolRef = useRef(screenAudioVolume);
  screenAudioVolRef.current = screenAudioVolume;
  const spatialAudioEnabledRef = useRef(spatialAudioEnabled);
  spatialAudioEnabledRef.current = spatialAudioEnabled;
  const cinemaAudioEnabledRef = useRef(cinemaAudioEnabled);
  cinemaAudioEnabledRef.current = cinemaAudioEnabled;
  const levelMeterActiveRef = useRef(levelMeterActive);
  levelMeterActiveRef.current = levelMeterActive;
  const autoDuckingRef = useRef(autoDucking);
  autoDuckingRef.current = autoDucking;
  const audibleSpeaker = isSomeoneSpeaking && !voiceInput.deafened;
  const isSomeoneSpeakingRef = useRef(audibleSpeaker);
  isSomeoneSpeakingRef.current = audibleSpeaker;
  const memberVolumesRef = useRef<Record<string, number>>(memberVolumes);
  memberVolumesRef.current = memberVolumes;
  const membersRef = useRef<TheaterMember[]>(members);
  membersRef.current = members;
  const myUserIdRef = useRef<string | null>(myUserId);
  myUserIdRef.current = myUserId;

  const ensureCinemaEngine = useCallback(() => {
    if (!cinemaEngineRef.current) {
      const engine = new CinemaAudioEngine();
      engine.setEnabled(cinemaAudioEnabledRef.current);
      const myMember = membersRef.current.find((m) => m.userId === myUserIdRef.current);
      engine.setSeatId(myMember?.seatId ?? 11);
      const factor = autoDuckingRef.current && isSomeoneSpeakingRef.current ? 0.35 : 1.0;
      engine.setVolume(Math.max(0, Math.min(1, screenAudioVolRef.current * factor)));
      cinemaEngineRef.current = engine;
    } else {
      cinemaEngineRef.current.unlock();
    }
    return cinemaEngineRef.current;
  }, []);

  const ensureAudioContext = useCallback(() => {
    if (!audioCtxRef.current) {
      const ctx = new AudioContext();
      // 显式锁定听者朝向（面向 -Z 银幕，+X 严格为右，-X 严格为左），避免不同 Chromium 版本听觉左右偏移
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
      audioCtxRef.current = ctx;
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
      spatialOutElRef.current = el;
      void applyVoiceOutput(el, voiceOutputId.current).then(() => el.play()).catch(() => {});
    } else if (spatialOutElRef.current?.paused) {
      spatialOutElRef.current.play().catch(() => {});
    }
    for (const pipe of remoteAudioMap.current.values()) {
      pipe.input.resume();
    }
    void roomRef.current?.startAudio().catch(() => {});
    cinemaEngineRef.current?.unlock();
    return audioCtxRef.current;
  }, [applyVoiceOutput]);

  const cleanupScreenMixer = useCallback(() => {
    if (statsTimerRef.current) {
      window.clearTimeout(statsTimerRef.current);
      statsTimerRef.current = null;
    }
    window.syncstageDesktop?.stopWasapiCapture?.().catch(() => {});
    const mixer = screenMixerRef.current;
    if (mixer) {
      window.clearInterval(mixer.meterTimerId);
      mixer.unsubWasapi?.();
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

  const releaseCurrentLocalScreenTracks = useCallback(async () => {
    await closeNativeShare();
    setLocalPreview(null);
    const room = roomRef.current;
    if (room) {
      if (publishedScreenVideoTrackRef.current) {
        await unpublishMedia(room, publishedScreenVideoTrackRef.current, true)
          .catch(() => {});
      }
      if (publishedScreenAudioTrackRef.current) {
        await unpublishMedia(room, publishedScreenAudioTrackRef.current, true)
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
  }, [cleanupScreenMixer, closeNativeShare]);

  const stopScreenShare = useCallback(async () => {
    await releaseCurrentLocalScreenTracks();
    if (screenVideoRef.current) {
      screenVideoRef.current.srcObject = null;
    }
    setIsScreenSharing(false);
    setScreenCaptureInfo(null);
    socketRef.current?.emit('screenshare:announce', { active: false });
  }, [releaseCurrentLocalScreenTracks, screenVideoRef]);

  const detachScreenAudioTrack = useCallback((participantId: string) => {
    cinemaEngineRef.current?.detachMediaStream(`screen_${participantId}`);
  }, []);

  const attachScreenAudioTrack = useCallback(
    (participantId: string, mediaStreamTrack: MediaStreamTrack) => {
      if (!mediaStreamTrack) return;
      // 投屏音频严格经由 CinemaAudioEngine 播放：
      // - 关闭拟真音效时为严格平衡双声道直通（彻底修复偏左耳/被误挂到座位声像的问题）
      // - 开启拟真音效时从影院四周固定 5 声道音箱发出，并随观影座位自然微变
      const engine = ensureCinemaEngine();
      engine.attachMediaStream(`screen_${participantId}`, mediaStreamTrack);
    },
    [ensureCinemaEngine]
  );

  const attachRemoteMicTrack = useCallback(
    (participantId: string, mediaStreamTrack: MediaStreamTrack) => {
      if (!mediaStreamTrack) return;

      const prev = remoteAudioMap.current.get(participantId);
      if (prev?.track === mediaStreamTrack) return;
      if (prev) disposeVoice(prev);

      const ctx = ensureAudioContext();
      const output = spatialOutDestRef.current!;
      // LiveKit startAudio() unmutes SDK-attached elements. Only the mixed
      // output should play; feed the received track directly into Web Audio.
      const input = createRemoteAudioInput(mediaStreamTrack);
      const source = ctx.createMediaStreamSource(input.stream);
      const playback = createVoicePlayback(ctx, output);
      const pipe = { input, source, playback, track:mediaStreamTrack };
      updateVoice(pipe, participantId, membersRef.current, myUserIdRef.current,
        (memberVolumesRef.current[participantId] ?? 1) * masterVoiceVolRef.current, spatialAudioEnabledRef.current);
      source.connect(playback.input);
      remoteAudioMap.current.set(participantId, pipe);
    },
    [ensureAudioContext]
  );

  useEffect(() => {
    for (const [uid, pipe] of remoteAudioMap.current) {
      updateVoice(pipe, uid, members, myUserId, (memberVolumes[uid] ?? 1) * voiceVolume, spatialAudioEnabled);
    }
  }, [members, myUserId, voiceVolume, memberVolumes, spatialAudioEnabled]);

  useEffect(() => {
    const myMember = members.find((m) => m.userId === myUserId);
    const mySeatId = myMember?.seatId ?? 11;
    cinemaEngineRef.current?.setSeatId(mySeatId);
  }, [members, myUserId]);

  useEffect(() => {
    if (cinemaAudioEnabled) {
      if (!hasMediaElements) return;
      const engine = ensureCinemaEngine();
      engine.setEnabled(true);
      // 惰性接管点播/直播/NAS 主画面与伴随音轨，使其同样获得影院四周固定音箱环绕效果
      if (directVideoRef?.current) engine.attachMediaElement(directVideoRef.current);
      if (primaryAudioRef?.current) engine.attachMediaElement(primaryAudioRef.current);
    } else {
      cinemaEngineRef.current?.setEnabled(false);
    }
  }, [cinemaAudioEnabled, hasMediaElements, ensureCinemaEngine, directVideoRef, primaryAudioRef]);

  useEffect(() => {
    return () => {
      cinemaEngineRef.current?.dispose();
      cinemaEngineRef.current = null;
    };
  }, []);

  useEffect(() => {
    const factor = autoDucking && audibleSpeaker ? 0.35 : 1.0;
    const effVol = Math.max(0, Math.min(1, screenAudioVolume * factor));
    cinemaEngineRef.current?.setVolume(effVol);
  }, [screenAudioVolume, autoDucking, audibleSpeaker]);

  useEffect(() => {
    if (!livekitUrl || !livekitToken || (preferDirect!==undefined && !smartSocket)) return;
    setConnectionError('');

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
      ...(smartSocket ? {
        stopLocalTrackOnUnpublish:false,
        reconnectPolicy:{nextRetryDelayInMs:({retryCount}:{retryCount:number})=>
          retryCount<4 ? [150,500,1200,2400][retryCount]+Math.floor(Math.random()*250) : null},
      } : {}),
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
    setRouteLabels({});
    let directScreen: MediaStream | null = null;
    let directOwner = '';
    const activeScreenAudio=new Map<string,MediaStreamTrack>();
    const directScreenAudio=new Map<string,MediaStreamTrack>();
    let relayUp=false;
    let recovery:MediaRecovery|undefined;
    let direct=false;
    const pair:PairMedia|undefined = preferDirect !== undefined && e2eePassphrase ? new PairMedia(room,e2eePassphrase,new URL(livekitUrl).hostname,{
      gatherMs:()=>gatherWindow(new URL(livekitUrl).hostname),
      syncPlayout, delayScreen:(id,ms)=>cinemaEngineRef.current?.delayScreen('screen_'+id,ms),
      treeRole, treeBudget, treeStatus:setTreeStatus,
      path:(value,paths)=>{
        if(cancelled)return;
        setMediaPath(value); setMemberPaths(paths);
        direct=Object.values(paths).includes('direct');
        setConnected(relayUp||direct);
        if(direct)setConnectionError('');
        setMediaParticipants([...new Set([...room.remoteParticipants.keys(),...Object.keys(paths).filter(id=>paths[id]==='direct')])]);
      },
      speakers:speakersChanged,
      localSpeaking:()=>currentVoice.current.micEnabled && (currentVoice.current.graph?.outputLevel() ?? -90)>-40,
      error:setScreenNotice,
      allowScreen:id=>sharerRef.current===id && membersRef.current.some(m=>m.userId===id && m.canScreenShare),
      receive(id,source,track) {
        if (source===Track.Source.Microphone) {
          if (track) attachRemoteMicTrack(id,track);
          else {
            const pipe = remoteAudioMap.current.get(id);
            if (pipe) disposeVoice(pipe);
            remoteAudioMap.current.delete(id);
          }
        } else if (source===Track.Source.ScreenShareAudio) {
          if (track) {
            directScreenAudio.set(id,track);
            activeScreenAudio.set(id,track);
            attachScreenAudioTrack(id,track);
          } else {
            const prev = directScreenAudio.get(id);
            directScreenAudio.delete(id);
            if (prev && activeScreenAudio.get(id)===prev) {
              activeScreenAudio.delete(id);
              detachScreenAudioTrack(id);
            }
          }
        } else {
          const el = screenVideoRef.current;
          if (track) {
            decodedScreenRef.current=null;
            directOwner=id;
            if(el && remoteScreenTrackRef.current)remoteScreenTrackRef.current.detach(el);
            remoteScreenTrackRef.current=null;
            directScreen=new MediaStream([track]);
            if (el) {
              el.muted=true;
              el.srcObject=directScreen;
              void el.play().catch(()=>{});
            }
          } else if (directOwner===id) {
            directOwner='';
            if (el && el.srcObject===directScreen) el.srcObject=null;
            directScreen=null;
          }
        }
      },
    },preferDirect) : undefined;
    if(pair && preferDirect)void Promise.all([avcReceiveTier(),efficientReceiveMask()]).then(([tier,mask])=>{
      if(cancelled)return;
      pair.setAvcTier(tier);
      pair.setEfficientMask(mask);
    });
    if (!pair) { setMediaPath('relay'); setMemberPaths({}); }
    const audience = new ScreenAudience(room, setAudience);
    if (pair) audience.onInterest = (peer, video, audio) => pair.setInterest(peer, video, audio);
    if(pair)pair.onDirect=viewers=>audience.setDirect(viewers);
    audienceRef.current = audience;
    const stopReceiving = receiveScreen(room, e2eePassphrase, () => sharerRef.current ?? null,
      surface => { if (!nativeShareRef.current) decodedScreenRef.current = surface; }, setScreenNotice);

    // Screen media only. Never detach the microphone graph, even in "off" mode.
    const applyScreenPolicy = (pub: RemoteTrackPublication) => {
      if (cancelled) return true;
      const video = pub.source === Track.Source.ScreenShare;
      if (!video && pub.source !== Track.Source.ScreenShareAudio) return true;
      const enabled = video ? modeRef.current === 'video' : modeRef.current !== 'off';
      if (pub.isDesired) pub.setEnabled(enabled);
      if (!enabled && video && pub.track && remoteScreenTrackRef.current === pub.track) {
        if (screenVideoRef.current) pub.track.detach(screenVideoRef.current);
        remoteScreenTrackRef.current = null;
      }
      if (!video && pub.track) pub.track.mediaStreamTrack.enabled = enabled;
      return enabled;
    };
    const handleSubscribedTrack = (
      track: RemoteTrack,
      pub: RemoteTrackPublication,
      participant: RemoteParticipant
    ) => {
      if (cancelled) return;
      if (pair && !pair.isRelay(participant)) {
        if (pub.isDesired) pub.setSubscribed(false);
        return;
      }
      const allowed = applyScreenPolicy(pub);
      if (!allowed && pub.source === Track.Source.ScreenShare) return;
      if (pub.source === Track.Source.Microphone && track.kind === Track.Kind.Audio) {
        attachRemoteMicTrack(participant.identity, track.mediaStreamTrack);
      } else if (pub.source === Track.Source.ScreenShare && track.kind === Track.Kind.Video) {
        if (participant.identity === sharerRef.current) decodedScreenRef.current = null;
        if (screenVideoRef.current) {
          const video = screenVideoRef.current;
          if (remoteScreenTrackRef.current !== track) remoteScreenTrackRef.current?.detach(video);
          remoteScreenTrackRef.current = track;
          video.muted = true;
          video.autoplay = true;
          video.playsInline = true;
          if (!track.attachedElements.includes(video)) track.attach(video);
          video.play().catch(() => {});
        }
      } else if (pub.source === Track.Source.ScreenShareAudio && track.kind === Track.Kind.Audio) {
        directScreenAudio.delete(participant.identity);
        activeScreenAudio.set(participant.identity,track.mediaStreamTrack);
        attachScreenAudioTrack(participant.identity, track.mediaStreamTrack);
      }
    };

    syncWatch.current = () => {
      if (cancelled) return;
      const video = modeRef.current === 'video';
      const audio = modeRef.current !== 'off';
      pair?.setLocalPolicy(video, audio, volunteerRef.current);
      audience.watch(sharerRef.current ?? '', video, audio);
      stopReceiving.setWatching(video);
      for (const peer of room.remoteParticipants.values()) {
        if (pair && !pair.isRelay(peer)) continue;
        for (const pub of peer.trackPublications.values()) {
          if (applyScreenPolicy(pub) && pub.source === Track.Source.ScreenShare &&
              pub.track && remoteScreenTrackRef.current !== pub.track) {
            handleSubscribedTrack(pub.track, pub, peer);
          }
        }
      }
    };
    room.on(RoomEvent.TrackPublished, applyScreenPolicy);
    const reportMediaParticipants = () => {
      if (!cancelled) setMediaParticipants([...new Set([...room.remoteParticipants.keys(),...(pair?.directIds()??[])])]);
    };
    room.on(RoomEvent.ParticipantConnected, reportMediaParticipants);
    room.on(RoomEvent.ParticipantDisconnected, reportMediaParticipants);

    const restoreSubscriptions = () => {
      reportMediaParticipants();
      // 迟到进房 / 重连兜底：扫描房间里已存在且已订阅的远端轨道，防止漏挂投屏画面或语音
      for (const participant of room.remoteParticipants.values()) {
        for (const pub of participant.trackPublications.values()) {
          if (pub.isSubscribed && pub.track) {
            handleSubscribedTrack(pub.track, pub, participant);
          }
        }
      }
      if (audioCtxRef.current) ensureAudioContext();
    };

    room.on(RoomEvent.Connected, () => {
      if (cancelled) return;
      relayUp=true;
      recovery?.success();
      setConnected(true);
      setConnectionError('');
      restoreSubscriptions();
    });
    room.on(RoomEvent.Reconnecting, () => {
      if (cancelled) return;
      relayUp=false;
      setConnected(direct);
      setConnectionError('');
      if(!direct)suspendVoiceInput();
    });
    room.on(RoomEvent.Reconnected, () => {
      if (cancelled) return;
      relayUp=true;
      recovery?.success();
      setConnected(true);
      setConnectionError('');
      restoreSubscriptions();
    });
    room.on(RoomEvent.Disconnected, () => {
      if (cancelled) return;
      relayUp=false;
      if(recovery){
        setConnected(direct);
        if(!direct)setConnectionError('中继暂时断开，正在自动恢复');
        recovery.lost();
        return;
      }
      void closeNativeShare();
      setConnected(false);
      setConnectionError('实时音视频连接已断开');
      setMediaParticipants([]);
      setLocalPreview(null);
      setE2eeMediaActive(false);
      resetVoiceInput();
      setIsScreenSharing(false);
      setScreenCaptureInfo(null);
      cleanupScreenMixer();
    });

    room.on(RoomEvent.EncryptionError, () => {
      setE2eeError('检测到端到端密钥不匹配！请确认你和房主填写了完全一致的 E2EE 暗语');
    });

    room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
      if (!pair) speakersChanged(speakers.map(s=>s.identity));
    });
    function speakersChanged(ids:string[]) {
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
    }

    room.on(RoomEvent.TrackSubscribed, handleSubscribedTrack);

    room.on(
      RoomEvent.TrackUnsubscribed,
      (track: RemoteTrack, pub: RemoteTrackPublication, participant: RemoteParticipant) => {
        track.detach();
        if (pub.source === Track.Source.Microphone) {
          const pipe = remoteAudioMap.current.get(participant.identity);
          if (pipe?.track === track.mediaStreamTrack) {
            disposeVoice(pipe);
            remoteAudioMap.current.delete(participant.identity);
          }
        } else if (pub.source === Track.Source.ScreenShare && remoteScreenTrackRef.current === track) {
          remoteScreenTrackRef.current = null;
          if (screenVideoRef.current && screenVideoRef.current.srcObject!==directScreen) {
            screenVideoRef.current.srcObject = null;
          }
        } else if (pub.source === Track.Source.ScreenShareAudio) {
          // A late SFU unsubscription must not detach the replacement P2P audio.
          if(activeScreenAudio.get(participant.identity)===track.mediaStreamTrack){
            activeScreenAudio.delete(participant.identity);
            detachScreenAudioTrack(participant.identity);
          }
        }
      }
    );

    room.on(RoomEvent.LocalTrackPublished, (pub) => {
      if (pub.source === Track.Source.ScreenShare && pub.videoTrack) {
        if (!pair) setLocalPreview(pub.videoTrack);
      }
    });

    room.on(RoomEvent.LocalTrackUnpublished, (pub) => {
      if (cancelled || pair) return; // Only the SFU leg may have stopped.
      if (pub.source === Track.Source.ScreenShare) {
        // 仅当不是切屏替换（已无新轨道）时才通知全房结束投屏
        if (!publishedScreenVideoTrackRef.current) {
          setLocalPreview(null);
          setIsScreenSharing(false);
          setScreenCaptureInfo(null);
          socketRef.current?.emit('screenshare:announce', { active: false });
        }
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
        if (cancelled)return;
        if (pair && smartSocket) {
          if(preferDirect && myUserId)pair.useSignal(new RoomSignal(smartSocket,myUserId,pair.refresh,pair.inbound));
          let credential={url:livekitUrl,token:livekitToken};
          recovery=new MediaRecovery(async retry=>{
            if(retry)credential=await renewMedia(smartSocket,credential.url,credential.token);
            if(cancelled || room.state!=='disconnected')return;
            await room.connect(credential.url,credential.token,{
              autoSubscribe:false,peerConnectionTimeout:8500,websocketTimeout:6500,maxRetries:1,
            });
          },()=>cancelled||relayUp||room.state==='reconnecting'||room.state==='connected',
          err=>{
            if(!direct)setConnectionError(/pc connection/i.test(String(err))?
              '信令已连接，正在重试媒体通道':'中继未连接，正在自动重试');
          });
          recoveryRef.current=recovery;
          await recovery.run();
        } else {
          await room.connect(livekitUrl, livekitToken, { autoSubscribe: !pair });
        }
      } catch (err) {
        if (!cancelled) {
          const detail = err instanceof Error ? err.message : '';
          const media = /could not establish pc connection/i.test(detail);
          const signal = err instanceof ConnectionError &&
            (err.reason === ConnectionErrorReason.ServerUnreachable || err.reason === ConnectionErrorReason.WebSocket);
          setConnectionError(media ? '已连接信令，实时音视频通道未建立' :
            signal ? '无法连接实时音视频服务' : '实时音视频连接失败');
          console.error('LiveKit 音视频连接失败:', err);
        }
      }
    })();

    return () => {
      cancelled = true;
      recovery?.dispose();
      recoveryRef.current=undefined;
      resetVoiceInput();
      setConnected(false);
      setE2eeMediaActive(false);
      setIsScreenSharing(false);
      setScreenCaptureInfo(null);
      setActiveSpeakers([]);
      setIsSomeoneSpeaking(false);
      setMediaParticipants([]);
      room.off(RoomEvent.TrackPublished, applyScreenPolicy);
      syncWatch.current = undefined;
      if(pair)pair.onDirect=undefined;
      audience?.dispose();
      audienceRef.current = undefined;
      pair?.dispose();
      stopReceiving();
      if (statsTimerRef.current) {
        window.clearTimeout(statsTimerRef.current);
        statsTimerRef.current = null;
      }
      if (publishedScreenVideoTrackRef.current) {
        try { publishedScreenVideoTrackRef.current.stop(); } catch {}
        publishedScreenVideoTrackRef.current = null;
      }
      if (publishedScreenAudioTrackRef.current) {
        try { publishedScreenAudioTrackRef.current.stop(); } catch {}
        publishedScreenAudioTrackRef.current = null;
      }
      if (remoteScreenTrackRef.current && screenVideoRef.current) remoteScreenTrackRef.current.detach(screenVideoRef.current);
      remoteScreenTrackRef.current = null;
      void closeNativeShare();
      for (const pipe of remoteAudioMap.current.values()) {
        disposeVoice(pipe);
      }
      remoteAudioMap.current.clear();
      if (spatialOutElRef.current) {
        spatialOutElRef.current.pause();
        spatialOutElRef.current.srcObject = null;
        spatialOutElRef.current.remove();
        spatialOutElRef.current = null;
      }
      spatialOutDestRef.current = null;
      if (speakCooldownTimer.current) {
        window.clearTimeout(speakCooldownTimer.current);
        speakCooldownTimer.current = null;
      }
      // Preserve CinemaAudioEngine across LiveKit reconnects: createMediaElementSource binds
      // <video>/<audio> permanently to its AudioContext, so only detach LiveKit screen streams here.
      cinemaEngineRef.current?.detachAllMediaStreams();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      rawScreenStreamRef.current?.getTracks().forEach((t) => t.stop());
      rawScreenStreamRef.current = null;
      cleanupScreenMixer();
      setLocalPreview(null);
      room.disconnect();
      e2eeWorker?.terminate();
      roomRef.current = null;
    };
  }, [
    livekitUrl,
    livekitToken,
    connectionAttempt,
    smartSocket, myUserId,
    preferDirect,
    treeRole, treeBudget, syncPlayout,
    e2eePassphrase,
    e2eeRequired,
    cleanupScreenMixer,
    closeNativeShare,
    attachRemoteMicTrack,
    attachScreenAudioTrack,
    detachScreenAudioTrack,
    ensureAudioContext,
    resetVoiceInput,
    suspendVoiceInput,
    screenVideoRef,
  ]);

  // A peer joining during a share measures only after playback ends. Never
  // contend with the active receiver or restart voice just to run this probe.
  useEffect(()=>{
    const room=roomRef.current;
    const pair=room && pairMedia(room);
    if(!connected || !adaptiveRate || !pair?.tree || !pair.playout)return;
    let cancelled=false;
    const stale=()=>cancelled || roomRef.current!==room;
    const busy=()=>stale() || !!sharerRef.current || !!nativeShareRef.current || isScreenSharing;
    void import('../utils/decoderProbe').then(m=>busy()?m.cachedDecoders():m.verifyDecoders(busy))
      .then(async t=>{
        if(!t||stale()||t.includes(0))return;
        const mask=await efficientReceiveMask();
        if(!stale()){pair.setEfficientMask(mask);pair.setDecodeTimings(t)}
      }).catch(()=>{});
    return ()=>{cancelled=true};
  },[connected,adaptiveRate,screenSharerIdentity,isScreenSharing,livekitToken,connectionAttempt]);

  /**
   * OBS 风格高级投屏：支持指定屏幕/窗口采集、分辨率/FPS/码率/内容提示、推流前独立音量增益+防爆音限幅+实时电平表
   */
  const startScreenShare = useCallback(
    async (
      config: ScreenSharePublishConfig
    ): Promise<{ ok: boolean; error?: string; notice?: string }> => {
      const room = roomRef.current;
      if (!room || !connected) {
        return { ok: false, error: '实时音视频尚未连接，请在语音分栏查看连接状态' };
      }

      const e2eeOn = Boolean(e2eePassphrase);
      const codecCaps = await probeVideoCodecCapabilities(e2eeOn);
      const hasWanViewer = membersRef.current.some((member) => member.userId !== myUserIdRef.current && !member.isLan);
      const codecPlan = resolvePublishVideoCodec(config.videoCodec || 'h264', codecCaps, e2eeOn, publicRoom || hasWanViewer);

      let newStream: MediaStream | null = null;
      let replacedOldTracks = false;
      let mixCtx: AudioContext | null = null;
      let unsubWasapi: (() => void) | undefined;
      let startedWasapi = false;
      try {
        const effectiveAudioMode = config.audioMode;
        let audioNotice: string | undefined;
        const wantsWasapi =
          Boolean(window.syncstageDesktop?.startWasapiCapture) &&
          (effectiveAudioMode === 'window' || effectiveAudioMode === 'system_no_self');

        if (window.syncstageDesktop?.prepareCapture) {
          const prep = await window.syncstageDesktop.prepareCapture({
            sourceId: config.sourceId,
            audioMode: effectiveAudioMode,
          });
          if (wantsWasapi && prep && prep.wasapiAvailable === false) {
            return { ok: false, error: '缺少 WASAPI 采音组件。请修复桌面安装，或选择「仅画面无声」继续投屏。' };
          }
        }

        const resMap = {
          '720p': { width: 1280, height: 720 },
          '1080p': { width: 1920, height: 1080 },
          '1440p': { width: 2560, height: 1440 },
        };
        const targetRes = resMap[config.resolution] || resMap['1080p'];

        const useDesktopNativeWasapi =
          Boolean(window.syncstageDesktop?.startWasapiCapture) &&
          (effectiveAudioMode === 'window' || effectiveAudioMode === 'system_no_self');

        const targetBitrate = Math.max(1500, config.maxBitrateKbps) * 1000;
        let videoTrack: MediaStreamTrack | undefined;
        let senderForVideo: (()=>RTCRtpSender | undefined) | undefined;
        let usingNative = false;
        const router=pairMedia(room);
        const desktop=window.syncstageDesktop;
        const automatic=config.videoCodec==='auto' && adaptiveRate && preferDirect && e2eeOn &&
          router?.tree && router.playout && config.sourceId && desktop?.startEncodedCapture && desktop.setCaptureBitrate;
        let plan:ReturnType<PairMedia['smartPlan']>;
        let reselect:((current:import('../utils/smartCodec').NativeCodec)=>typeof plan)|undefined;
        if(automatic && config.sourceId){
          const report=await desktop?.probeHardwareCodecs?.({verify:true,sourceId:config.sourceId,...targetRes,fps:config.fps})
            .catch(()=>undefined);
          if(roomRef.current!==room)return {ok:false,error:'房间已切换，请重新选择投屏。'};
          if(report){
            const select=(current?:import('../utils/smartCodec').NativeCodec)=>router?.smartPlan(
            membersRef.current.filter(m=>m.userId!==myUserIdRef.current).map(m=>m.userId),
            {...report,h264:codecCaps.h264.webcodecsDecode?report.h264:null,
              hevc:codecCaps.h265.webcodecsDecode?report.hevc:null,
              av1:codecCaps.av1.webcodecsDecode?report.av1:null},{height:targetRes.height,fps:config.fps,motion:config.contentHint==='motion',
              preferQuality:!!config.lowUplink,limit:targetBitrate},current);
            plan=select();
            if(plan)reselect=select;
          }
        }
        const compressed=plan?.codec;
        if(automatic || config.lowUplink){
          codecPlan.primary=compressed??'h264';
          codecPlan.backup='vp8';
          codecPlan.fallbackNotice=plan ? (config.lowUplink?'低上行':'自动优选')+' · '+plan.codec.toUpperCase()
            +' 单次硬编 · '+(plan.constrained?'优先节省带宽':'优先流畅')
            : '未确认全员支持智能编码，已使用普通 H.264。';
        }
        const requestedAvc = compressed==='h264' || config.h264Relay && config.videoCodec==='h264';
        const nativeAvc = requestedAvc && preferDirect && e2eeOn && (compressed || codecCaps.h264.nativeEncode) &&
          !!config.sourceId && !!window.syncstageDesktop?.startEncodedCapture &&
          pairMedia(room)?.canSendAvc(targetRes.height,membersRef.current
            .filter(m=>m.userId!==myUserIdRef.current).map(m=>m.userId));
        if(requestedAvc && !nativeAvc)codecPlan.fallbackNotice='硬件或部分成员未确认支持转发，已使用普通 H.264。';
        if ((codecPlan.primary === 'h265' || codecPlan.primary === 'av1' || (codecPlan.primary==='h264' && nativeAvc)) && (compressed || codecCaps[codecPlan.primary].nativeEncode) && config.sourceId && window.syncstageDesktop?.startEncodedCapture) {
          await releaseCurrentLocalScreenTracks();
          replacedOldTracks = true;
          const share = publishNativeScreen({
            // Only experimental sessions set this preference (including explicit relay).
            reliableRelay: preferDirect !== undefined, adaptiveRate, lowUplink:!!compressed,reselect,
            adaptiveVideo:!!compressed,preferDetail:config.contentHint==='detail',
            room, codec: codecPlan.primary, audience: audienceRef.current,
            passphrase: e2eePassphrase, sourceId: config.sourceId, ...targetRes,
            fps: config.fps, bitrate: targetBitrate,
          }, surface => { decodedScreenRef.current = surface; }, stats => {
            if (nativeShareRef.current === share) setScreenCaptureInfo(prev => prev && ({ ...prev, ...stats }));
          }, error => {
            if (nativeShareRef.current !== share) return;
            setScreenNotice(error.message);
            void stopScreenShare();
          }, setScreenNotice);
          nativeShareRef.current = share;
          try {
            await share.ready;
            usingNative = true;
            if(nativeAvc && !compressed)codecPlan.fallbackNotice='H.264 单次硬编已启用，分发路径随带宽和协助者调整。';
          } catch (error) {
            if (nativeShareRef.current !== share || roomRef.current !== room) return { ok: false, error: 'Screen share closed' };
            await closeNativeShare();
            codecPlan.primary = 'h264';
            codecPlan.backup = 'vp8';
            codecPlan.fallbackNotice = String(error) + ' (H.264)';
            await window.syncstageDesktop.prepareCapture?.({ sourceId: config.sourceId, audioMode: effectiveAudioMode });
          }
        }
        if (!usingNative) {
          if (window.syncstageDesktop?.startEncodedCapture &&
              (codecPlan.primary === 'h265' || (codecPlan.primary === 'av1' && e2eeOn))) {
            codecPlan.primary = 'h264'; codecPlan.backup = 'vp8';
            codecPlan.fallbackNotice = '原生编码需要桌面捕获源，已切换至 H.264。';
          }
          // 先拉起新采集流，再替换旧轨道：若用户在浏览器弹窗中点取消，当前投屏完全不中断、不闪断
          newStream = await navigator.mediaDevices.getDisplayMedia({
            video: {
              width: { ideal: targetRes.width, max: targetRes.width },
              height: { ideal: targetRes.height, max: targetRes.height },
              frameRate: { ideal: config.fps, max: config.fps },
            },
            audio:
              !useDesktopNativeWasapi && effectiveAudioMode === 'system'
                ? {
                    echoCancellation: false,
                    noiseSuppression: false,
                    autoGainControl: false,
                  }
                : false,
          });

          videoTrack = newStream.getVideoTracks()[0];
          if (!videoTrack) {
            newStream.getTracks().forEach((t) => t.stop());
            return { ok: false, error: '未获取到有效画面轨' };
          }

          // 平滑释放旧推流轨道（不触发 screenshare:announce=false，防止观众端闪切回旧流）
          await releaseCurrentLocalScreenTracks();
          replacedOldTracks = true;
          rawScreenStreamRef.current = newStream;
          newStream = null;

          try {
            videoTrack.contentHint = config.contentHint;
          } catch {}

          videoTrack.onended = () => {
            if (publishedScreenVideoTrackRef.current === videoTrack) {
              stopScreenShare();
            }
          };

          publishedScreenVideoTrackRef.current = videoTrack;
          // 三层兼容保障：按本机 GPU 探测结果选定主编码器（H.264 / H.265 / AV1 / VP9），并附带 backupCodec（H.264/VP8）按需双轨回退防老设备黑屏
          if (pairMedia(room)) setLocalPreview(directPreview(videoTrack));
          const track = videoTrack;
          const publish = () => publishMedia(room,track, {
            source: Track.Source.ScreenShare,
            simulcast: false,
            videoCodec: codecPlan.primary,
            backupCodec: {
              codec: codecPlan.backup,
              encoding: {
                maxBitrate: targetBitrate,
                maxFramerate: config.fps,
              },
            },
            screenShareEncoding: {
              maxBitrate: targetBitrate,
              maxFramerate: config.fps,
            },
            degradationPreference:
              config.contentHint === 'detail' ? 'maintain-resolution' : 'maintain-framerate',
          });
          senderForVideo = adaptiveRate && preferDirect !== undefined && codecPlan.primary==='h264' &&
            targetRes.height>=1080 && config.fps>=30
            ? await withTurnScreenStart(room.engine?.pcManager,track,targetBitrate,publish)
            : await publish();
        }

        // OBS 风格推流前音频混音管线：支持 Windows 原生 WASAPI 窗口独占/排除本软件零回环采音，以及标准桌面采音
        let hasAudio = false;
        setScreenAudioGainState(config.audioGain);
        setScreenAudioMutedState(config.audioMuted);

        let mixerSource: AudioNode | null = null;

        if (useDesktopNativeWasapi && window.syncstageDesktop?.startWasapiCapture && window.syncstageDesktop?.onWasapiPcm) {
          const capRes = await window.syncstageDesktop.startWasapiCapture({
            mode: effectiveAudioMode === 'window' ? 'window' : 'system_no_self',
            sourceId: config.audioWindowId ?? config.sourceId,
          });
          if (capRes.ok) {
            startedWasapi = true;
            mixCtx = new AudioContext({ sampleRate: 48000 });
            if (mixCtx.state === 'suspended') {
              await mixCtx.resume().catch(() => {});
            }
            await mixCtx.audioWorklet.addModule(wasapiWorkletUrl);
            const workletNode = new AudioWorkletNode(mixCtx, 'wasapi-pcm-processor', {
              numberOfInputs: 0,
              numberOfOutputs: 1,
              outputChannelCount: [2],
            });
            unsubWasapi = window.syncstageDesktop.onWasapiPcm((rawBytes) => {
              const aligned = new Uint8Array(rawBytes.byteLength);
              aligned.set(rawBytes);
              const f32 = new Float32Array(aligned.buffer);
              workletNode.port.postMessage(f32, [f32.buffer]);
            });
            mixerSource = workletNode;
            hasAudio = true;
          } else {
            audioNotice = `当前投屏只有画面。进程采音失败：${capRes.error || '设备不可用'}`;
          }
        }

        if (!mixerSource && effectiveAudioMode !== 'none') {
          const rawAudioTrack = rawScreenStreamRef.current?.getAudioTracks()[0];
          if (rawAudioTrack) {
            mixCtx = new AudioContext({ sampleRate: 48000 });
            if (mixCtx.state === 'suspended') {
              await mixCtx.resume().catch(() => {});
            }
            mixerSource = mixCtx.createMediaStreamSource(new MediaStream([rawAudioTrack]));
            hasAudio = true;
          }
        }

        if (mixerSource && mixCtx) {
          const gainNode = mixCtx.createGain();
          gainNode.channelCount = 2;
          gainNode.channelCountMode = 'explicit';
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
          dest.channelCount = 2;
          mixerSource.connect(gainNode);
          gainNode.connect(limiter);
          limiter.connect(analyser);
          limiter.connect(dest);

          // 关键帧率优化：仅在 OBS 导播台弹窗打开时以 10Hz 更新电平表，绝不在 60/144Hz rAF 中触发整棵 App 重渲染！
          const dataArr = new Uint8Array(analyser.fftSize);
          const meterTimerId = window.setInterval(() => {
            if (!levelMeterActiveRef.current) return;
            analyser.getByteTimeDomainData(dataArr);
            let sumSq = 0;
            for (let i = 0; i < dataArr.length; i++) {
              const v = (dataArr[i] - 128) / 128;
              sumSq += v * v;
            }
            const rms = Math.sqrt(sumSq / dataArr.length);
            setScreenAudioLevel(Math.min(1, rms * 2.6));
          }, 100);

          screenMixerRef.current = {
            ctx: mixCtx,
            source: mixerSource,
            gainNode,
            limiter,
            analyser,
            dest,
            meterTimerId,
            unsubWasapi,
          };

          const processedAudioTrack = dest.stream.getAudioTracks()[0];
          if (processedAudioTrack) {
            publishedScreenAudioTrackRef.current = processedAudioTrack;
            await publishMedia(room,processedAudioTrack, {
              source: Track.Source.ScreenShareAudio,
              dtx: false,
              red: true,
              forceStereo: true,
              audioPreset: { maxBitrate: 160_000 },
            });
          }
        }

        const settings = videoTrack?.getSettings() || {};
        setScreenCaptureInfo({
          sourceName: config.sourceName || videoTrack?.label || '共享画面',
          width: settings.width || targetRes.width,
          height: settings.height || targetRes.height,
          fps: Math.round(settings.frameRate || config.fps),
          hasAudio,
          codec: codecPlan.primary.toUpperCase(),
        });

        // 每 2 秒读取真实 WebRTC 出站编码帧率与实际协商编码格式（H265/AV1/H264/VP9/VP8）
        let previousEncode: { ssrc: number; codecId: string; frames: number; seconds: number } | undefined;
        const turnRecovery = senderForVideo && adaptiveRate && preferDirect !== undefined && config.contentHint==='detail' &&
          targetRes.height>=1080 && config.fps>=30 ? new TurnScreenRecovery(targetBitrate) : undefined;
        // Reuse the screen timer. Only the first few seconds can need faster
        // samples, and stop early as soon as a healthy or non-TURN sender is seen.
        let fastSamples = turnRecovery ? 4 : 0;
        const readScreenStats = async () => {
          try {
            const sender = senderForVideo?.();
            if (!sender) return;
            const stats = await sender.getStats();
            if (publishedScreenVideoTrackRef.current !== videoTrack) return;
            let retrySoon = false;
            stats.forEach((report) => {
              if (report.type === 'outbound-rtp' && report.kind === 'video') {
                const relay = turnRecovery && sender===room.localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track?.sender
                  ? turnRecovery : undefined;
                void relay?.observe(sender,stats,report).catch(()=>{});
                const health = relay?.telemetry;
                retrySoon ||= !!health && (health.targetBps??0)<2_400_000;
                const liveFps = Math.round(Number(report.framesPerSecond || 0));
                const liveW = Number(report.frameWidth || 0);
                const liveH = Number(report.frameHeight || 0);
                let liveCodec: string | undefined;
                if (report.codecId) {
                  const codecReport = stats.get(report.codecId) as { mimeType?: string } | undefined;
                  if (codecReport?.mimeType) {
                    const parts = codecReport.mimeType.split('/');
                    if (parts[1]) liveCodec = parts[1].toUpperCase();
                  }
                }
                let encodeMs: number | undefined;
                if (typeof report.framesEncoded === 'number' && typeof report.totalEncodeTime === 'number') {
                  const frames = report.framesEncoded;
                  const seconds = report.totalEncodeTime;
                  if (previousEncode && previousEncode.ssrc === report.ssrc && previousEncode.codecId === report.codecId &&
                       frames > previousEncode.frames && seconds >= previousEncode.seconds) {
                    encodeMs = Math.round(10000 * (seconds - previousEncode.seconds) / (frames - previousEncode.frames)) / 10;
                  }
                  previousEncode = { ssrc: report.ssrc, codecId: report.codecId, frames, seconds };
                }
                if (liveFps > 0 || liveCodec) {
                  setScreenCaptureInfo((prev) =>
                    prev
                      ? {
                          ...prev,
                          fps: typeof report.framesPerSecond === 'number' ? liveFps : prev.fps,
                          width: liveW > 0 ? liveW : prev.width,
                          height: liveH > 0 ? liveH : prev.height,
                          codec: liveCodec || prev.codec,
                          limitation: report.qualityLimitationReason,
                          encoder: report.encoderImplementation,
                          encodeMs,
                          targetBps: health?.targetBps,
                          encodedBps: health?.encodedBps,
                          sendDelayMs: health?.sendDelayMs,
                          bweBps: health?.bweBps,
                        }
                      : prev
                  );
                }
              }
            });
            if (!retrySoon) fastSamples = 0;
          } catch {
            fastSamples = 0;
          }
        };
        if (senderForVideo) {
          const schedule = () => {
            const timer = window.setTimeout(async () => {
              if (fastSamples > 0) fastSamples--;
              await readScreenStats();
              if (statsTimerRef.current===timer && publishedScreenVideoTrackRef.current===videoTrack) schedule();
            }, fastSamples > 0 ? 1000 : 2000);
            statsTimerRef.current = timer;
          };
          schedule();
        }

        setShareEpoch(n => n + 1);
        setIsScreenSharing(true);
        socketRef.current?.emit('room:set_screen_transform', config.transform);
        socketRef.current?.emit('screenshare:announce', { active: true });
        return { ok: true, notice: [audioNotice, codecPlan.fallbackNotice].filter(Boolean).join(' · ') || undefined };
      } catch (err) {
        if (unsubWasapi && screenMixerRef.current?.unsubWasapi !== unsubWasapi) {
          try { unsubWasapi(); } catch {}
        }
        if (startedWasapi && (!screenMixerRef.current || screenMixerRef.current.ctx !== mixCtx)) {
          window.syncstageDesktop?.stopWasapiCapture?.().catch(() => {});
        }
        if (mixCtx && screenMixerRef.current?.ctx !== mixCtx && mixCtx.state !== 'closed') {
          mixCtx.close().catch(() => {});
        }
        if (newStream) {
          newStream.getTracks().forEach((t) => t.stop());
        }
        if (replacedOldTracks) {
          await stopScreenShare();
        }
        return {
          ok: false,
          error: err instanceof Error ? err.message : '取消或无法开启桌面投屏',
        };
      }
    },
    [connected, e2eePassphrase, publicRoom, preferDirect, adaptiveRate, livekitUrl, livekitToken, closeNativeShare, releaseCurrentLocalScreenTracks, screenVideoRef, stopScreenShare]
  );

  useEffect(() => { if (!screenSharerIdentity) setScreenNotice(''); }, [screenSharerIdentity, livekitToken]);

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
    mediaPath, memberPaths, routeLabels, treeStatus, sampleNetwork,
    connectionError,
    retryConnection,
    e2eeMediaActive,
    e2eeError,
    ...voiceInput,
    outputError,
    isScreenSharing,
    watching, audience, localPreviewSuspended, decodedScreenRef, screenNotice,
    startScreenShare,
    stopScreenShare,
    screenAudioGain,
    setScreenAudioGain,
    screenAudioMuted,
    setScreenAudioMuted,
    screenAudioLevel,
    screenCaptureInfo,
    denoiseStatus: voiceInput.status,
    activeSpeakers,
    mediaParticipants,
    isSomeoneSpeaking: audibleSpeaker,
    memberVolumes,
    setIndividualVolume,
    unlockAudio: ensureAudioContext,
  };
}
