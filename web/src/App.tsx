import type {LookTarget} from './utils/hallFixtures';
import {aimPage,readLookResponse,saveLookResponse,readSensitivity,saveSensitivity,readInertia,saveInertia} from './utils/seatLook';
import {clientVersion} from './utils/clientVersion';
import { RoomSounds, soundInfo } from './utils/roomSounds';
import { bindRoomRotation } from './utils/roomRotation';
import { observeRoomExit, validRoster } from './utils/roomExit';
import { CinemaNotice } from './components/CinemaNotice';
import { CinemaNotices, knockChanges, loadNoticePreferences, saveNoticePreferences } from './utils/cinemaNotices';
import { knockBell } from './utils/knockBell';
import { useRoomPanels } from './components/RoomPanels';
import { readCinemaView, saveCinemaView } from './utils/cinemaView';
import React, { useEffect, useRef, useState, useCallback } from 'react';
import { io, type Socket } from 'socket.io-client';
import { JoinLobbyModal } from './components/JoinLobbyModal';
import { coordinator } from './components/RoomLabEntry';
import { useCinemaAccount } from './hooks/useCinemaAccount';
import { PanelMaterials } from './components/PanelMaterials';
import { RoomEntryTransition, type EmblemSnapshot, type RoomEntryPhase, type WordmarkRect } from './components/RoomEntryTransition';
import { FavoriteTeamDialog } from './components/FavoriteTeamDialog';
import { HostApprovalBar } from './components/HostApprovalBar';
import { useFrameCapture } from './hooks/useFrameCapture';
import { UpdateModal, UpdateCountdown } from './components/UpdateModal';
import { useDesktopUpdates } from './hooks/useDesktopUpdates';
import { Theater3DStage } from './components/Theater3DStage';
import { useCinemaControls } from './hooks/useCinemaControls';
import './components/CinemaView.css';
import './components/CinemaControls.css';
import { recordEvent } from './utils/playbackReport';
import { SideInteractionDock } from './components/SideInteractionDock';
import { PersonalSettings, type SettingsPage } from './components/PersonalSettings';
import { readCasualAvatar,saveAvatarPatch } from './utils/avatarPreferences';
import { virtualKey } from './utils/voiceInput';
import { ScreenSharePanel } from './components/ScreenSharePanel';
import { SecondaryPipOverlay, SecondaryVideoCanvas, type PipPlacement } from './components/SecondaryPipOverlay';
import { CameraCropModal } from './components/CameraCropModal';
import { StageSplitDivider } from './components/StageSplitDivider';
import { useAutoAlignBuffer } from './hooks/useAutoAlignBuffer';
import { useLiveDanmaku } from './hooks/useLiveDanmaku';
import { useRoomStreamSelection } from './hooks/useRoomStreamSelection';
import { useSyncPlayer } from './hooks/useSyncPlayer';
import { useVoiceAndScreen } from './hooks/useVoiceAndScreen';
import { measureFineVisualResidual, runVisualAutoAlign } from './utils/autoAlign';
import { roomAppearance, findFavoriteTeam, loadFavoriteTeam, rememberFavoriteTeam } from './utils/favoriteTeams';
import {
  base64ToArrayBuffer,
  decryptBinaryBuffer,
  decryptJsonPayload,
} from './utils/e2eeCrypto';
import {
  DEFAULT_SCREEN_TRANSFORM,
  THEATER_REACTION_SHORTCUTS,
  type SecondaryPipConfig,
  type StageLayoutMode,
  type AuthSessionBundle,
  type ChatMessageItem,
  type EncryptedMediaClearPayload,
  type KnockRequestItem,
  type RoomStateSnapshot,
  type ScreenTransformConfig,
  type SoundItem,
  type SoundPlayEvent,
  type TheaterCameraMode,
  type TheaterReactionEvent,
  type TheaterReactionType,
  type VoiceClipEvent,
} from './types';

