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
import { createVoiceOutput } from '../utils/voiceOutput';
import { createVoicePlayback } from '../utils/voicePlayback';
import { createRemoteAudioInput } from '../utils/remoteAudioInput';
import { CinemaAudioEngine } from '../utils/cinemaAudioEngine';
import { AudioRoutes, ShareLifetime } from '../utils/shareLifetime';
import { applyScreenSound, localEncryptionReady, mediaPolicy, isStopShareKey, stopShareKey } from '../utils/mediaPrivacy';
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

function updateVoice(pipe: RemoteAudioPipeline, uid: string, members: TheaterMember[], self: string | null, volume: number, spatial: boolean, distance:number) {
  if (!spatial) {
    pipe.playback.update(volume);
    return;
  }
  const listener = members.find(m => m.userId === self)?.seatId;
  const speaker = members.find(m => m.userId === uid)?.seatId;
  const a = listener ? getSeatPosition3D(listener) : [0, 0.6, 0.35];
  const b = speaker ? getSeatPosition3D(speaker) : [0, 0.6, -1.5];
  pipe.playback.update(volume, [b[0] - a[0], b[1] - a[1], b[2] - a[2]],distance);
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
  lifetime: ShareLifetime;
}

interface UseVoiceAndScreenParams {
  shareAllowed?:boolean;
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
  roomDiagnostics?: boolean;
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
  shareAllowed=true,
  livekitUrl,
  livekitToken,
  e2eePassphrase,
  e2eeRequired,
  publicRoom = false,
  preferDirect,
  treeRole, treeBudget, syncPlayout, adaptiveRate,
  socket,
  roomDiagnostics,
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
  const voiceOutput = useRef<ReturnType<typeof createVoiceOutput> | null>(null);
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
  const startingShare = useRef<ShareLifetime | null>(null);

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
  const readyRoom = useRef<Room|null>(null);
  const canPublish = useCallback((room:Room) => readyRoom.current === room && roomRef.current === room &&
    (!e2eePassphrase && !e2eeRequired || localEncryptionReady(room)), [e2eePassphrase,e2eeRequired]);
  const voiceInput = useVoiceInput(roomRef, connected, canPublish);
  const currentVoice = useRef(voiceInput);
  currentVoice.current = voiceInput;
  const resetVoiceInput = voiceInput.reset;
  const suspendVoiceInput = voiceInput.suspend;
  const voiceOutputId = useRef(voiceInput.settings.output);
  voiceOutputId.current = voiceInput.settings.output;
  const [outputError, setOutputError] = useState('');
  useEffect(() => {
    if (voiceOutput.current) void voiceOutput.current.select(voiceInput.settings.output);
    else setOutputError('');
  }, [voiceInput.settings.output]);
  useEffect(() => {
    const refresh = () => { void voiceOutput.current?.select(voiceOutputId.current); };
    navigator.mediaDevices?.addEventListener('devicechange', refresh);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', refresh);
  }, []);
  const [e2eeMediaActive, setE2eeMediaActive] = useState(false);
  const [e2eeError, setE2eeError] = useState<string | null>(null);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [preparingShare,setPreparingShare]=useState(false);
  const [globalStop,setGlobalStop]=useState(false);
  const allowedRef=useRef(shareAllowed);
  allowedRef.current=shareAllowed;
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
    const sleep = !readyRoom.current || (audience.standby && !!audienceRef.current);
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
  }, [connected, localPreview, isScreenSharing, localPreviewSuspended, audience.standby, screenVideoRef, shareEpoch]);
  const [screenAudioGain, setScreenAudioGainState] = useState(1.0);
  const [screenAudioMuted, setScreenAudioMutedState] = useState(false);
  const sound = useRef({gain:1, muted:false});
  const syncScreenSound = useCallback(() => {
    const mixer=screenMixerRef.current;
    if(mixer)applyScreenSound(publishedScreenAudioTrackRef.current,mixer.gainNode.gain,mixer.ctx.currentTime,
      sound.current.gain,sound.current.muted,!!readyRoom.current);
  },[]);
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

  // Private room diagnostics are sampled only on demand. Keep these counters
  // separate from the sampler that drives adaptive bitrate and tree routing.
  const diagnosticState=useRef({screenCaptureInfo,memberPaths,connected});
  diagnosticState.current={screenCaptureInfo,memberPaths,connected};
  useEffect(()=>{
    if(!roomDiagnostics||!socket)return;
    let sampler=new NetworkSampler(),previous:Room|null=null,last=0,disposed=false;
    const collect=async({request}:{request:number})=>{
      const room=roomRef.current;
      if(!room||!diagnosticState.current.connected||!Number.isSafeInteger(request)||Date.now()-last<7000)return;
      if(room!==previous||Date.now()-last>25000){previous=room;sampler=new NetworkSampler()}
      last=Date.now();
      const pair=pairMedia(room);
      const reports=pair?await pair.connectionStats():new Map<string,RTCStatsReport>();
      if(!pair){
        const manager=room.engine?.pcManager;
        const report=await manager?.subscriber?.getStats()?.catch(()=>undefined);
        if(report)reports.set('subscribe',report);
      }
      if(disposed||room!==roomRef.current||!socket.connected)return;
      const {screenCaptureInfo:c,memberPaths:paths}=diagnosticState.current;
      const stats=sampler.sample(reports,cinemaUploads);
      const from=sharerRef.current,tree=pair?.topology();
      const route=!from||from===myUserId?undefined:modeRef.current!=='video'?'off':
        tree?.via?tree.via===from?'direct':'forwarded':
        tree?.relayed.includes(from)||!pair?'relay':paths[from];
      const link=route==='relay'?sampler.server:sampler.links[tree?.via||from||''];
      socket.volatile.emit('diagnostics:sample',{request,path:route,rtt:link?.rtt??stats.rtt,
        down:sampler.server?.down,codec:c?.codec?.toLowerCase(),width:c?.width,height:c?.height,fps:c?.fps});
    };
    const listen=(p:{request:number})=>{void collect(p).catch(()=>{})};
    socket.on('diagnostics:request',listen);
    return ()=>{disposed=true;socket.off('diagnostics:request',listen)};
  },[socket,roomDiagnostics,myUserId]);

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

  // Room clicks may resume existing audio but must not allocate a mixer.
  const unlockAudio = useCallback(() => {
    voiceOutput.current?.resume();
    for (const pipe of remoteAudioMap.current.values()) {
      pipe.input.resume();
    }
    void roomRef.current?.startAudio().catch(() => {});
    cinemaEngineRef.current?.unlock();
  }, []);

  const cleanupScreenMixer = useCallback(() => {
    if (statsTimerRef.current) {
      window.clearTimeout(statsTimerRef.current);
      statsTimerRef.current = null;
    }
    const mixer = screenMixerRef.current;
    if (mixer) {
      screenMixerRef.current = null;
      window.clearInterval(mixer.meterTimerId);
      for(const node of [mixer.source,mixer.gainNode,mixer.limiter,mixer.analyser]){
        try { node.disconnect(); } catch {}
      }
      mixer.lifetime.close();
    }
    setScreenAudioLevel(0);
  }, []);

  const releaseCurrentLocalScreenTracks = useCallback(async () => {
    const closing=closeNativeShare();
    setLocalPreview(null);
    const room = roomRef.current;
    const tracks=[publishedScreenVideoTrackRef.current,publishedScreenAudioTrackRef.current];
    publishedScreenVideoTrackRef.current = null;
    publishedScreenAudioTrackRef.current = null;
    for(const track of tracks)if(track){track.enabled=false;track.stop()}
    rawScreenStreamRef.current?.getTracks().forEach((t) => t.stop());
    rawScreenStreamRef.current = null;
    cleanupScreenMixer();
    await Promise.all([closing,...tracks.map(track =>
      room && track ? unpublishMedia(room,track,true).catch(()=>{}) : undefined)]);
  }, [cleanupScreenMixer, closeNativeShare]);

  const stopScreenShare = useCallback(async () => {
    startingShare.current?.close();
    const closing=releaseCurrentLocalScreenTracks();
    if (screenVideoRef.current) {
      screenVideoRef.current.srcObject = null;
    }
    setIsScreenSharing(false);
    setScreenCaptureInfo(null);
    socketRef.current?.emit('screenshare:announce', { active: false });
    await closing;
  }, [releaseCurrentLocalScreenTracks, screenVideoRef]);

  const captureActive=preparingShare || isScreenSharing;
  useEffect(()=>{
    if(!captureActive || shareAllowed)return;
    void stopScreenShare();
  },[shareAllowed,captureActive,stopScreenShare]);
  useEffect(()=>{
    if(!captureActive)return;
    let active=true;
    const bridge=window.syncstageDesktop;
    const stop=()=>{
      if(!active || !(nativeShareRef.current||publishedScreenVideoTrackRef.current||
        startingShare.current&&!startingShare.current.closed))return;
      void stopScreenShare();
      setScreenNotice('已紧急停止投屏 · 通话开关保持不变');
    };
    const down=(event:KeyboardEvent)=>{
      if(!isStopShareKey(event))return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if(!event.repeat)stop();
    };
    window.addEventListener('keydown',down,true);
    const off=bridge?.onStopShare?.(stop);
    if(off && bridge?.shareHotkey)void bridge.shareHotkey(true).then(()=>{
      if(active)setGlobalStop(true);
    }).catch(()=>{
      if(active)setScreenNotice(stopShareKey+' 被占用，仅在影院窗口内可用');
    });
    return ()=>{
      active=false;
      off?.();
      window.removeEventListener('keydown',down,true);
      if(off)void bridge?.shareHotkey?.(false).catch(()=>{});
      setGlobalStop(false);
    };
  },[captureActive,stopScreenShare]);

  useEffect(()=>{
    if(screenSharerIdentity && screenSharerIdentity!==myUserId && (isScreenSharing || startingShare.current)){
      // Someone else won the start race. Keep their remote video attached.
      startingShare.current?.close();
      void releaseCurrentLocalScreenTracks();
      setIsScreenSharing(false);
      setScreenCaptureInfo(null);
      setScreenNotice('已有成员正在投屏');
    }
  },[screenSharerIdentity,myUserId,isScreenSharing,releaseCurrentLocalScreenTracks]);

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

      unlockAudio();
      const { ctx, destination: output } = voiceOutput.current ??=
        createVoiceOutput(voiceOutputId.current, setOutputError);
      // LiveKit startAudio() unmutes SDK-attached elements. Only the mixed
      // output should play; feed the received track directly into Web Audio.
      const input = createRemoteAudioInput(mediaStreamTrack);
      const source = ctx.createMediaStreamSource(input.stream);
      const playback = createVoicePlayback(ctx, output);
      const pipe = { input, source, playback, track:mediaStreamTrack };
      updateVoice(pipe, participantId, membersRef.current, myUserIdRef.current,
        (memberVolumesRef.current[participantId] ?? 1) * masterVoiceVolRef.current, spatialAudioEnabledRef.current,currentVoice.current.settings.distance);
      source.connect(playback.input);
      remoteAudioMap.current.set(participantId, pipe);
    },
    [unlockAudio]
  );

  useEffect(() => {
    for (const [uid, pipe] of remoteAudioMap.current) {
      updateVoice(pipe, uid, members, myUserId, (memberVolumes[uid] ?? 1) * voiceVolume, spatialAudioEnabled,voiceInput.settings.distance);
    }
  }, [members, myUserId, voiceVolume, memberVolumes, spatialAudioEnabled,voiceInput.settings.distance]);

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

  // Only leaving the theater removes the media elements. A LiveKit
  // reconnect keeps those same DOM nodes and their existing source graph.
  useEffect(() => {
    if(!hasMediaElements)return;
    return () => {
      cinemaEngineRef.current?.dispose();
      cinemaEngineRef.current = null;
    };
  }, [hasMediaElements]);

  useEffect(() => {
    const factor = autoDucking && audibleSpeaker ? 0.35 : 1.0;
    const effVol = Math.max(0, Math.min(1, screenAudioVolume * factor));
    cinemaEngineRef.current?.setVolume(effVol);
  }, [screenAudioVolume, autoDucking, audibleSpeaker]);

  useEffect(() => {
    setE2eeError(null);
    setConnectionError('');
    if (!livekitUrl || !livekitToken || (preferDirect!==undefined && !smartSocket)) return;

    let cancelled = false;
    let e2eeWorker: Worker | null = null;
    const policy = mediaPolicy(e2eeRequired,e2eePassphrase,!!e2eePassphrase && isE2EESupported());
    const blocked = (reason:string) => {
      const message = reason + '，已阻止通话和投屏';
      setE2eeError(message);
      setConnectionError(message);
    };
    if (policy==='missing') return blocked('房间需要暗语，请重新入房');
    if (policy==='unsupported') return blocked('当前设备不支持端到端加密');
    let keyProvider:ExternalE2EEKeyProvider|null=null;
    let room:Room;
    try {
      if(policy==='encrypted'){
        keyProvider=new ExternalE2EEKeyProvider();
        e2eeWorker = new Worker(new URL('livekit-client/e2ee-worker', import.meta.url));
      }
      room = new Room({
        // Keep the offscreen WebGL video source active, even without a visible DOM video.
        ...(smartSocket ? {
          stopLocalTrackOnUnpublish:false,
          reconnectPolicy:{nextRetryDelayInMs:({retryCount}:{retryCount:number})=>
            retryCount<4 ? [150,500,1200,2400][retryCount]+Math.floor(Math.random()*250) : null},
        } : {}),
        adaptiveStream: false,
        dynacast: false,
        ...(keyProvider && e2eeWorker ? {e2ee:{keyProvider,worker:e2eeWorker}} : {}),
        audioCaptureDefaults: {
          echoCancellation: true,
          autoGainControl: true,
          noiseSuppression: false,
        },
      });
    } catch {
      e2eeWorker?.terminate();
      if(policy==='encrypted')blocked('无法初始化端到端加密');
      else setConnectionError('无法初始化实时音视频');
      return;
    }
    roomRef.current = room;
    setRouteLabels({});
    let directScreen: MediaStream | null = null;
    let directOwner = '';
    const screenRoutes=new AudioRoutes(), micRoutes=new AudioRoutes();
    let relayUp=false;
    let recovery:MediaRecovery|undefined;
    let direct=false;
    let verified=false;
    let timeout:number|undefined;
    function failEncryption() {
      if(cancelled)return;
      blocked('端到端加密校验失败，请核对暗语后重试');
      if(startingShare.current || nativeShareRef.current || publishedScreenVideoTrackRef.current)
        socketRef.current?.emit('screenshare:announce',{active:false});
      shutdown();
    }
    function verify(){
      if(cancelled)return false;
      if(keyProvider && !localEncryptionReady(room)){
        failEncryption();
        return false;
      }
      return true;
    }
    function updateAvailability(){
      if(cancelled || !verified || !verify())return;
      const available=relayUp||direct;
      const changed=!!readyRoom.current!==available;
      readyRoom.current=available?room:null;
      setConnected(available);
      setE2eeMediaActive(available && !!keyProvider);
      if(!changed)return;
      if(!available){
        suspendVoiceInput();
        if(startingShare.current)void stopScreenShare();
        nativeShareRef.current?.setPolicy(true,true);
      }
      const video=publishedScreenVideoTrackRef.current;
      if(video)video.enabled=available;
      syncScreenSound();
    }
    const pair:PairMedia|undefined = preferDirect !== undefined && e2eePassphrase ? new PairMedia(room,e2eePassphrase,new URL(livekitUrl).hostname,{
      gatherMs:()=>gatherWindow(new URL(livekitUrl).hostname),
      syncPlayout, delayScreen:(id,ms)=>cinemaEngineRef.current?.delayScreen('screen_'+id,ms),
      treeRole, treeBudget, treeStatus:setTreeStatus,
      path:(value,paths)=>{
        if(cancelled)return;
        setMediaPath(value); setMemberPaths(paths);
        direct=Object.values(paths).includes('direct');
        updateAvailability();
        if(direct)setConnectionError('');
        setMediaParticipants([...new Set([...room.remoteParticipants.keys(),...Object.keys(paths).filter(id=>paths[id]==='direct')])]);
      },
      speakers:speakersChanged,
      localSpeaking:()=>currentVoice.current.micEnabled && (currentVoice.current.graph?.outputLevel() ?? -90)>-40,
      error:setScreenNotice,
      allowScreen:id=>sharerRef.current===id && membersRef.current.some(m=>m.userId===id && m.canScreenShare),
      receive(id,source,track) {
        if(cancelled)return;
        if (source===Track.Source.Microphone) {
          if (track) {
            micRoutes.attach(id,true,track);
            attachRemoteMicTrack(id,track);
          } else if(micRoutes.remove(id)) {
            const pipe = remoteAudioMap.current.get(id);
            if (pipe) disposeVoice(pipe);
            remoteAudioMap.current.delete(id);
          }
        } else if (source===Track.Source.ScreenShareAudio) {
          if (track) {
            screenRoutes.attach(id,true,track);
            attachScreenAudioTrack(id,track);
          } else if(screenRoutes.remove(id)) {
            detachScreenAudioTrack(id);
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
      surface => { if (!nativeShareRef.current) decodedScreenRef.current = surface; }, setScreenNotice, failEncryption);

    // Screen media only. Never detach the microphone graph, even in "off" mode.
    const applyScreenPolicy = (pub: RemoteTrackPublication, peer: RemoteParticipant) => {
      if (cancelled) return false;
      if (keyProvider && !pub.isEncrypted) {
        pub.setSubscribed(false);
        setScreenNotice('已拒收未加密的音视频，请对方核对房间暗语');
        return false;
      }
      const video = pub.source === Track.Source.ScreenShare;
      if (!video && pub.source !== Track.Source.ScreenShareAudio) return true;
      const authorized=sharerRef.current===undefined || peer.identity===sharerRef.current;
      const enabled = authorized && (video ? modeRef.current === 'video' : modeRef.current !== 'off');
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
      const allowed = applyScreenPolicy(pub,participant);
      if (!allowed && (pub.source === Track.Source.ScreenShare || keyProvider && !pub.isEncrypted)) return;
      if (pub.source === Track.Source.Microphone && track.kind === Track.Kind.Audio) {
        micRoutes.attach(participant.identity,false,track.mediaStreamTrack);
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
        screenRoutes.attach(participant.identity,false,track.mediaStreamTrack);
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
          if (applyScreenPolicy(pub,peer) && pub.source === Track.Source.ScreenShare &&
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
      if (voiceOutput.current) unlockAudio();
    };

    const onConnected = () => {
      if (!verify()) return;
      relayUp=true;
      recovery?.success();
      updateAvailability();
      setConnectionError('');
      restoreSubscriptions();
    };
    room.on(RoomEvent.Connected, onConnected);
    room.on(RoomEvent.Reconnected, onConnected);
    const onReconnecting = () => {
      if (cancelled) return;
      relayUp=false;
      updateAvailability();
      if(!cancelled)setConnectionError(direct?'':'正在重新连接音视频');
    };
    room.on(RoomEvent.SignalReconnecting, onReconnecting);
    room.on(RoomEvent.Reconnecting, onReconnecting);
    room.on(RoomEvent.Disconnected, () => {
      if (cancelled) return;
      relayUp=false;
      updateAvailability();
      if(cancelled)return;
      if(recovery){
        if(!direct)setConnectionError('中继暂时断开，正在自动恢复');
        recovery.lost();
        return;
      }
      if(nativeShareRef.current || publishedScreenVideoTrackRef.current)void stopScreenShare();
      setConnected(false);
      setConnectionError('实时音视频连接已断开');
      setMediaParticipants([]);
      setLocalPreview(null);
      setE2eeMediaActive(false);
      resetVoiceInput();
      setIsScreenSharing(false);
      setScreenCaptureInfo(null);
    });

    room.on(RoomEvent.EncryptionError, failEncryption);
    e2eeWorker?.addEventListener('error',failEncryption);
    e2eeWorker?.addEventListener('messageerror',failEncryption);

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
        if(cancelled)return;
        if (pub.source === Track.Source.Microphone) {
          if(!micRoutes.remove(participant.identity,track.mediaStreamTrack))return;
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
          if(screenRoutes.remove(participant.identity,track.mediaStreamTrack)){
            detachScreenAudioTrack(participant.identity);
          }
        }
      }
    );

    room.on(RoomEvent.LocalTrackPublished, (pub) => {
      if(!verify())return;
      if(keyProvider && !pub.isEncrypted)return failEncryption();
      if(pub.source===Track.Source.ScreenShareAudio)syncScreenSound();
      if (pub.source === Track.Source.ScreenShare && pub.videoTrack) {
        if (!pair && pub.videoTrack.mediaStreamTrack===publishedScreenVideoTrackRef.current)
          setLocalPreview(pub.videoTrack);
      }
    });

    room.on(RoomEvent.LocalTrackUnpublished, (pub) => {
      if (cancelled || pair || startingShare.current) return; // Only the SFU leg may have stopped.
      // Explicit stops clear the ref first. A late event from the old share
      // must never tear down its replacement or announce another stop.
      const current = publishedScreenVideoTrackRef.current;
      if (current && pub.source === Track.Source.ScreenShare && pub.track?.mediaStreamTrack === current)
        void stopScreenShare();
    });

    let acknowledge:(()=>void)|undefined;
    room.on(RoomEvent.ParticipantEncryptionStatusChanged,(enabled,participant)=>{
      if(cancelled || !keyProvider || participant!==room.localParticipant)return;
      if(!enabled)return failEncryption();
      acknowledge?.();
    });
    (async () => {
      try {
        if (keyProvider) {
          timeout=window.setTimeout(failEncryption,10000);
          await keyProvider.setKey(e2eePassphrase);
          if(cancelled)return;
          const ready=new Promise<void>(resolve=>{acknowledge=resolve});
          await room.setE2EEEnabled(true);
          if(!room.isE2EEEnabled)await ready;
          window.clearTimeout(timeout);
        }
        if (!verify())return;
        verified=true;
        if (pair && smartSocket) {
          if(preferDirect && myUserId)pair.useSignal(new RoomSignal(smartSocket,myUserId,pair.refresh,pair.inbound));
          let credential={url:livekitUrl,token:livekitToken};
          recovery=new MediaRecovery(async retry=>{
            if(retry)credential=await renewMedia(smartSocket,credential.url,credential.token);
            if(!verify() || room.state!=='disconnected')return;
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
          if(keyProvider && !verified)return failEncryption();
          const detail = err instanceof Error ? err.message : '';
          const media = /could not establish pc connection/i.test(detail);
          const signal = err instanceof ConnectionError &&
            (err.reason === ConnectionErrorReason.ServerUnreachable || err.reason === ConnectionErrorReason.WebSocket);
          setConnectionError(media ? '已连接信令，实时音视频通道未建立' :
            signal ? '无法连接实时音视频服务' : '实时音视频连接失败');
        }
      }
    })();

    function shutdown() {
      if(cancelled)return;
      cancelled = true;
      readyRoom.current=null;
      window.clearTimeout(timeout);
      acknowledge?.();
      startingShare.current?.close();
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
      if (publishedScreenVideoTrackRef.current) {
        try { publishedScreenVideoTrackRef.current.stop(); } catch {}
        publishedScreenVideoTrackRef.current = null;
      }
      if (publishedScreenAudioTrackRef.current) {
        try { publishedScreenAudioTrackRef.current.stop(); } catch {}
        publishedScreenAudioTrackRef.current = null;
      }
      if (remoteScreenTrackRef.current && screenVideoRef.current) remoteScreenTrackRef.current.detach(screenVideoRef.current);
      if(directScreen && screenVideoRef.current?.srcObject===directScreen)screenVideoRef.current.srcObject=null;
      remoteScreenTrackRef.current = null;
      void closeNativeShare();
      for (const pipe of remoteAudioMap.current.values()) {
        disposeVoice(pipe);
      }
      remoteAudioMap.current.clear();
      voiceOutput.current?.dispose();
      voiceOutput.current = null;
      if (speakCooldownTimer.current) {
        window.clearTimeout(speakCooldownTimer.current);
        speakCooldownTimer.current = null;
      }
      // Preserve CinemaAudioEngine across LiveKit reconnects: createMediaElementSource binds
      // <video>/<audio> permanently to its AudioContext, so only detach LiveKit screen streams here.
      cinemaEngineRef.current?.detachAllMediaStreams();
      rawScreenStreamRef.current?.getTracks().forEach((t) => t.stop());
      rawScreenStreamRef.current = null;
      cleanupScreenMixer();
      setLocalPreview(null);
      void room.dispose().catch(()=>{});
      e2eeWorker?.terminate();
      roomRef.current = null;
    }
    return shutdown;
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
    releaseCurrentLocalScreenTracks,
    stopScreenShare,
    closeNativeShare,
    attachRemoteMicTrack,
    attachScreenAudioTrack,
    detachScreenAudioTrack,
    unlockAudio,
    resetVoiceInput,
    suspendVoiceInput,
    syncScreenSound,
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
      if(!allowedRef.current)return {ok:false,error:'请先获得房主投屏授权'};
      if (!room || !connected || !canPublish(room)) {
        return { ok: false, error: '实时音视频尚未连接，请在语音分栏查看连接状态' };
      }

      if(sharerRef.current && sharerRef.current!==myUserIdRef.current)return {ok:false,error:'已有成员正在投屏'};
      if(startingShare.current)return {ok:false,error:'正在切换投屏，请稍后再试'};
      const lifetime=new ShareLifetime();
      startingShare.current=lifetime;
      sound.current={gain:Math.max(0,Math.min(2,config.audioGain)),muted:config.audioMuted};
      setScreenAudioGainState(sound.current.gain);
      setScreenAudioMutedState(sound.current.muted);
      setPreparingShare(true);
      let newStream: MediaStream | null = null;
      let replacedOldTracks = false;
      let committed=false;
      try {
        const e2eeOn = Boolean(e2eePassphrase);
        const codecCaps = await probeVideoCodecCapabilities(e2eeOn);
        lifetime.check();
        const hasWanViewer = membersRef.current.some((member) => member.userId !== myUserIdRef.current && !member.isLan);
        const codecPlan = resolvePublishVideoCodec(config.videoCodec || 'h264', codecCaps, e2eeOn, publicRoom || hasWanViewer);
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
          lifetime.check();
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
          lifetime.check();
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
          lifetime.check();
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
            lifetime.check();
            usingNative = true;
            if(nativeAvc && !compressed)codecPlan.fallbackNotice='H.264 单次硬编已启用，分发路径随带宽和协助者调整。';
          } catch (error) {
            if (nativeShareRef.current !== share || lifetime.closed) return { ok: false, error: '投屏已结束' };
            await closeNativeShare();
            lifetime.check();
            codecPlan.primary = 'h264';
            codecPlan.backup = 'vp8';
            codecPlan.fallbackNotice = String(error) + ' (H.264)';
            await window.syncstageDesktop.prepareCapture?.({ sourceId: config.sourceId, audioMode: effectiveAudioMode });
            lifetime.check();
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

          // While the old share drains, this stream hasn't entered the active refs yet.
          const stagedStream=newStream;
          lifetime.own(()=>stagedStream.getTracks().forEach(track=>track.stop()));
          lifetime.check();
          videoTrack = newStream.getVideoTracks()[0];
          if (!videoTrack) {
            newStream.getTracks().forEach((t) => t.stop());
            return { ok: false, error: '未获取到有效画面轨' };
          }

          // 平滑释放旧推流轨道（不触发 screenshare:announce=false，防止观众端闪切回旧流）
          await releaseCurrentLocalScreenTracks();
          lifetime.check();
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
          lifetime.check();
        }

        // OBS 风格推流前音频混音管线：支持 Windows 原生 WASAPI 窗口独占/排除本软件零回环采音，以及标准桌面采音
        let hasAudio = false;

        let mixerSource: AudioNode | null = null;
        let mixCtx: AudioContext | null = null;
        const audioContext=()=>{
          const ctx=new AudioContext({sampleRate:48000});
          lifetime.own(()=>{if(ctx.state!=='closed')void ctx.close().catch(()=>{});});
          return ctx;
        };

        if (useDesktopNativeWasapi && window.syncstageDesktop?.startWasapiCapture && window.syncstageDesktop?.onWasapiPcm) {
          const capRes = await window.syncstageDesktop.startWasapiCapture({
            mode: effectiveAudioMode === 'window' ? 'window' : 'system_no_self',
            sourceId: config.audioWindowId ?? config.sourceId,
          });
          if(capRes.ok)lifetime.own(()=>{void window.syncstageDesktop?.stopWasapiCapture?.().catch(()=>{});});
          lifetime.check();
          if (capRes.ok) {
            mixCtx = audioContext();
            if (mixCtx.state === 'suspended') {
              await mixCtx.resume().catch(() => {});
              lifetime.check();
            }
            await mixCtx.audioWorklet.addModule(wasapiWorkletUrl);
            lifetime.check();
            const workletNode = new AudioWorkletNode(mixCtx, 'wasapi-pcm-processor', {
              numberOfInputs: 0,
              numberOfOutputs: 1,
              outputChannelCount: [2],
            });
            const unsubWasapi = window.syncstageDesktop.onWasapiPcm((rawBytes) => {
              const aligned = new Uint8Array(rawBytes.byteLength);
              aligned.set(rawBytes);
              const f32 = new Float32Array(aligned.buffer);
              workletNode.port.postMessage(f32, [f32.buffer]);
            });
            lifetime.own(unsubWasapi);
            mixerSource = workletNode;
            hasAudio = true;
          } else {
            audioNotice = `当前投屏只有画面。进程采音失败：${capRes.error || '设备不可用'}`;
          }
        }

        if (!mixerSource && effectiveAudioMode !== 'none') {
          const rawAudioTrack = rawScreenStreamRef.current?.getAudioTracks()[0];
          if (rawAudioTrack) {
            mixCtx = audioContext();
            if (mixCtx.state === 'suspended') {
              await mixCtx.resume().catch(() => {});
              lifetime.check();
            }
            mixerSource = mixCtx.createMediaStreamSource(new MediaStream([rawAudioTrack]));
            hasAudio = true;
          }
        }

        if (mixerSource && mixCtx) {
          const gainNode = mixCtx.createGain();
          gainNode.channelCount = 2;
          gainNode.channelCountMode = 'explicit';
          gainNode.gain.value = 0;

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
            lifetime,
          };

          const processedAudioTrack = dest.stream.getAudioTracks()[0];
          if (processedAudioTrack) {
            publishedScreenAudioTrackRef.current = processedAudioTrack;
            syncScreenSound();
            await publishMedia(room,processedAudioTrack, {
              source: Track.Source.ScreenShareAudio,
              dtx: false,
              red: true,
              forceStereo: true,
              audioPreset: { maxBitrate: 160_000 },
            });
            lifetime.check();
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

        committed=true;
        setShareEpoch(n => n + 1);
        setIsScreenSharing(true);
        socketRef.current?.emit('screenshare:announce', { active: true });
        socketRef.current?.emit('room:set_screen_transform', config.transform);
        return { ok: true, notice: [audioNotice, codecPlan.fallbackNotice].filter(Boolean).join(' · ') || undefined };
      } catch (err) {
        if (newStream) {
          newStream.getTracks().forEach((t) => t.stop());
        }
        if (replacedOldTracks && !lifetime.closed && roomRef.current===room) {
          await stopScreenShare();
        }
        return {
          ok: false,
          error: err instanceof Error ? err.message : '取消或无法开启桌面投屏',
        };
      } finally {
        if(!committed)lifetime.close();
        if(startingShare.current===lifetime){
          startingShare.current=null;
          setPreparingShare(false);
        }
      }
    },
    [connected, canPublish, syncScreenSound, e2eePassphrase, publicRoom, preferDirect, adaptiveRate, livekitUrl, livekitToken, closeNativeShare, releaseCurrentLocalScreenTracks, screenVideoRef, stopScreenShare]
  );

  useEffect(() => { if (!screenSharerIdentity) setScreenNotice(''); }, [screenSharerIdentity, livekitToken]);

  const setScreenAudioGain = useCallback(
    (gain: number) => {
      const clamped = Math.max(0, Math.min(2, gain));
      sound.current.gain=clamped;
      setScreenAudioGainState(clamped);
      syncScreenSound();
    },
    [syncScreenSound]
  );

  const setScreenAudioMuted = useCallback(
    (muted: boolean) => {
      sound.current.muted=muted;
      setScreenAudioMutedState(muted);
      syncScreenSound();
    },
    [syncScreenSound]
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
    isScreenSharing, preparingShare, globalStop,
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
    unlockAudio,
  };
}