export default function App() {
  const [auth, setAuth] = useState<AuthSessionBundle | null>(null);
  const [favoriteTeam, setFavoriteTeam] = useState(loadFavoriteTeam);
  const [roomEntryAnimation, setRoomEntryAnimation] = useState(() => {
    try { return localStorage.getItem('syncstage_room_entry_animation') !== 'false'; }
    catch { return true; }
  });
  useEffect(()=>{
    document.documentElement.dataset.uiMotion=String(roomEntryAnimation);
    return ()=>{delete document.documentElement.dataset.uiMotion};
  },[roomEntryAnimation]);
  const handleRoomEntryAnimationChange = (enabled: boolean) => {
    setRoomEntryAnimation(enabled);
    try { localStorage.setItem('syncstage_room_entry_animation', String(enabled)); } catch {}
  };
  const [entryPhase, setEntryPhase] = useState<RoomEntryPhase>('idle');
  const [entryWordmarkRect, setEntryWordmarkRect] = useState<WordmarkRect | null>(null);
  const [entryAudioGain, setEntryAudioGain] = useState(1);
  const entryWakeRef = useRef(1);
  const pendingAuthRef = useRef<AuthSessionBundle | null>(null);

  const [exitNotice, setExitNotice] = useState('');
  const handleStartRoomEntry = useCallback((bundle: AuthSessionBundle) => {
    setSettingsPage(undefined);
    setExitNotice('');
    if (!roomEntryAnimation) {
      setAuth(bundle);
      return;
    }
    const emblemEls = Array.from(document.querySelectorAll<HTMLElement>('.lobby-team-theme__emblem'));
    const emblems: EmblemSnapshot[] = emblemEls
      .map((emEl) => {
        const text = emEl.textContent || '';
        if (!text.trim()) return null;
        const r = emEl.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return null;
        const style = window.getComputedStyle(emEl);
        const fontSize = parseFloat(style.fontSize) || 14;
        const lineHeight = parseFloat(style.lineHeight) || fontSize * 0.87;
        let rotationRad = 0;
        let scale = 1;
        if (style.transform && style.transform !== 'none') {
          try {
            const m = new DOMMatrix(style.transform);
            rotationRad = Math.atan2(m.b, m.a);
            scale = Math.hypot(m.a, m.b) || 1;
          } catch {}
        }
        return {
          text,
          centerX: r.left + r.width * 0.5,
          centerY: r.top + r.height * 0.5,
          width: r.width,
          height: r.height,
          fontSize,
          lineHeight,
          rotationRad,
          scale,
          color: style.color || '#22212a',
          opacity: parseFloat(style.opacity) || 0.7,
        };
      })
      .filter((item): item is EmblemSnapshot => item !== null);

    const el = document.querySelector('[data-wordmark-anchor="true"]');
    const rect = el?.getBoundingClientRect();
    setEntryWordmarkRect(
      rect && rect.width > 20 && rect.height > 20
        ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height, themed: Boolean(favoriteTeam), emblems }
        : { left: window.innerWidth * 0.24, top: window.innerHeight * 0.34, width: window.innerWidth * 0.52, height: window.innerHeight * 0.24, themed: Boolean(favoriteTeam), emblems }
    );
    pendingAuthRef.current = bundle;
    entryWakeRef.current = 0;
    setEntryAudioGain(0);
    setEntryPhase('exiting');
  }, [favoriteTeam, roomEntryAnimation]);

  const handleMountTheater = useCallback(() => {
    if (pendingAuthRef.current) {
      setAuth(pendingAuthRef.current);
      pendingAuthRef.current = null;
    }
  }, []);

  const handleEntryComplete = useCallback(() => {
    if (pendingAuthRef.current) {
      setAuth(pendingAuthRef.current);
      pendingAuthRef.current = null;
    }
    entryWakeRef.current = 1;
    setEntryAudioGain(1);
    setEntryPhase('idle');
  }, []);
  const [showFavoriteTeam, setShowFavoriteTeam] = useState(false);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [rawRoomState, setRawRoomState] = useState<RoomStateSnapshot | null>(null);
  const [roomState, setRoomState] = useState<RoomStateSnapshot | null>(null);
  const [preferences,changePreferences]=useState(loadNoticePreferences);
  const [roomOnline,setRoomOnline]=useState(false);
  const alertSession=React.useMemo(()=>{
    const bell=knockBell();
    return {bell,notices:new CinemaNotices(bell,undefined,
      ()=>!!document.querySelector('dialog[open],[data-room-modal],.rp-pop'))};
  },[auth?.serverUrl,auth?.roomCode,auth?.token,auth?.user.role]);
  const {notices}=alertSession;
  useEffect(()=>()=>{alertSession.notices.reset();alertSession.bell.close()},[alertSession]);
  const [knocks, setKnocks] = useState<KnockRequestItem[]>([]);
  const [keyStatus,setKeyStatus]=useState<'legacy'|'ready'|'changing'|'failed'>('legacy');
  const changingKeys=keyStatus==='changing'||keyStatus==='failed';
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [latestMessage, setLatestMessage] = useState<ChatMessageItem | null>(null);
  const [sounds, setSounds] = useState<SoundItem[]>([]);
  const [latestReaction, setLatestReaction] = useState<TheaterReactionEvent | null>(null);
  const [wanEgressMbps, setWanEgressMbps] = useState<number>(0);
  const [toastBanner, setToastBanner] = useState<string | null>(null);

  const [lookSensitivity,setLookSensitivity]=useState(readSensitivity);
  const [lookInertia,setLookInertia]=useState(readInertia);
  const [lookResponse,setLookResponse]=useState(readLookResponse);
  const [mouseLook,setMouseLook]=useState(()=>{
    try{return localStorage.getItem('syncstage_mouse_look')!=='false'}catch{return true}
  });
  const [seatCue,setSeatCue]=useState<{target:LookTarget}>();
  const [seatHeight,setSeatHeight]=useState(()=>{
    try{
      const value=Number(localStorage.getItem('syncstage_seat_height'));
      return [-.025,.06].includes(value)?value:0;
    }catch{return 0}
  });
  const [closeUp,setCloseUp]=useState(false);
  const [cameraMode, setCameraMode] = useState<TheaterCameraMode>('seat');
  const [showAvatarNames, setShowAvatarNames] = useState(() => {
    try { return localStorage.getItem('syncstage_avatar_names') === 'true'; }
    catch { return false; }
  });
  const toggleAvatarNames = (show: boolean) => {
    setShowAvatarNames(show);
    try { localStorage.setItem('syncstage_avatar_names', String(show)); } catch {}
  };
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [view, setView] = useState(readCinemaView);
  const [casualAvatar,setCasualAvatar] = useState(readCasualAvatar);
  const cinemaAccount=useCinemaAccount(coordinator,casualAvatar,favoriteTeam,profile=>{
    setCasualAvatar(profile?.avatar??readCasualAvatar());
    setFavoriteTeam(profile?findFavoriteTeam(profile.teamId):loadFavoriteTeam());
  });
  const [settingsPage,setSettingsPage] = useState<SettingsPage>();
  const lastPage = useRef<SettingsPage>('picture');
  const openSettings = (next:SettingsPage = lastPage.current) => {
    lastPage.current=next;
    setSettingsPage(next);
  };
  const screenControls=useRef<HTMLDivElement>(null);
  const armControls=useRef<HTMLDivElement>(null);
  const panels = useRoomPanels(openSettings);
  const roomShell = useCinemaControls(Boolean(auth && !settingsPage && !panels.page &&
    (roomState?.streamUrl || roomState?.nasMovie || roomState?.sourceMode === 'webrtc_screenshare' || roomState?.encryptedMediaEnvelope)), Boolean(auth && !settingsPage));
  const [danmakuEnabled, setDanmakuEnabled] = useState(true);
  const [spatialAudioEnabled, setSpatialAudioEnabled] = useState(() => {
    try { return localStorage.getItem('syncstage_spatial_voice') === 'true'; }
    catch { return false; }
  });
  const handleToggleSpatialAudio = useCallback((enabled: boolean) => {
    setSpatialAudioEnabled(enabled);
    try { localStorage.setItem('syncstage_spatial_voice', String(enabled)); } catch {}
  }, []);
  const [autoDucking, setAutoDucking] = useState(()=>{
    try {
      const saved=localStorage.getItem('syncstage_auto_duck');
      return saved===null?!!localStorage.getItem('syncstage_voice_settings'):saved==='true';
    }catch{return false}
  });
  useEffect(()=>{
    try{localStorage.setItem('syncstage_auto_duck',String(autoDucking))}catch{}
  },[autoDucking]);
  const shareOpen=panels.page==='share'&&!!auth&&(!auth.roomCode||!!auth.livekitUrl)&&
    (auth.user.role==='host'||!!auth.user.canScreenShare);
  const [autoAlignProgress, setAutoAlignProgress] = useState<number | null>(null);
  const [layoutMode, setLayoutMode] = useState<StageLayoutMode>('theater_pip');
  const [splitRatio, setSplitRatio] = useState(50);
  const [pipPlacement, setPipPlacement] = useState<PipPlacement>({});
  const [showCrop, setShowCrop] = useState(false);
  const [viewerCrop, setViewerCrop] = useState<{ source: string; pip: SecondaryPipConfig } | null>(null);

  const [primaryVolume, setPrimaryVolume] = useState(0.85);
  const lastPrimaryVolumeRef = useRef(0.85);
  const handleChangePrimaryVolume = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, vol));
    if (clamped > 0.001) lastPrimaryVolumeRef.current = clamped;
    setPrimaryVolume(clamped);
  }, []);
  const handleTogglePrimaryMute = useCallback(() => {
    setPrimaryVolume((prev) => {
      if (prev > 0.001) {
        lastPrimaryVolumeRef.current = prev;
        return 0;
      }
      return lastPrimaryVolumeRef.current || 0.85;
    });
  }, []);
  const autoAlignAbortRef = useRef<AbortController | null>(null);
  const autoAlignedActiveRef = useRef(false);
  const [secondaryVolume, setSecondaryVolume] = useState(0.9);
  const [masterVoiceVolume, setMasterVoiceVolume] = useState(1.0);
  const [sfxVolume, setSfxVolume] = useState<number>(() => {
    const saved = Number(localStorage.getItem('syncstage_sfx_volume'));
    if (Number.isFinite(saved) && saved >= 0 && saved <= 1 && localStorage.getItem('syncstage_sfx_volume') !== null) {
      return saved;
    }
    return 0.35;
  });

  const [cinemaAudioEnabled, setCinemaAudioEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('syncstage_cinema_audio') === 'true';
    } catch {
      return false;
    }
  });

  const handleToggleCinemaAudio = useCallback((next: boolean) => {
    setCinemaAudioEnabled(next);
    try {
      localStorage.setItem('syncstage_cinema_audio', String(next));
    } catch {}
  }, []);

  const handleChangeSfxVolume = useCallback((next: number) => {
    const clamped = Math.max(0, Math.min(1, Number(next.toFixed(2))));
    setSfxVolume(clamped);
    try {
      localStorage.setItem('syncstage_sfx_volume', String(clamped));
    } catch {}
  }, []);

  const stageMainRef = useRef<HTMLElement | null>(null);
  const directVideoRef = useRef<HTMLVideoElement | null>(null);
  const primaryAudioRef = useRef<HTMLAudioElement | null>(null);
  const screenShareVideoRef = useRef<HTMLVideoElement | null>(null);
  const secondaryAudioRef = useRef<HTMLVideoElement | null>(null);
  const soundPlayer = useRef<RoomSounds | null>(null);
  const sfxVolRef = useRef(sfxVolume);
  sfxVolRef.current = sfxVolume;
  const reactionAudioPoolRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const envelopeCacheRef = useRef<{
    passphrase: string;
    envelope: string;
    clear: EncryptedMediaClearPayload | null;
  } | null>(null);

  const e2eePassphrase = auth?.e2eePassphrase || '';

  const showToast = useCallback((msg: string) => {
    setToastBanner(msg);
    window.setTimeout(() => {
      setToastBanner((prev) => (prev === msg ? null : prev));
    }, 3400);
  }, []);

  const houseLightsOn = rawRoomState?.houseLightsOn === true;
  const toggleHouseLights = () => {
    if (!socket?.connected || !rawRoomState) {
      showToast('房间尚未连接，请稍后再试');
      return;
    }
    if (typeof rawRoomState.houseLightsOn !== 'boolean') {
      showToast('当前房间服务需要升级才能同步灯光');
      return;
    }
    socket.emit('theater:set_lights', { on: !houseLightsOn });
  };

  const transfer = useDesktopUpdates(Boolean(auth), entryPhase !== 'idle',
    Boolean(settingsPage || showFavoriteTeam || showCrop || exitNotice), showToast);
  const { button: updateButton, update, show: showUpdate } = transfer;

  // 客户端本地解密房间流地址与节目名信封（带密文缓存，避免 room:members 高频更新触发重复异步 PBKDF2/AES 解密）
  useEffect(() => {
    let cancelled = false;
    if (!rawRoomState) {
      setRoomState(null);
      return;
    }
    const env = rawRoomState.encryptedMediaEnvelope;
    if (!env) {
      setRoomState(rawRoomState);
      return;
    }
    if (!e2eePassphrase) {
      setRoomState({
        ...rawRoomState,
        streamTitle: '🔒 需输入匹配的 E2EE 暗语方可解密片源',
      });
      return;
    }

    const applyClear = (clear: EncryptedMediaClearPayload | null) => {
      if (!clear) {
        setRoomState({
          ...rawRoomState,
          streamTitle: '🔒 E2EE 密钥不匹配，无法解密流地址',
        });
      } else {
        setRoomState({
          ...rawRoomState,
          streamUrl: clear.streamUrl,
          primaryAudioUrl: clear.primaryAudioUrl || '',
          streamTitle: clear.streamTitle,
          referer: clear.referer,
          secondaryStream: clear.secondaryStream,
          identities: clear.identities,
        });
      }
    };

    const cached = envelopeCacheRef.current;
    if (cached && cached.passphrase === e2eePassphrase && cached.envelope === env) {
      applyClear(cached.clear);
      return;
    }

    decryptJsonPayload<EncryptedMediaClearPayload>(e2eePassphrase, env).then((clear) => {
      if (cancelled) return;
      envelopeCacheRef.current = { passphrase: e2eePassphrase, envelope: env, clear };
      applyClear(clear);
    });
    return () => {
      cancelled = true;
    };
  }, [rawRoomState, e2eePassphrase]);

  const voice = useVoiceAndScreen({
    preferDirect: auth?.preferDirect,
    treeRole: auth?.treeRole,
    treeBudget: auth?.treeBudget,
    syncPlayout: auth?.syncPlayout,
    adaptiveRate: auth?.adaptiveRate,
    livekitUrl: auth?.livekitUrl || null,
    // Wait for the first room policy before allowing a keyless media connection.
    livekitToken: !changingKeys && (rawRoomState || auth?.roomCode) ? auth?.livekitToken || null : null,
    e2eePassphrase,
    e2eeRequired: Boolean(auth?.roomCode || rawRoomState?.e2eeRequired),
    publicRoom: Boolean(rawRoomState?.publicMode || rawRoomState?.deployMode === 'cloud'),
    socket,
    roomDiagnostics:!!auth?.roomCode,
    screenVideoRef: screenShareVideoRef,
    shareAllowed:auth?.user.role==='host'||!!auth?.user.canScreenShare &&
      rawRoomState?.members.find(m=>m.userId===auth.user.userId)?.canScreenShare!==false,
    screenSharerIdentity: rawRoomState?.members.find(m=>m.userId===rawRoomState.screenSharerIdentity&&
      (m.role==='host'||m.canScreenShare))?.userId??null,
    directVideoRef,
    primaryAudioRef,
    members: roomState?.members || [],
    myUserId: auth?.user.userId || null,
    masterVoiceVolume: masterVoiceVolume * entryAudioGain,
    screenAudioVolume: primaryVolume * entryAudioGain,
    spatialAudioEnabled,
    cinemaAudioEnabled,
    hasMediaElements: Boolean(auth),
    autoDucking,
    levelMeterActive: shareOpen,
  });

  const meInRoom = roomState?.members.find((m) => m.userId === auth?.user.userId);
  useEffect(()=>{
    if(cameraMode!=='audience'||!meInRoom?.seatId)setCloseUp(false);
  },[cameraMode,meInRoom?.seatId]);
  const clientIsLan = Boolean(meInRoom?.isLan ?? auth?.user.isLan);

  const roomStreams = useRoomStreamSelection({
    socket, roomState, host: auth?.user.role === 'host', passphrase: e2eePassphrase,
    sessionId: auth?.token, notify: showToast,
  });
  const syncPlayer = useSyncPlayer({
    serverUrl: auth?.serverUrl || '',
    authToken: auth?.token || '',
    clientIsLan,
    videoRef: directVideoRef,
    primaryAudioRef,
    secondaryAudioRef,
    socket,
    roomState: roomStreams.playbackRoom,
    primaryVolume: primaryVolume * entryAudioGain,
    secondaryVolume: secondaryVolume * entryAudioGain,
    autoDucking,
    isSomeoneSpeaking: voice.isSomeoneSpeaking,
    identities: roomStreams.identities,
    onStreamExhausted: roomStreams.tryFallback,
  });
  const alignmentRoom = roomStreams.playbackRoom;
  const alignmentPrimaryUrl = alignmentRoom?.sourceMode === 'direct_stream' ? alignmentRoom.streamUrl : '';
  const alignmentSecondaryUrl = alignmentRoom?.secondaryStream?.streamUrl ?? '';
  const alignmentOffset = alignmentRoom?.secondaryStream?.offsetSec ?? 0;
  const alignHistory = useAutoAlignBuffer(
    directVideoRef, secondaryAudioRef, alignmentPrimaryUrl, alignmentSecondaryUrl, alignmentOffset,
  );
  useEffect(() => {
    autoAlignedActiveRef.current = false;
    return () => autoAlignAbortRef.current?.abort();
  }, [alignmentPrimaryUrl, alignmentSecondaryUrl]);

  // 后台静默防漂移：自动对齐成功后每 25 秒低开销复测一次 15 FPS 残差，超 140ms 自动无感变速拉回
  useEffect(() => {
    if (!alignmentPrimaryUrl || !alignmentSecondaryUrl || alignmentRoom?.mode !== 'live') return;
    let disposed = false;
    let activeCtrl: AbortController | null = null;
    const timer = window.setInterval(async () => {
      if (disposed || document.hidden || !autoAlignedActiveRef.current || autoAlignAbortRef.current || activeCtrl) return;
      if (!syncPlayerRef.current.isPrimarySettled()) return;
      const ctrl = new AbortController();
      activeCtrl = ctrl;
      try {
        const fine = await measureFineVisualResidual(
          directVideoRef.current,
          secondaryAudioRef.current,
          { durationMs: 2400, maxLagSec: 2.0, signal: ctrl.signal }
        );
        if (
          !disposed &&
          !ctrl.signal.aborted &&
          fine.ok &&
          fine.confidence >= 0.80 &&
          fine.margin >= 0.05 &&
          Math.abs(fine.residualSec) >= 0.14 &&
          Math.abs(fine.residualSec) <= 1.8
        ) {
          syncPlayerRef.current.applyFineNudge(fine.residualSec);
        }
      } finally {
        if (activeCtrl === ctrl) activeCtrl = null;
      }
    }, 25_000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      activeCtrl?.abort();
    };
  }, [alignmentPrimaryUrl, alignmentSecondaryUrl, alignmentRoom?.mode]);

  const liveDanmaku = useLiveDanmaku(roomStreams.identities, syncPlayer.danmakuDelayMs);
  const secondary = roomState?.sourceMode === 'direct_stream' && roomState.secondaryStream?.streamUrl
    ? roomState.secondaryStream : null;
  const secondaryKey = secondary ? roomStreams.identities.secondary?.originalUrl || secondary.streamUrl : '';
  const effectivePip = viewerCrop?.source === secondaryKey ? viewerCrop.pip : secondary?.pip;

  useEffect(() => {
    setShowCrop(false);
  }, [secondaryKey]);

  useEffect(() => {
    setMessages([]);
    setLatestMessage(null);
    setLatestReaction(null);
    setSounds([]);
  }, [auth?.token]);

  useEffect(() => {
    setLayoutMode('theater_pip');
    setSplitRatio(50);
    setPipPlacement({});
    setViewerCrop(null);
    setCameraMode('seat');
    setSeatCue(undefined);
    panels.close();
    setKnocks([]);
    liveDanmaku.setEnabled(false);
  }, [auth?.token, liveDanmaku.setEnabled]);

  const showVoiceSettings = settingsPage === 'microphone';
  const returnToLobby = useCallback((notice = '') => {
    envelopeCacheRef.current = null;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    autoAlignAbortRef.current?.abort();
    pendingAuthRef.current = null;
    setEntryPhase('idle');
    entryWakeRef.current = 1;
    setEntryAudioGain(1);
    setSettingsPage(undefined);
    panels.close();
    setShowFavoriteTeam(false);
    setToastBanner(null);
    setExitNotice(notice);
    setAuth(null);
    setRawRoomState(null);
    setMessages([]);
  }, []);

  const syncPlayerRef = useRef(syncPlayer);
  useEffect(() => { recordEvent(auth ? 'room' : 'lobby'); }, [auth?.token]);
  useEffect(() => {
    if (syncPlayer.streamError) recordEvent('error', syncPlayer.streamError);
  }, [syncPlayer.streamError]);
  useEffect(() => {
    if (auth) recordEvent(voice.connected ? 'online' : 'offline');
  }, [auth?.token, voice.connected]);
  syncPlayerRef.current = syncPlayer;

  useEffect(() => {
    if (!auth) return;

    const endpoint = auth.roomCode ? new URL(auth.serverUrl) : null;
    const sock = io(endpoint?.origin || auth.serverUrl, {
      ...(endpoint && {path:endpoint.pathname.replace(/\/$/,'')+'/socket.io'}),
      auth: { clientVersion, token: auth.token, roomCode: auth.roomCode, numberJoin: auth.roomCode ? 1 : undefined,
        rotation:auth.roomCode?1:undefined, grantAck:auth.roomCode?1:undefined },
      transports: ['websocket', 'polling'],
    });
    setSocket(sock);

    let active = true;
    // Key updates must not tear down this authenticated signaling session.
    let roomKey=auth.e2eePassphrase||'';
    const player = new RoomSounds({serverUrl:auth.serverUrl,token:auth.token,key:roomKey,
      lab:!!auth.roomCode,clock:()=>syncPlayerRef.current.roomTime(),notice:showToast});
    soundPlayer.current=player;
    player.volume(sfxVolRef.current);
    const pauseMedia=()=>{
      const media=voiceRef.current;
      media.reset();
      if(media.preparingShare||media.isScreenSharing)void media.stopScreenShare();
      setKeyStatus('changing');
    };
    const unbindKeys=auth.roomCode?bindRoomRotation(sock,auth.roomCode,auth.user.userId,auth.user.role==='host',roomKey,{
      pause:pauseMedia,
      install:(key,{token,stream,canScreenShare})=>{
        if(!active)return;
        roomKey=key;
        player.rotate(key);
        envelopeCacheRef.current=null;
        setRawRoomState(prev=>prev?{...prev,encryptedMediaEnvelope:stream}:prev);
        setAuth(prev=>prev?.token===auth.token?{...prev,e2eePassphrase:key,livekitToken:token,
          user:{...prev.user,canScreenShare:canScreenShare??prev.user.canScreenShare}}:prev);
        setKeyStatus('ready');
        showToast('房间密钥已更新 · 请按需重新开麦或投屏');
      },
      failure:()=>{pauseMedia();setKeyStatus('failed');showToast('密钥更新未完成，音视频已暂停，请房主在成员页重试')}
    }):undefined;
    if(auth.roomCode)sock.on('keys:status',status=>{
      if(!active||status?.supported!==true)return;
      if(status.paused){pauseMedia();setKeyStatus('failed')}
      else setKeyStatus(previous=>previous==='legacy'?'ready':previous);
    });
    let revision=0;
    const catalog=async (items:SoundItem[])=>{
      const current=++revision;
      player.catalog(items);
      const rows=await Promise.all(items.map(async item=>({...item,...await soundInfo(player.assetKey(item.id),item)})));
      if(active&&current===revision)setSounds(rows);
    };
    // Smart rooms push the current catalog on every accepted socket, including reconnects.
    if(!auth.roomCode)sock.on('connect',()=>{
      const before=revision;
      void fetch(auth.serverUrl+'/api/sounds',{headers:{Authorization:'Bearer '+auth.token}})
        .then(r=>r.json()).then(d=>{
          if(active&&before===revision&&Array.isArray(d?.sounds))void catalog(d.sounds);
        }).catch(()=>{});
    });

    sock.on('room:state', (snap: RoomStateSnapshot) => {
      if (!active || !validRoster(snap?.members)) return;
      player.state(snap.bgmTrack,snap.serverNow);
      if(auth.user.role!=='host'){
        const me=snap.members.find(m=>m.userId===auth.user.userId);
        if(me && !me.canScreenShare){
          const media=voiceRef.current;
          if(media.isScreenSharing||media.preparingShare)void media.stopScreenShare();
          setAuth(prev=>prev?.token===auth.token&&prev.user.canScreenShare?
            {...prev,user:{...prev.user,canScreenShare:false}}:prev);
        }
      }
      setRawRoomState(snap);
      setWanEgressMbps(snap.wanEgressMbps || 0);
    });

    sock.on('room:members', (members: RoomStateSnapshot['members']) => {
      if (!active || !validRoster(members)) return;
      setRawRoomState((prev) => (prev ? { ...prev, members } : prev));
    });

    sock.on('network:egress_stats', (d: { wanEgressMbps: number }) => {
      setWanEgressMbps(Number(d?.wanEgressMbps || 0));
    });

    let changed=knockChanges();
    const disconnected=()=>{
      changed=knockChanges();
      notices.reset();
      setRoomOnline(false);
      setKnocks([]);
    };
    sock.on('disconnect',disconnected);
    sock.on('connect',()=>{if(active)setRoomOnline(true)});
    sock.on('host:knock_list', (d: { knocks: KnockRequestItem[] }) => {
      if(!active||auth.user.role!=='host'||!Array.isArray(d?.knocks)||
          d.knocks.some(k=>!k||typeof k.knockId!=='string'||!k.knockId))return;
      const unique=new Map(d.knocks.map(k=>[k.knockId,k]));
      setKnocks([...unique.values()]);
      notices.knocks(unique.size,changed([...unique.keys()]));
    });

    let appliedGrant='';
    sock.on(
      'auth:livekit_token_refreshed',
      (d: { canScreenShare: boolean; livekitToken: string; revision?:string }) => {
        if(!active)return;
        if(d.revision){
          sock.emit('auth:media_applied',d.revision);
          if(appliedGrant===d.revision)return;
          appliedGrant=d.revision;
        }
        setAuth((prev) =>
          prev?.token===auth.token
            ? {
                ...prev,
                livekitToken: d.livekitToken,
                user: { ...prev.user, canScreenShare: d.canScreenShare },
              }
            : prev
        );
        showToast(
          d.canScreenShare ? '房主已授权你使用 E2EE 桌面投屏！' : '你的桌面投屏权限已被收回'
        );
      }
    );

    sock.on('chat:message', async (msg: ChatMessageItem) => {
      if (!active || !msg || typeof msg.id !== 'string') return;
      let resolvedMsg = msg;
      if (msg.encryptedChatEnvelope) {
        const clear = await decryptJsonPayload<{ text: string; color?: string }>(
          roomKey,
          msg.encryptedChatEnvelope
        );
        resolvedMsg = {
          ...msg,
          text: typeof clear?.text === 'string' ? clear.text : '🔒 [E2EE 密钥不匹配，无法解密此消息]',
          color: typeof clear?.color === 'string' ? clear.color : '#ffffff',
        };
      }
      if (!active || typeof resolvedMsg.text !== 'string') return;
      setMessages((prev) => [...prev.slice(-150), resolvedMsg]);
      if (!msg.encryptedChatEnvelope || !resolvedMsg.text.startsWith('🔒 [')) {
        setLatestMessage(resolvedMsg);
      }
    });

    sock.on('sound:catalog_updated', (d: { sounds: SoundItem[] }) => {
      if (Array.isArray(d?.sounds)) void catalog(d.sounds);
    });

    sock.on('player:force_live_edge', (d: { triggeredBy?: string }) => {
      syncPlayerRef.current.jumpToLiveEdge(true);
      showToast(`🔄 ${d?.triggeredBy || '成员'} 已刷新全员画面至最新实时进度`);
    });

    sock.on('sound:play',(ev:SoundPlayEvent)=>player.effect(ev));

    sock.on('theater:reaction', (ev: TheaterReactionEvent) => {
      setLatestReaction(ev);
      // 快捷键和投掷道具使用简短音效。
      const sfxMap: Record<TheaterReactionType, { file: string; label: string }> = {
        cheer: { file: '/uploads/sounds/sfx_key_cheer.mp3', label: '🎉 欢呼!' },
        oooh: { file: '/uploads/sounds/sfx_key_oooh.mp3', label: '😱 卧槽?!' },
        clap: { file: '/uploads/sounds/sfx_key_clap.mp3', label: '👏 666 鼓掌!' },
        nooo: { file: '/uploads/sounds/sfx_key_tomato.mp3', label: '🍅 飞番茄啪啪!' },
        fireworks: { file: '/uploads/sounds/sfx_key_fireworks.mp3', label: '🎆 绝杀烟花!' },
        throw_tomato: { file: '/uploads/sounds/sfx_key_tomato.mp3', label: '🍅 砸出了番茄' },
        throw_egg: { file: '/uploads/sounds/sfx_throw_egg.mp3', label: '🥚 扔出了臭鸡蛋' },
        throw_rose: { file: '/uploads/sounds/sfx_throw_rose.mp3', label: '🌹 抛出了玫瑰花' },
        throw_popcorn: { file: '/uploads/sounds/sfx_throw_popcorn.mp3', label: '🍿 撒出了爆米花' },
        throw_slipper: { file: '/uploads/sounds/sfx_throw_slipper.mp3', label: '🩴 甩出了拖鞋' },
        throw_confetti: { file: '/uploads/sounds/sfx_throw_confetti.mp3', label: '🎊 喷出了彩纸礼花' },
        throw_house: { file: new URL('./assets/throw-house.mp3',import.meta.url).href, label: '🏠 发送了小房子' },
      };
      const meta = sfxMap[ev.type];
      if (meta && sfxVolRef.current > 0) {
        const prevAudio = reactionAudioPoolRef.current.get(ev.type);
        if (prevAudio) {
          prevAudio.pause();
          prevAudio.currentTime = 0;
        }
        const audio = prevAudio || new Audio(ev.type==='throw_house'?meta.file:auth.serverUrl+meta.file);
        if (!prevAudio) {
          reactionAudioPoolRef.current.set(ev.type, audio);
        }
        audio.volume = Math.min(1, sfxVolRef.current);
        audio.play().catch(() => {});
      }
      if (meta) {
        const seatStr = ev.seatId ? `${ev.seatId}号座 ` : '';
        showToast(`[${seatStr}${ev.nickname}] ${meta.label}`);
      }
    });

    // 播放零落盘 5 秒座位语音喊话（内存中解密即播、播完即焚）
    const clips = new Set<() => void>();
    sock.on('theater:voice_clip', async (ev: VoiceClipEvent) => {
      try {
        let plainBuf: ArrayBuffer | null = null;
        if (ev.encryptedAudioB64 && roomKey) {
          const cipherBuf = base64ToArrayBuffer(ev.encryptedAudioB64);
          plainBuf = await decryptBinaryBuffer(roomKey, cipherBuf);
        } else if (!roomKey && ev.plainAudioB64) {
          plainBuf = base64ToArrayBuffer(ev.plainAudioB64);
        }
        if (!active || !sock.connected || !plainBuf) return;
        if (sfxVolRef.current > 0) {
          const audio = new Audio();
          const blobUrl = URL.createObjectURL(new Blob([plainBuf], { type: ev.mimeType || 'audio/webm' }));
          const dispose = () => {
            if (!clips.delete(dispose)) return;
            audio.onended = audio.onerror = null;
            audio.pause();
            audio.removeAttribute('src');
            URL.revokeObjectURL(blobUrl);
          };
          clips.add(dispose);
          audio.onended = audio.onerror = dispose;
          audio.volume = Math.min(1, sfxVolRef.current);
          audio.src = blobUrl;
          audio.play().catch(dispose);
        }
        showToast(`🎙️ [${ev.seatId ? `${ev.seatId}号座 ` : ''}${ev.badgeText}] 座位语音喊话`);
      } catch {}
    });

    const stopObserving = observeRoomExit(sock, auth.user.role !== 'host', returnToLobby);
    const removeClosing = window.syncstageDesktop?.onWindowClosing?.(() => {
      if (sock.connected) sock.emit('room:leave_explicit');
    });

    return () => {
      sock.off('disconnect',disconnected);
      disconnected();
      stopObserving();
      removeClosing?.();
      active = false;
      unbindKeys?.();
      setKeyStatus('legacy');
      for (const a of reactionAudioPoolRef.current.values()) {
        a.pause();
      }
      reactionAudioPoolRef.current.clear();
      for (const dispose of clips) dispose();
      player.close();soundPlayer.current=null;
      sock.disconnect();
      setSocket(null);
    };
  }, [auth?.serverUrl, auth?.token, auth?.roomCode, showToast, returnToLobby, notices]);

  useEffect(() => {
    soundPlayer.current?.volume(sfxVolume);
    for(const audio of reactionAudioPoolRef.current.values())audio.volume=sfxVolume;
  },[sfxVolume]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (stageMainRef.current) {
        await document.documentElement.requestFullscreen();
      }
    } catch {}
  }, []);

  const voiceRef = useRef(voice);
  voiceRef.current = voice;

  useEffect(() => {
    const mode = voice.settings.mode;
    if (!auth?.token || !voice.connected || voice.deafened || showVoiceSettings || mode === 'activity') return;
    const desktop = window.syncstageDesktop;
    const key = voice.settings.key;
    const canSpeak = () => !document.querySelector('dialog[open]') &&
      !document.activeElement?.closest('input, textarea, select, [contenteditable=true]');
    const change = (down: boolean) => {
      if (!down || (!voiceRef.current.manual && (!document.hasFocus() || canSpeak()))) {
        voiceRef.current.setPtt(down);
      }
    };
    if (mode === 'ptt' && desktop?.configureVoiceKey && desktop.onVoiceKey) {
      const code = virtualKey(key);
      let active = true;
      const unsubscribe = desktop.onVoiceKey((received, down) => {
        if (active && received === code) change(down);
      });
      void desktop.configureVoiceKey(code).catch(() => {
        if (active) showToast('无法启用游戏内按键说话，请重新选择快捷键');
      });
      return () => {
        active = false;
        unsubscribe();
        change(false);
        void desktop.configureVoiceKey?.(null).catch(() => {});
      };
    }
    const keydown = (event: KeyboardEvent) => {
      if (!event.repeat && event.code === key && canSpeak()) change(true);
    };
    const keyup = (event: KeyboardEvent) => { if (event.code === key) change(false); };
    const blur = () => change(false);
    window.addEventListener('keydown', keydown);
    window.addEventListener('keyup', keyup);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', keydown);
      window.removeEventListener('keyup', keyup);
      window.removeEventListener('blur', blur);
      blur();
    };
  }, [auth?.token, showToast, showVoiceSettings, voice.connected, voice.deafened, voice.settings.key, voice.settings.mode]);

  useEffect(() => {
    if (!auth?.token || !socket) return;

    const isInputFocused = () => {
      const tag = document.activeElement?.tagName.toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select';
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isInputFocused() || e.repeat || document.querySelector('dialog[open]')) return;
      const shortcut = THEATER_REACTION_SHORTCUTS.find(({ key }) => key === e.key);
      if (shortcut) {
        if (roomState?.propsMuted && auth?.user.role !== 'host') {
          showToast('房主已暂停来宾使用道具与动作');
          return;
        }
        socket.emit('theater:react', { type: shortcut.type });
      } else if (e.key.toLowerCase() === 'f' && e.shiftKey) {
        toggleFullscreen();
      } else if (e.key.toLowerCase() === 'f') {
        setCameraMode((prev) => (prev === 'focus' ? 'seat' : 'focus'));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [auth?.token, auth?.user.role, roomState?.propsMuted, showToast, socket, toggleFullscreen]);

  const nextInvite=useRef<import('./hooks/useCinemaFriends').InvitationIntent>();
  const handleLeaveRoom = () => {
    socket?.emit('room:leave_explicit');
    returnToLobby();
  };

  const handlePickSeat = useCallback(
    (seatId: number) => {
      socket?.emit('theater:pick_seat', { seatId });
    },
    [socket]
  );

  const handleUpdateScreenTransform = useCallback(
    (next: ScreenTransformConfig) => {
      socket?.emit('room:set_screen_transform', next);
    },
    [socket]
  );

  const handleAdjustSecondaryOffset = useCallback(async (nextOffset: number) => {
    if (!socket || !roomState?.secondaryStream) return;
    const offsetSec = Math.max(-90, Math.min(90, Number(nextOffset.toFixed(2))));
    if (!e2eePassphrase && !roomState.encryptedMediaEnvelope) {
      socket.emit('sync:set_secondary_offset', { offsetSec });
    } else {
      await roomStreams.patch((clear) => clear.secondaryStream && {
        ...clear, secondaryStream: { ...clear.secondaryStream, offsetSec },
      }, true);
    }
  }, [socket, roomState?.secondaryStream, roomState?.encryptedMediaEnvelope, e2eePassphrase, roomStreams.patch]);

  const handleApplyCrop = async (pip: SecondaryPipConfig) => {
    if (!secondary) return;
    if (auth?.user.role === 'host') {
      const updated = await roomStreams.patch((clear) => clear.secondaryStream && {
        ...clear, secondaryStream: { ...clear.secondaryStream, pip },
      }, true);
      if (!updated) return;
    } else {
      setViewerCrop({ source: secondaryKey, pip });
    }
    setShowCrop(false);
  };

  const handleAutoAlign = useCallback(async () => {
    if (!socket || !roomState?.secondaryStream) return;
    if (autoAlignAbortRef.current) {
      autoAlignAbortRef.current.abort();
      return;
    }
    const ctrl = new AbortController();
    autoAlignAbortRef.current = ctrl;
    setAutoAlignProgress(0);
    showToast('🎯 阶段 1/2：正在识别计时或比对历史画面指纹（支持 ±75 秒，再点可取消）…');
    try {
      const result = await runVisualAutoAlign(
        directVideoRef.current,
        secondaryAudioRef.current,
        alignHistory,
        (pct) => setAutoAlignProgress(Math.min(75, Math.round(pct * 0.75))),
        ctrl.signal
      );
      if (!result.ok || ctrl.signal.aborted) {
        showToast(result.message);
        return;
      }

      const didCoarseSeek = Math.abs(result.deltaSec) >= 2.0;
      if (didCoarseSeek) {
        await handleAdjustSecondaryOffset(alignmentOffset + result.deltaSec);
        showToast(`${result.message}，正在等待画面落地并启动 15 FPS 毫秒精修…`);
      } else if (Math.abs(result.deltaSec) >= 0.08) {
        showToast(`${result.message}，正在进行 15 FPS 毫秒精修…`);
      }

      // Stage 2: wait for coarse seek / DVR hold to settle, then run 15 FPS sub-100ms fine verification.
      setAutoAlignProgress(80);
      const settleDeadline = performance.now() + (didCoarseSeek ? Math.max(20_000, Math.abs(result.deltaSec) * 1000 + 12_000) : 18_000);
      const minSettleMs = didCoarseSeek ? 1800 : 300;
      const stage2Start = performance.now();
      let settled = false;
      while (!ctrl.signal.aborted && performance.now() < settleDeadline) {
        if (
          performance.now() - stage2Start >= minSettleMs &&
          syncPlayerRef.current.isPrimarySettled() &&
          secondaryAudioRef.current &&
          !secondaryAudioRef.current.paused &&
          !secondaryAudioRef.current.seeking && secondaryAudioRef.current.readyState >= 2
        ) {
          settled = true;
          break;
        }
        await new Promise((r) => window.setTimeout(r, 250));
      }
      if (ctrl.signal.aborted) return;

      if (!settled) {
        showToast('等待双路恢复播放超时，已退出精修，请在两路出图后重试');
        return;
      }
      setAutoAlignProgress(90);
      const fine = await measureFineVisualResidual(
        directVideoRef.current,
        secondaryAudioRef.current,
        { durationMs: 3200, maxLagSec: 2.6, signal: ctrl.signal }
      );
      if (ctrl.signal.aborted) return;

      autoAlignedActiveRef.current = true;
      setAutoAlignProgress(100);
      if (fine.ok) {
        const signedRes = `${fine.residualSec >= 0 ? '+' : ''}${fine.residualSec.toFixed(2)}s`;
        if (Math.abs(fine.residualSec) < 0.07) {
          showToast('🎯 毫秒级精修完成：主副画面已精准锁死（误差 < 70ms）');
        } else if (Math.abs(fine.residualSec) <= 2.4) {
          syncPlayerRef.current.applyFineNudge(fine.residualSec);
          showToast(`🎯 精修测得残差 ${signedRes}，正在无感变速收口至 ±50ms…`);
        } else {
          await handleAdjustSecondaryOffset(alignmentOffset + (didCoarseSeek ? result.deltaSec : 0) + fine.residualSec);
          showToast(`🎯 精修二次修正 ${signedRes}`);
        }
      } else if (!didCoarseSeek && Math.abs(result.deltaSec) >= 0.08) {
        syncPlayerRef.current.applyFineNudge(result.deltaSec);
        showToast(result.message);
      } else {
        showToast(`${result.message}（已完成粗对齐，后续将后台自动防漂移）`);
      }
    } catch {
      if (!ctrl.signal.aborted) showToast('自动对齐未完成，请检查两路播放后重试');
    } finally {
      if (autoAlignAbortRef.current === ctrl) {
        autoAlignAbortRef.current = null;
        setAutoAlignProgress(null);
      }
    }
  }, [socket, roomState?.secondaryStream, alignHistory, alignmentOffset, handleAdjustSecondaryOffset, showToast]);

  useEffect(() => {
    if (auth?.user.role !== 'host' || !alignmentPrimaryUrl || !alignmentSecondaryUrl) return;
    const align = (event: KeyboardEvent) => {
      if (event.code !== 'KeyA' || event.repeat || event.isComposing || event.defaultPrevented ||
          event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
          document.querySelector('dialog[open]') ||
          document.activeElement?.closest('input, textarea, select, [contenteditable=true]')) return;
      const { mode, key } = voiceRef.current.settings;
      if (mode !== 'activity' && key === event.code) return;
      void handleAutoAlign();
    };
    window.addEventListener('keydown', align);
    return () => window.removeEventListener('keydown', align);
  }, [auth?.user.role, alignmentPrimaryUrl, alignmentSecondaryUrl, handleAutoAlign]);

  const updateDialog = showUpdate && update && (
    <UpdateModal update={update} transfer={transfer} onClose={transfer.later} />
  );
  const myRoomAvatar = meInRoom?.avatar ?? auth?.user.avatar;
  const currentTeam = auth ? findFavoriteTeam(myRoomAvatar?.teamId) : favoriteTeam;
  const favoriteTeamDialog = showFavoriteTeam && (
    <FavoriteTeamDialog selected={currentTeam} avatar={auth?.casualAvatar??casualAvatar}
      identity={auth?.user.nickname??cinemaAccount.user?.profile.nickname??'SyncStage'}
      seat={meInRoom?.seatId??undefined} printName={showAvatarNames?auth?.user.nickname:undefined}
      motion={roomEntryAnimation} fromLobby={!auth} onClose={() => setShowFavoriteTeam(false)} onSelect={(team) => {
      setShowFavoriteTeam(false);
      if (auth) {
        if (!socket?.connected) {
          showToast('房间连接已断开，请重连后更换主队');
          return;
        }
        socket.emit('theater:update_avatar',roomAppearance(auth.casualAvatar,team));
      }
      setFavoriteTeam(team);
      if(!cinemaAccount.user&&!cinemaAccount.cached)rememberFavoriteTeam(team);
    }} />
  );

  const sharingScreen = roomState?.sourceMode === 'webrtc_screenshare';
  const captureKey = !auth ? undefined : sharingScreen ? roomState?.screenSharerIdentity || undefined
    : roomState?.sourceMode === 'nas_movie' ? roomState.nasMovie?.ticket : roomState?.streamUrl;
  const screenIdle = sharingScreen && (voice.watching.mode !== 'video' || voice.audience.standby);
  const {capturing,controls:captureTools} = useFrameCapture(screenIdle ? undefined : captureKey, () => sharingScreen
    ? voice.localPreviewSuspended || screenIdle ? null : voice.decodedScreenRef.current?.canvas ?? screenShareVideoRef.current
    : directVideoRef.current, showToast);
  const hideSocial=preferences.privateMode||shareOpen||voice.isScreenSharing||voice.preparingShare||capturing;
  const personalSettings = settingsPage && (
    <PersonalSettings page={settingsPage} onPage={openSettings} close={()=>setSettingsPage(undefined)}
      inRoom={!!auth} message={toastBanner} voice={voice} sharing={voice.isScreenSharing}
      update={updateButton} live={liveDanmaku}
      knocks={!hideSocial&&auth?.user.role==='host'?knocks.length:0}
      onReview={()=>{setSettingsPage(undefined);panels.close();panels.push('knocks')}}
      onDiagnostics={auth?()=>{setSettingsPage(undefined);panels.close();panels.push('advanced')}:undefined}
      animation={{value:roomEntryAnimation,change:handleRoomEntryAnimationChange}}
      names={{value:showAvatarNames,change:toggleAvatarNames}}
      comments={{value:danmakuEnabled,change:setDanmakuEnabled}}
      avatar={{session:{origin:cinemaAccount.origin,viewer:cinemaAccount.user?.id,cached:!!cinemaAccount.cached,
          sessionId:cinemaAccount.user?.current,epoch:cinemaAccount.user?.appearanceEpoch,
          available:cinemaAccount.user?.wardrobeVersion===1,revision:cinemaAccount.user?.revision,inRoom:!!auth,
          dirty:cinemaAccount.dirty,busy:cinemaAccount.busy,blocked:cinemaAccount.blocked,reload:()=>cinemaAccount.run('me')},
        team:currentTeam,avatar:auth?.casualAvatar??casualAvatar,onSelectTeam:()=>setShowFavoriteTeam(true),
        identity:auth?.user.nickname??cinemaAccount.user?.profile.nickname,seat:meInRoom?.seatId??undefined,printName:showAvatarNames?auth?.user.nickname:undefined,
        onAvatar:patch=>{
          if(!cinemaAccount.user&&!cinemaAccount.cached)saveAvatarPatch(patch);
          setCasualAvatar(previous=>({...previous,...patch}));
          if(auth){
            const next={...auth.casualAvatar,...patch};
            setAuth(previous=>previous?{...previous,casualAvatar:{...previous.casualAvatar,...patch}}:previous);
            if(socket?.connected)socket.emit('theater:update_avatar',roomAppearance(next,currentTeam));
          }
        }}}
      sound={{
        movie:{value:primaryVolume,change:handleChangePrimaryVolume},
        second:roomState?.secondaryStream?{value:secondaryVolume,change:setSecondaryVolume}:undefined,
        friends:{value:masterVoiceVolume,change:setMasterVoiceVolume},
        sfx:{value:sfxVolume,change:handleChangeSfxVolume},
        spatial:{value:spatialAudioEnabled,change:handleToggleSpatialAudio},
        surround:{value:cinemaAudioEnabled,change:handleToggleCinemaAudio},
        duck:{value:autoDucking,change:setAutoDucking}
      }}/>
  );

  // Keep the transition mounted when authentication swaps the lobby for the
  // theater. A lobby-only sibling used to shift its slot and restart the dive.
  const renderStage = (stage: React.ReactNode) => (
    <>
      {updateDialog}
      {!auth && transfer.seconds !== null && <UpdateCountdown seconds={transfer.seconds} later={transfer.later} />}
      {personalSettings}
      {favoriteTeamDialog}
      {stage}
      <RoomEntryTransition
        phase={entryPhase}
        animationEnabled={roomEntryAnimation}
        wordmarkRect={entryWordmarkRect}
        wakeProgressRef={entryWakeRef}
        onPhaseChange={setEntryPhase}
        onMountTheater={handleMountTheater}
        onAudioGain={setEntryAudioGain}
        onComplete={handleEntryComplete}
      />
    </>
  );

  useEffect(()=>{
    if(auth||!window.syncstageDesktop?.videoIdle)return;
    const timer=window.setTimeout(()=>void import('./utils/hdrCapabilities').then(m=>m.checkEquipment()),2600);
    return ()=>clearTimeout(timer);
  },[auth]);
  if (!auth) {
    const appVersion = window.syncstageDesktop?.appVersion;
    return renderStage(
      <div key="lobby">
        {entryPhase==='idle'&&<PanelMaterials/>}
        <JoinLobbyModal account={cinemaAccount} onAuthenticated={handleStartRoomEntry} favoriteTeam={favoriteTeam} appVersion={appVersion} update={updateButton}
          initialInvite={nextInvite.current} clearInvite={()=>{nextInvite.current=undefined}}
          entryPhase={entryPhase} avatar={casualAvatar} onOpenSettings={()=>openSettings()}
          onOpenTeam={() => setShowFavoriteTeam(true)} />
        {exitNotice && (
          <div role="alert" data-room-exit className="fixed top-5 left-1/2 z-[100] flex max-w-[92vw] -translate-x-1/2 items-center gap-4 rounded-xl border border-white/20 bg-zinc-900/95 px-4 py-3 text-sm text-white shadow-xl">
            <span>{exitNotice}</span>
            <button type="button" className="shrink-0 text-amber-200" onClick={() => setExitNotice('')}>知道了</button>
          </div>
        )}
        {toastBanner && (
          <p role="status" className="fixed bottom-4 left-1/2 z-[51] max-w-[90vw] -translate-x-1/2 break-words rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-200">
            {toastBanner}
          </p>
        )}
      </div>
    );
  }

  const activeVideoRef =
    roomState?.sourceMode === 'webrtc_screenshare' ? screenShareVideoRef : directVideoRef;

  const split = secondary && layoutMode !== 'theater_pip';
  const splitHorizontal = layoutMode === 'split_tb';
  const tracks = splitRatio + '% minmax(0, 1fr)';

  const entryUiState =
    entryPhase === 'blackout' || entryPhase === 'waking'
      ? 'hidden'
      : entryPhase === 'ui_reveal'
        ? 'revealing'
        : 'visible';

  const room = (
    <div
      ref={roomShell}
      onContextMenu={event=>{
        // Suppress WebView navigation on the stage. Preserve text editing
        // and copying a selection in chat, diagnostics and forms.
        const target=event.target;
        if(target instanceof Element&&target.closest('input,textarea,select,[contenteditable=true]'))return;
        const selection=window.getSelection();
        if(!event.currentTarget.dataset.freeLook&&selection&&!selection.isCollapsed&&
          target instanceof Node&&selection.containsNode(target,true))return;
        event.preventDefault();
      }}
      data-panel={panels.page}
      data-lamps={houseLightsOn}
      data-pending={!hideSocial&&knocks.length||undefined}
      onClick={() => voice.unlockAudio()}
      data-entry-ui={entryUiState}
      data-entry-stage={entryPhase}
      className="room-shell flex flex-col h-screen w-screen bg-zinc-950 text-zinc-100 overflow-hidden"
    >

      <CinemaNotice notices={notices} sound={preferences.bell} blocked={!!(hideSocial||!roomOnline||
        entryPhase!=='idle'||panels.page||settingsPage||showFavoriteTeam||showUpdate||showCrop||voice.watching.background||
        syncPlayer.streamError||voice.e2eeError||voice.screenNotice||toastBanner)}/>
      <div className="room-ui-top">
      <HostApprovalBar
        screenControls={screenControls}
        account={cinemaAccount} inviteStage={auth.inviteStage}
        onSwitch={intent=>{nextInvite.current=intent;handleLeaveRoom()}}
        captureTools={screenIdle ? null : captureTools}
        watch={voice.watching}
        receiverVideo={screenShareVideoRef} receiverSurface={voice.decodedScreenRef}
        viewers={voice.audience}
        relayStatus={voice.treeStatus}
        memberPaths={voice.memberPaths}
        preferDirect={auth.preferDirect}
        sampleNetwork={voice.sampleNetwork}
        mediaPath={voice.mediaPath}
        roomCode={auth.roomCode}
        noMedia={!!auth.roomCode && !auth.livekitUrl}
        serverUrl={auth.serverUrl}
        token={auth.token}
        e2eePassphrase={e2eePassphrase}
        e2eeMediaActive={voice.e2eeMediaActive}
        mediaBlocked={!!voice.e2eeError}
        globalStop={voice.globalStop}
        user={auth.user}
        socket={socket}
        roomState={roomState}
        playbackRoom={roomStreams.playbackRoom}
        knocks={knocks}
        noticeOptions={{preferences,hideSocial,notices,change:next=>{
          changePreferences(next);
          saveNoticePreferences(next);
        }}}
        driftMs={syncPlayer.driftMs}
        currentMediaTime={syncPlayer.currentMediaTime}
        mediaDuration={syncPlayer.mediaDuration}
        liveTimeshift={syncPlayer.liveTimeshift}
        wanEgressMbps={wanEgressMbps}
        onSyncNow={() => syncPlayer.syncNow(true)}
        resolvedStreams={roomStreams.resolved}
        onApplyMedia={roomStreams.apply}
        onStopPlayback={roomStreams.stop}
        onSwitchQuality={(slot, id) => { void roomStreams.select(slot, id); }}
        onRecoverStream={() => { roomStreams.resetFallback(); syncPlayer.recoverStream(); }}
        layoutMode={layoutMode}
        onChangeLayout={setLayoutMode}
        onOpenCameraCrop={() => setShowCrop(true)}
        onSyncAllLatest={() => socket?.emit('player:sync_all_live')}
        onSeekLiveLocal={syncPlayer.seekLiveLocal}
        onToggleLocalLivePause={syncPlayer.toggleLocalLivePause}
        onJumpLiveSelf={() => syncPlayer.jumpToLiveEdge(true)}
        cameraMode={cameraMode}
        onChangeCameraMode={setCameraMode}
        houseLightsOn={houseLightsOn}
        onToggleHouseLights={toggleHouseLights}
        isFullscreen={isFullscreen}
        onToggleFullscreen={toggleFullscreen}
        isScreenSharing={voice.isScreenSharing}
        screenCaptureInfo={voice.screenCaptureInfo}
        nav={panels}
        actions={{
          seat:{
            number:meInRoom?.seatId??0,height:seatHeight,closeUp,setCloseUp,armControls,
            adjust:value=>{
              setSeatHeight(value);
              try{localStorage.setItem('syncstage_seat_height',String(value))}catch{}
            },
            inspect:target=>{panels.close();setCameraMode('seat');setSeatCue({target})}
          },
          mouseLook:{value:mouseLook,response:lookResponse,sensitivity:lookSensitivity,inertia:lookInertia,
            setInertia:value=>{setLookInertia(value);saveInertia(value)},
            setSensitivity:value=>{setLookSensitivity(value);saveSensitivity(value)},setResponse:mode=>{
            setLookResponse(mode);
            saveLookResponse(mode);
          },change:enabled=>{
            setMouseLook(enabled);
            try{localStorage.setItem('syncstage_mouse_look',String(enabled))}catch{}
          },useG:voice.settings.mode==='activity'||voice.settings.key!=='KeyG'},
          spatial:{value:spatialAudioEnabled,change:handleToggleSpatialAudio},
          secondary:roomState?.secondaryStream?{value:secondaryVolume,change:setSecondaryVolume}:undefined,
          volume: { value: primaryVolume, change: handleChangePrimaryVolume },
          friends: { value: masterVoiceVolume, change: setMasterVoiceVolume },
          mic: { active: voice.micEnabled, armed: voice.manual, muted:voice.settings.gain===0, deafened: voice.deafened,
            ptt: voice.settings.mode === 'ptt', key: voice.settings.key.replace(/^(Key|Digit)/, ''), toggle: voice.toggleMic, resume: voice.toggleDeafen },
          comments: danmakuEnabled, onComments: setDanmakuEnabled,
          view, onView: next => { setView(next); saveCinemaView(next); },
        }}
        onAdjustSecondaryOffset={handleAdjustSecondaryOffset}
        onFineNudge={(deltaSec) => {
          syncPlayer.applyFineNudge(deltaSec);
          showToast(`微调 ${deltaSec >= 0 ? '+' : ''}${deltaSec.toFixed(1)}s（无感变速收口）`);
        }}
        onAutoAlign={handleAutoAlign}
        autoAlignProgress={autoAlignProgress}
        primaryMuted={primaryVolume <= 0.001}
        onTogglePrimaryMute={handleTogglePrimaryMute}
        onLeaveRoom={handleLeaveRoom}
        onNotify={showToast}
        voiceConnected={voice.connected}
        playbackIssue={syncPlayer.streamError || voice.e2eeError}
      >
              <ScreenSharePanel
                allowLowUplink={!!auth?.adaptiveRate && !!auth.syncPlayout && !!auth.preferDirect && !!auth.treeRole && auth.treeRole!=='off'}
                allowAvcRelay={!!auth?.preferDirect && !!auth.treeRole && auth.treeRole!=='off'}
                open={shareOpen}
                onClose={panels.close}
                isScreenSharing={voice.isScreenSharing}
                preparingShare={voice.preparingShare}
                livekitConnected={voice.connected}
                securityError={changingKeys?'密钥更新期间已暂停投屏':voice.e2eeError}
                e2eeActive={voice.e2eeMediaActive}
                currentTransform={roomState?.screenTransform || DEFAULT_SCREEN_TRANSFORM}
                onUpdateTransform={handleUpdateScreenTransform}
                onStartShare={voice.startScreenShare}
                onStopShare={voice.stopScreenShare}
                onNotify={showToast}
                screenAudioGain={voice.screenAudioGain}
                onChangeScreenAudioGain={voice.setScreenAudioGain}
                screenAudioMuted={voice.screenAudioMuted}
                onChangeScreenAudioMuted={voice.setScreenAudioMuted}
                screenAudioLevel={voice.screenAudioLevel}
                screenCaptureInfo={voice.screenCaptureInfo}
              />
        <SideInteractionDock
          lab={Boolean(auth.roomCode)}
          noMedia={!!auth.roomCode && !auth.livekitUrl}
          nav={panels}
          showAvatarNames={showAvatarNames}
          onToggleAvatarNames={toggleAvatarNames}
          serverUrl={auth.serverUrl}
          token={auth.token}
          e2eePassphrase={e2eePassphrase}
          user={auth.user}
          socket={socket}
          roomState={roomState}
          messages={messages}
          sounds={sounds}
          danmakuEnabled={danmakuEnabled}
          onToggleDanmaku={setDanmakuEnabled}
          voiceConnected={voice.connected}
          mediaEncrypted={voice.e2eeMediaActive}
          keyStatus={keyStatus}
          mediaBlocked={changingKeys || !!voice.e2eeError || !rawRoomState || (!!auth.roomCode || rawRoomState.e2eeRequired) && !e2eePassphrase}
          voiceConnectionError={voice.connectionError}
          onRetryVoiceConnection={voice.retryConnection}
          micEnabled={voice.micEnabled}
          onToggleMic={voice.toggleMic}
          micArmed={voice.settings.mode === 'ptt' || voice.manual}
          pttMode={voice.settings.mode === 'ptt'}
          pttKey={voice.settings.key.replace(/^(Key|Digit)/, '')}
          deafened={voice.deafened}
          onToggleDeafen={voice.toggleDeafen}
          onVoiceSettings={() => openSettings('microphone')}
          mix={{voice,friends:{value:masterVoiceVolume,change:setMasterVoiceVolume},
            spatial:{value:spatialAudioEnabled,change:handleToggleSpatialAudio},
            duck:{value:autoDucking,change:setAutoDucking}}}
          denoiseStatus={voice.denoiseStatus}
          activeSpeakers={voice.activeSpeakers}
          mediaParticipants={voice.mediaParticipants}
          mediaPath={auth.roomCode ? voice.mediaPath : undefined}
          memberPaths={voice.memberPaths}
          routeLabels={voice.routeLabels}
          treeStatus={voice.treeStatus}
          memberVolumes={voice.memberVolumes}
          onChangeMemberVolume={voice.setIndividualVolume}
          sfxVolume={sfxVolume}
          onChangeSfxVolume={handleChangeSfxVolume}
        />
      </HostApprovalBar>
      </div>

      <div className="relative flex flex-1 min-h-0 overflow-hidden">
        <main ref={stageMainRef} className="room-stage-main relative flex-1 h-full bg-black overflow-hidden">
          {/* 严禁使用 display:none 或极小 2x2 尺寸，保持 64x36 避免 Chromium 对 WebRTC 远端解码降帧；screenShareVideoRef 必须 muted+autoPlay */}
          <video
            ref={directVideoRef}
            playsInline
            aria-hidden="true"
            className="fixed left-0 top-0 w-16 h-9 opacity-[0.002] pointer-events-none z-0"
          />
          <audio ref={primaryAudioRef} playsInline autoPlay aria-hidden="true" className="hidden" />
          <video
            ref={screenShareVideoRef}
            playsInline
            autoPlay
            muted
            aria-hidden="true"
            className="fixed left-0 top-0 w-16 h-9 opacity-[0.002] pointer-events-none z-0"
          />
          <video
            ref={secondaryAudioRef}
            playsInline
            aria-hidden="true"
            className="fixed left-0 top-0 w-16 h-9 opacity-[0.002] pointer-events-none z-0"
          />
          <div className="grid h-full min-h-0 min-w-0"
            style={split ? (splitHorizontal ? { gridTemplateRows: tracks } : { gridTemplateColumns: tracks }) : undefined}>
            <Theater3DStage
              screenControls={screenControls}
              seatControls={{
                cue:seatCue,offset:seatHeight,closeUp,armControls,closePanel:panels.close,
                inspectArm:()=>setSeatCue({target:'arm'}),
                toggleControls:()=>panels.page?panels.close():panels.toggle('quick'),
                leave:()=>panels.toggle('leave')
              }}
              seatLook={{
                response:lookResponse,sensitivity:lookSensitivity,inertia:lookInertia,
                enabled:mouseLook&&cameraMode==='seat',ready:entryPhase==='idle',
                blocked:!!(settingsPage||(panels.page&&!aimPage(panels.page))||showUpdate||showFavoriteTeam||showCrop),
                voiceKey:voice.settings.mode==='activity'?undefined:voice.settings.key,
              }}
              audienceActions={{
                media:!auth.roomCode||!!auth.livekitUrl,host:auth.user.role==='host',
                volumes:voice.memberVolumes,adjust:voice.setIndividualVolume,
                members:()=>panels.toggle('members'),
                share:person=>{
                  if(auth.user.role==='host'&&socket?.connected&&person.userId!==auth.user.userId)
                    socket.emit('host:set_screenshare_perm',{userId:person.userId,canScreenShare:!person.canScreenShare});
                }
              }}
              publishingScreen={voice.isScreenSharing}
              view={view}
              renderPaused={voice.localPreviewSuspended || (sharingScreen && voice.watching.background)}
              screenIdle={screenIdle}
              receiverIdle={sharingScreen && voice.watching.active && voice.watching.mode!=='video' ? voice.watching.mode : undefined}
              decodedScreenRef={activeVideoRef === screenShareVideoRef ? voice.decodedScreenRef : undefined}
              activeVideoRef={activeVideoRef}
              roomState={roomState}
              members={roomState?.members || []}
              myUserId={auth.user.userId}
              socket={socket}
              activeSpeakers={voice.activeSpeakers}
              cameraMode={cameraMode}
              houseLightsOn={houseLightsOn}
              animateLights={roomEntryAnimation}
              showAvatarNames={showAvatarNames}
              latestReaction={latestReaction}
              latestMessage={latestMessage}
              nativeDanmaku={liveDanmaku.released}
              danmakuEnabled={danmakuEnabled}
              onPickSeat={handlePickSeat}
              entryWakeRef={entryWakeRef}
            />
            {split && (
              <div className="min-h-0 min-w-0 overflow-hidden bg-black">
                <SecondaryVideoCanvas videoRef={secondaryAudioRef} pip={effectivePip}
                  className="block h-full w-full object-contain" />
              </div>
            )}
          </div>
          {split && <StageSplitDivider horizontal={splitHorizontal} ratio={splitRatio}
            onRatio={setSplitRatio} stageRef={stageMainRef} />}
          {!split && secondary && effectivePip?.enabled && (
            <SecondaryPipOverlay secondaryStream={{ ...secondary, pip: effectivePip }}
              secondaryVideoRef={secondaryAudioRef} stageRef={stageMainRef}
              placement={pipPlacement} onPlacement={setPipPlacement} onCrop={() => setShowCrop(true)} />
          )}
          {showCrop && secondary && (
            <CameraCropModal key={secondaryKey} videoRef={secondaryAudioRef} pip={effectivePip}
              onApply={(pip) => void handleApplyCrop(pip)} onClose={() => setShowCrop(false)} />
          )}
          {(toastBanner || syncPlayer.streamError || voice.e2eeError || voice.screenNotice) && (
            <div className="sc-status-stack">
              {voice.screenNotice && <div role="status" className="sc-glass">{voice.screenNotice}</div>}
              {toastBanner && <div role="status" className="sc-glass">{toastBanner}</div>}
              {(syncPlayer.streamError || voice.e2eeError) && (
                <div role="alert" className="sc-glass">{voice.e2eeError || syncPlayer.streamError}</div>
              )}
            </div>
          )}
        </main>

      </div>
    </div>
  );
  return renderStage(room);
}
