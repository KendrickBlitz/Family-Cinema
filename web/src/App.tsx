import { observeRoomExit } from './utils/roomExit';
import { useRoomPanels } from './components/RoomPanels';
import { readCinemaView, saveCinemaView } from './utils/cinemaView';
import React, { useEffect, useRef, useState, useCallback } from 'react';
import { io, type Socket } from 'socket.io-client';
import { JoinLobbyModal } from './components/JoinLobbyModal';
import { RoomEntryTransition, type EmblemSnapshot, type RoomEntryPhase, type WordmarkRect } from './components/RoomEntryTransition';
import { FavoriteTeamDialog } from './components/FavoriteTeamDialog';
import { HostApprovalBar } from './components/HostApprovalBar';
import { useFrameCapture } from './hooks/useFrameCapture';
import { UpdateModal, useUpdateTransfer } from './components/UpdateModal';
import { Theater3DStage } from './components/Theater3DStage';
import { useCinemaControls } from './hooks/useCinemaControls';
import './components/CinemaView.css';
import { recordEvent } from './utils/playbackReport';
import { SideInteractionDock } from './components/SideInteractionDock';
import { VoiceSettingsDialog } from './components/VoiceSettingsDialog';
import { virtualKey } from './utils/voiceInput';
import { ObsScreenShareModal } from './components/ObsScreenShareModal';
import { SecondaryPipOverlay, SecondaryVideoCanvas, type PipPlacement } from './components/SecondaryPipOverlay';
import { CameraCropModal } from './components/CameraCropModal';
import { StageSplitDivider } from './components/StageSplitDivider';
import { useAutoAlignBuffer } from './hooks/useAutoAlignBuffer';
import { useLiveDanmaku } from './hooks/useLiveDanmaku';
import { useRoomStreamSelection } from './hooks/useRoomStreamSelection';
import { useSyncPlayer } from './hooks/useSyncPlayer';
import { useVoiceAndScreen } from './hooks/useVoiceAndScreen';
import { measureFineVisualResidual, runVisualAutoAlign } from './utils/autoAlign';
import { applyFavoriteTeam, findFavoriteTeam, loadFavoriteTeam, rememberFavoriteTeam } from './utils/favoriteTeams';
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
  const [knocks, setKnocks] = useState<KnockRequestItem[]>([]);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [latestMessage, setLatestMessage] = useState<ChatMessageItem | null>(null);
  const [sounds, setSounds] = useState<SoundItem[]>([]);
  const [latestReaction, setLatestReaction] = useState<TheaterReactionEvent | null>(null);
  const [wanEgressMbps, setWanEgressMbps] = useState<number>(0);
  const [toastBanner, setToastBanner] = useState<string | null>(null);
  const [availableUpdate, setUpdate] = useState<DesktopUpdateInfo | null>(null);
  const transfer = useUpdateTransfer();
  const update = transfer.pinned ?? availableUpdate;
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [showUpdate, setShowUpdate] = useState(false);
  const updateCheck = useRef<Promise<DesktopUpdateCheck> | null>(null);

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
  const panels = useRoomPanels();
  const roomShell = useCinemaControls(Boolean(auth && !panels.page &&
    (roomState?.streamUrl || roomState?.nasMovie || roomState?.sourceMode === 'webrtc_screenshare' || roomState?.encryptedMediaEnvelope)), knocks.length);
  const [danmakuEnabled, setDanmakuEnabled] = useState(true);
  const [spatialAudioEnabled, setSpatialAudioEnabled] = useState(() => {
    try { return localStorage.getItem('syncstage_spatial_voice') === 'true'; }
    catch { return false; }
  });
  const handleToggleSpatialAudio = useCallback((enabled: boolean) => {
    setSpatialAudioEnabled(enabled);
    try { localStorage.setItem('syncstage_spatial_voice', String(enabled)); } catch {}
  }, []);
  const [autoDucking, setAutoDucking] = useState(true);
  const [showObsModal, setShowObsModal] = useState(false);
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
  const bgmAudioRef = useRef<HTMLAudioElement | null>(null);
  const bgmBlobUrlRef = useRef<string | null>(null);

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

  const checkForUpdate = useCallback(async (manual = false) => {
    if (transfer.pinned) return;
    const check = window.syncstageDesktop?.checkForUpdate;
    if (!check) return;
    try {
      if (!updateCheck.current) {
        setCheckingUpdate(true);
        updateCheck.current = Promise.resolve().then(check).finally(() => {
          setCheckingUpdate(false);
          updateCheck.current = null;
        });
      }
      const result = await updateCheck.current;
      if (!result.ok) {
        if (manual) showToast(result.error);
        return;
      }
      setUpdate(result.available ? result : null);
      if (result.forceUpdate || (result.available && manual)) setShowUpdate(true);
      if (!result.available) {
        setShowUpdate(false);
        if (manual) showToast(`当前已是最新版本 v${result.currentVersion}`);
      }
    } catch (error) {
      if (manual) showToast(error instanceof Error ? error.message : '检查更新失败，请重试。');
    }
  }, [showToast, transfer.pinned]);

  useEffect(() => {
    if (!window.syncstageDesktop?.checkForUpdate) return;
    const timeout = window.setTimeout(() => void checkForUpdate(), 5000);
    const interval = window.setInterval(() => void checkForUpdate(), 6 * 60 * 60 * 1000);
    return () => {
      window.clearTimeout(timeout);
      window.clearInterval(interval);
    };
  }, [checkForUpdate]);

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

  // 解密音效目录中加密上传的道具名称与 Emoji
  const hydrateEncryptedSoundList = useCallback(
    async (rawList: SoundItem[]) => {
      if (!e2eePassphrase) {
        setSounds(rawList);
        return;
      }
      const hydrated = await Promise.all(
        rawList.map(async (item) => {
          if (!item.encrypted || !item.encryptedMeta) return item;
          const meta = await decryptJsonPayload<{ name: string; emoji: string; mimeType?: string }>(
            e2eePassphrase,
            item.encryptedMeta
          );
          if (!meta) return item;
          return {
            ...item,
            name: meta.name,
            emoji: meta.emoji || '🔊',
            mimeType: meta.mimeType || item.mimeType,
          };
        })
      );
      setSounds(hydrated);
    },
    [e2eePassphrase]
  );

  const voice = useVoiceAndScreen({
    preferDirect: auth?.preferDirect,
    treeRole: auth?.treeRole,
    treeBudget: auth?.treeBudget,
    syncPlayout: auth?.syncPlayout,
    adaptiveRate: auth?.adaptiveRate,
    livekitUrl: auth?.livekitUrl || null,
    livekitToken: auth?.livekitToken || null,
    e2eePassphrase,
    e2eeRequired: Boolean(auth?.roomCode || rawRoomState?.e2eeRequired),
    publicRoom: Boolean(rawRoomState?.publicMode || rawRoomState?.deployMode === 'cloud'),
    socket,
    screenVideoRef: screenShareVideoRef,
    screenSharerIdentity: roomState?.screenSharerIdentity,
    directVideoRef,
    primaryAudioRef,
    members: roomState?.members || [],
    myUserId: auth?.user.userId || null,
    masterVoiceVolume: masterVoiceVolume * entryAudioGain,
    screenAudioVolume: primaryVolume * entryAudioGain,
    spatialAudioEnabled,
    cinemaAudioEnabled,
    autoDucking,
    levelMeterActive: showObsModal,
  });

  const meInRoom = roomState?.members.find((m) => m.userId === auth?.user.userId);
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
    panels.close();
    setKnocks([]);
    liveDanmaku.setEnabled(false);
  }, [auth?.token, liveDanmaku.setEnabled]);

  const [showVoiceSettings, setShowVoiceSettings] = useState(false);
  const returnToLobby = useCallback((notice = '') => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    autoAlignAbortRef.current?.abort();
    pendingAuthRef.current = null;
    setEntryPhase('idle');
    entryWakeRef.current = 1;
    setEntryAudioGain(1);
    setShowVoiceSettings(false);
    setShowObsModal(false);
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
      auth: { token: auth.token, roomCode: auth.roomCode, numberJoin: auth.roomCode ? 1 : undefined },
      transports: ['websocket', 'polling'],
    });
    setSocket(sock);

    fetch(`${auth.serverUrl}/api/sounds`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    })
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d?.sounds)) hydrateEncryptedSoundList(d.sounds);
      })
      .catch(() => {});

    sock.on('room:state', (snap: RoomStateSnapshot) => {
      setRawRoomState(snap);
      setWanEgressMbps(snap.wanEgressMbps || 0);
    });

    sock.on('room:members', (members: RoomStateSnapshot['members']) => {
      setRawRoomState((prev) => (prev ? { ...prev, members } : prev));
    });

    sock.on('network:egress_stats', (d: { wanEgressMbps: number }) => {
      setWanEgressMbps(Number(d?.wanEgressMbps || 0));
    });

    sock.on('host:knock_list', (d: { knocks: KnockRequestItem[] }) => {
      setKnocks(d?.knocks || []);
    });

    sock.on(
      'auth:livekit_token_refreshed',
      (d: { canScreenShare: boolean; livekitToken: string }) => {
        setAuth((prev) =>
          prev
            ? {
                ...prev,
                livekitToken: d.livekitToken,
                user: { ...prev.user, canScreenShare: d.canScreenShare },
              }
            : null
        );
        showToast(
          d.canScreenShare ? '房主已授权你使用 E2EE 桌面投屏！' : '你的桌面投屏权限已被收回'
        );
      }
    );

    let active = true;
    sock.on('chat:message', async (msg: ChatMessageItem) => {
      let resolvedMsg = msg;
      if (msg.encryptedChatEnvelope) {
        const clear = await decryptJsonPayload<{ text: string; color?: string }>(
          e2eePassphrase,
          msg.encryptedChatEnvelope
        );
        resolvedMsg = {
          ...msg,
          text: clear ? clear.text : '🔒 [E2EE 密钥不匹配，无法解密此消息]',
          color: clear?.color || '#ffffff',
        };
      }
      if (!active) return;
      setMessages((prev) => [...prev.slice(-150), resolvedMsg]);
      if (!msg.encryptedChatEnvelope || !resolvedMsg.text.startsWith('🔒 [')) {
        setLatestMessage(resolvedMsg);
      }
    });

    sock.on('sound:catalog_updated', (d: { sounds: SoundItem[] }) => {
      if (Array.isArray(d?.sounds)) hydrateEncryptedSoundList(d.sounds);
    });

    sock.on('player:force_live_edge', (d: { triggeredBy?: string }) => {
      syncPlayerRef.current.jumpToLiveEdge(true);
      showToast(`🔄 ${d?.triggeredBy || '成员'} 已刷新全员画面至最新实时进度`);
    });

    // 播放音效（若是客户端 E2EE 加密上传的 .enc 密文文件，拉取到内存解密后通过临时 Blob 播放）
    sock.on('sound:play', async (ev: SoundPlayEvent) => {
      const fullUrl = ev.url.startsWith('http') ? ev.url : `${auth.serverUrl}${ev.url}`;
      let displayName = ev.name;
      let displayEmoji = ev.emoji;
      let mime = ev.mimeType || 'audio/mpeg';

      if (ev.encrypted && e2eePassphrase) {
        if (ev.encryptedMeta) {
          const meta = await decryptJsonPayload<{ name: string; emoji: string; mimeType?: string }>(
            e2eePassphrase,
            ev.encryptedMeta
          );
          if (meta) {
            displayName = meta.name;
            displayEmoji = meta.emoji;
            mime = meta.mimeType || mime;
          }
        }
        try {
          if (sfxVolRef.current > 0) {
            const resp = await fetch(fullUrl);
            const cipherBuf = await resp.arrayBuffer();
            const plainBuf = await decryptBinaryBuffer(e2eePassphrase, cipherBuf);
            if (!plainBuf) return;
            const blobUrl = URL.createObjectURL(new Blob([plainBuf], { type: mime }));
            const audio = new Audio(blobUrl);
            audio.volume = sfxVolRef.current;
            audio.onended = () => URL.revokeObjectURL(blobUrl);
            audio.play().catch(() => URL.revokeObjectURL(blobUrl));
          }
        } catch {}
      } else if (!ev.encrypted && sfxVolRef.current > 0) {
        const audio = new Audio(fullUrl);
        audio.volume = sfxVolRef.current;
        audio.play().catch(() => {});
      }
      showToast(`${displayEmoji} ${ev.triggeredBy} 播放了「${displayName}」`);
    });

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
        throw_house: { file: '/uploads/sounds/sfx_throw_slipper.mp3', label: '🏠 发送了小房子' },
      };
      const meta = sfxMap[ev.type];
      if (meta && sfxVolRef.current > 0) {
        const prevAudio = reactionAudioPoolRef.current.get(ev.type);
        if (prevAudio) {
          prevAudio.pause();
          prevAudio.currentTime = 0;
        }
        const audio = prevAudio || new Audio(`${auth.serverUrl}${meta.file}`);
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
    sock.on('theater:voice_clip', async (ev: VoiceClipEvent) => {
      try {
        let plainBuf: ArrayBuffer | null = null;
        if (ev.encryptedAudioB64 && e2eePassphrase) {
          const cipherBuf = base64ToArrayBuffer(ev.encryptedAudioB64);
          plainBuf = await decryptBinaryBuffer(e2eePassphrase, cipherBuf);
        } else if (ev.plainAudioB64) {
          plainBuf = base64ToArrayBuffer(ev.plainAudioB64);
        }
        if (!plainBuf) return;
        if (sfxVolRef.current > 0) {
          const blobUrl = URL.createObjectURL(
            new Blob([plainBuf], { type: ev.mimeType || 'audio/webm' })
          );
          const audio = new Audio(blobUrl);
          audio.volume = Math.min(1, sfxVolRef.current);
          audio.onended = () => URL.revokeObjectURL(blobUrl);
          audio.play().catch(() => URL.revokeObjectURL(blobUrl));
        }
        showToast(`🎙️ [${ev.seatId ? `${ev.seatId}号座 ` : ''}${ev.badgeText}] 座位语音喊话`);
      } catch {}
    });

    const stopObserving = observeRoomExit(sock, auth.user.role !== 'host', returnToLobby);
    const removeClosing = window.syncstageDesktop?.onWindowClosing?.(() => {
      if (sock.connected) sock.emit('room:leave_explicit');
    });

    return () => {
      stopObserving();
      removeClosing?.();
      active = false;
      for (const a of reactionAudioPoolRef.current.values()) {
        a.pause();
      }
      reactionAudioPoolRef.current.clear();
      sock.disconnect();
      setSocket(null);
    };
  }, [auth?.serverUrl, auth?.token, auth?.roomCode, e2eePassphrase, hydrateEncryptedSoundList, showToast, returnToLobby]);

  // 中场 BGM 同步（同样支持 .enc 密文音频在本地内存解密循环播放）
  useEffect(() => {
    const bgmEl = bgmAudioRef.current;
    if (!bgmEl || !auth) return;
    const track = roomState?.bgmTrack;

    if (!track || !track.isPlaying) {
      bgmEl.pause();
      bgmEl.removeAttribute('src');
      if (bgmBlobUrlRef.current) {
        URL.revokeObjectURL(bgmBlobUrlRef.current);
        bgmBlobUrlRef.current = null;
      }
      return;
    }

    let cancelled = false;
    const fullUrl = track.url.startsWith('http') ? track.url : `${auth.serverUrl}${track.url}`;

    (async () => {
      if (track.encrypted && e2eePassphrase) {
        const resp = await fetch(fullUrl);
        const cipherBuf = await resp.arrayBuffer();
        const plainBuf = await decryptBinaryBuffer(e2eePassphrase, cipherBuf);
        if (!plainBuf || cancelled) return;
        if (bgmBlobUrlRef.current) URL.revokeObjectURL(bgmBlobUrlRef.current);
        const blobUrl = URL.createObjectURL(
          new Blob([plainBuf], { type: track.mimeType || 'audio/mpeg' })
        );
        bgmBlobUrlRef.current = blobUrl;
        bgmEl.src = blobUrl;
      } else if (!track.encrypted) {
        bgmEl.src = fullUrl;
      }
      bgmEl.loop = true;
      bgmEl.volume = sfxVolume * 0.6;
      bgmEl.play().catch(() => {});
    })();

    return () => {
      cancelled = true;
    };
  }, [
    auth?.serverUrl,
    auth?.token,
    e2eePassphrase,
    roomState?.bgmTrack?.soundId,
    roomState?.bgmTrack?.isPlaying,
  ]);

  useEffect(() => {
    if (bgmAudioRef.current) {
      bgmAudioRef.current.volume = sfxVolume * 0.6;
    }
  }, [sfxVolume]);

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
        socket.emit('theater:react', { type: shortcut.type });
      } else if (e.key.toLowerCase() === 'f' && e.shiftKey) {
        toggleFullscreen();
      } else if (e.key.toLowerCase() === 'f') {
        setCameraMode((prev) => (prev === 'focus' ? 'seat' : 'focus'));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [auth?.token, socket, toggleFullscreen]);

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

  const handleAdjustSecondaryOffset = async (nextOffset: number) => {
    if (!socket || !roomState?.secondaryStream) return;
    const offsetSec = Math.max(-90, Math.min(90, Number(nextOffset.toFixed(2))));
    if (!e2eePassphrase && !roomState.encryptedMediaEnvelope) {
      socket.emit('sync:set_secondary_offset', { offsetSec });
    } else {
      await roomStreams.patch((clear) => clear.secondaryStream && {
        ...clear, secondaryStream: { ...clear.secondaryStream, offsetSec },
      }, true);
    }
  };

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
      const settleDeadline = performance.now() + 18_000;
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

  const updateButton = window.syncstageDesktop?.checkForUpdate ? {
    version: update?.latestVersion,
    status: transfer.status,
    checking: checkingUpdate,
    onClick: () => {
      if (update && !transfer.error) setShowUpdate(true);
      else void checkForUpdate(true);
    },
  } : undefined;
  const updateDialog = showUpdate && update && (
    <UpdateModal update={update} transfer={transfer} onClose={() => setShowUpdate(false)} />
  );
  const voiceSettingsDialog = showVoiceSettings && (
    <VoiceSettingsDialog voice={voice} sharing={voice.isScreenSharing} onClose={() => setShowVoiceSettings(false)} />
  );
  const myRoomAvatar = roomState?.members.find(member => member.userId === auth?.user.userId)?.avatar ?? auth?.user.avatar;
  const currentTeam = auth ? findFavoriteTeam(myRoomAvatar?.teamId) : favoriteTeam;
  const favoriteTeamDialog = showFavoriteTeam && (
    <FavoriteTeamDialog selected={currentTeam} fromLobby={!auth} onClose={() => setShowFavoriteTeam(false)} onSelect={(team) => {
      setShowFavoriteTeam(false);
      if (auth) {
        if (!socket?.connected) {
          showToast('房间连接已断开，请重连后更换主队');
          return;
        }
        const { teamId, jacketColor, glowstickColor, accessory } = applyFavoriteTeam(auth.casualAvatar, team);
        socket.emit('theater:update_avatar', { teamId: teamId ?? null, jacketColor, glowstickColor, accessory });
      }
      setFavoriteTeam(team);
      rememberFavoriteTeam(team);
    }} />
  );

  const entryOverlay = (
    <RoomEntryTransition
      phase={entryPhase}
      wordmarkRect={entryWordmarkRect}
      wakeProgressRef={entryWakeRef}
      onPhaseChange={setEntryPhase}
      onMountTheater={handleMountTheater}
      onAudioGain={setEntryAudioGain}
      onComplete={handleEntryComplete}
    />
  );

  const sharingScreen = roomState?.sourceMode === 'webrtc_screenshare';
  const captureKey = !auth ? undefined : sharingScreen ? roomState?.screenSharerIdentity || undefined
    : roomState?.sourceMode === 'nas_movie' ? roomState.nasMovie?.ticket : roomState?.streamUrl;
  const screenIdle = sharingScreen && (voice.watching.mode !== 'video' || voice.audience.standby);
  const captureTools = useFrameCapture(screenIdle ? undefined : captureKey, () => sharingScreen
    ? voice.localPreviewSuspended || screenIdle ? null : voice.decodedScreenRef.current?.canvas ?? screenShareVideoRef.current
    : directVideoRef.current, showToast);
  if (!auth) {
    const appVersion = window.syncstageDesktop?.appVersion;
    return (
      <>
        {updateDialog}
        {voiceSettingsDialog}
        {favoriteTeamDialog}
        <div>
          <JoinLobbyModal onAuthenticated={handleStartRoomEntry} favoriteTeam={favoriteTeam} appVersion={appVersion} update={updateButton}
            entryPhase={entryPhase} roomEntryAnimation={roomEntryAnimation} onRoomEntryAnimationChange={handleRoomEntryAnimationChange}
            onOpenVoice={() => setShowVoiceSettings(true)} onOpenTeam={() => setShowFavoriteTeam(true)} />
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
        {entryOverlay}
      </>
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
      data-panel={panels.page}
      data-pending={knocks.length || undefined}
      onClick={() => voice.unlockAudio()}
      data-entry-ui={entryUiState}
      data-entry-stage={entryPhase}
      className="room-shell flex flex-col h-screen w-screen bg-zinc-950 text-zinc-100 overflow-hidden"
    >
      <audio ref={bgmAudioRef} className="hidden" />

      <div className="room-ui-top">
      <HostApprovalBar
        captureTools={screenIdle ? null : captureTools}
        watch={voice.watching}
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
        user={auth.user}
        socket={socket}
        roomState={roomState}
        playbackRoom={roomStreams.playbackRoom}
        knocks={knocks}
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
        onOpenScreenShareModal={() => setShowObsModal(true)}
        nav={panels}
        actions={{
          volume: { value: primaryVolume, change: handleChangePrimaryVolume },
          friends: { value: masterVoiceVolume, change: setMasterVoiceVolume },
          mic: { active: voice.micEnabled, armed: voice.manual, deafened: voice.deafened,
            ptt: voice.settings.mode === 'ptt', key: voice.settings.key.replace(/^(Key|Digit)/, ''), toggle: voice.toggleMic, resume: voice.toggleDeafen },
          onVoiceSettings: () => setShowVoiceSettings(true),
          animation: roomEntryAnimation, onAnimation: handleRoomEntryAnimationChange,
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
        <SideInteractionDock
          lab={Boolean(auth.roomCode)}
          noMedia={!!auth.roomCode && !auth.livekitUrl}
          nav={panels}
          currentTeam={currentTeam}
          onOpenTeamPicker={() => setShowFavoriteTeam(true)}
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
          nativeDanmaku={liveDanmaku}
          onToggleDanmaku={setDanmakuEnabled}
          voiceConnected={voice.connected}
          voiceConnectionError={voice.connectionError}
          onRetryVoiceConnection={voice.retryConnection}
          micEnabled={voice.micEnabled}
          onToggleMic={voice.toggleMic}
          micArmed={voice.settings.mode === 'ptt' || voice.manual}
          pttMode={voice.settings.mode === 'ptt'}
          pttKey={voice.settings.key.replace(/^(Key|Digit)/, '')}
          deafened={voice.deafened}
          onToggleDeafen={voice.toggleDeafen}
          onVoiceSettings={() => setShowVoiceSettings(true)}
          denoiseStatus={voice.denoiseStatus}
          activeSpeakers={voice.activeSpeakers}
          mediaParticipants={voice.mediaParticipants}
          mediaPath={auth.roomCode ? voice.mediaPath : undefined}
          memberPaths={voice.memberPaths}
          routeLabels={voice.routeLabels}
          treeStatus={voice.treeStatus}
          spatialAudioEnabled={spatialAudioEnabled}
          onToggleSpatialAudio={handleToggleSpatialAudio}
          cinemaAudioEnabled={cinemaAudioEnabled}
          onToggleCinemaAudio={handleToggleCinemaAudio}
          autoDucking={autoDucking}
          onToggleAutoDucking={setAutoDucking}
          memberVolumes={voice.memberVolumes}
          onChangeMemberVolume={voice.setIndividualVolume}
          primaryVolume={primaryVolume}
          onChangePrimaryVolume={handleChangePrimaryVolume}
          secondaryVolume={secondaryVolume}
          onChangeSecondaryVolume={setSecondaryVolume}
          masterVoiceVolume={masterVoiceVolume}
          onChangeMasterVoiceVolume={setMasterVoiceVolume}
          sfxVolume={sfxVolume}
          onChangeSfxVolume={handleChangeSfxVolume}
        />
      </HostApprovalBar>
      </div>

      <ObsScreenShareModal
        open={showObsModal}
        onClose={() => setShowObsModal(false)}
        isScreenSharing={voice.isScreenSharing}
        livekitConnected={voice.connected}
        e2eeActive={Boolean(e2eePassphrase)}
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
              publishingScreen={voice.isScreenSharing}
              view={view}
              renderPaused={voice.localPreviewSuspended || (sharingScreen && voice.watching.background)}
              screenIdle={screenIdle}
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
          {screenIdle && !voice.isScreenSharing && (
            <button type="button" className="rp-watch-resume" onClick={() => voice.watching.choose('video')}>
              <span>{voice.watching.mode === 'audio' ? '正在仅收听投屏' : '已停止观看投屏'}</span>开始观看
            </button>
          )}
          {(toastBanner || syncPlayer.streamError || voice.e2eeError || voice.screenNotice) && (
            <div className="pointer-events-none absolute top-16 left-1/2 -translate-x-1/2 z-30 flex flex-col items-center gap-1.5">
              {voice.screenNotice && <div role="status" className="rounded bg-zinc-900 px-3 py-2">{voice.screenNotice}</div>}
              {toastBanner && (
                <div className="rounded-full bg-zinc-900/90 border border-zinc-700 px-4 py-1.5 text-xs font-medium text-amber-200 shadow-lg backdrop-blur">
                  {toastBanner}
                </div>
              )}
              {(syncPlayer.streamError || voice.e2eeError) && (
                <div className="rounded-xl bg-rose-950/90 border border-rose-700 px-4 py-2 text-xs text-rose-200 shadow-lg">
                  {voice.e2eeError || syncPlayer.streamError}
                </div>
              )}
            </div>
          )}
        </main>

      </div>
    </div>
  );
  return <>{updateDialog}{voiceSettingsDialog}{favoriteTeamDialog}{room}{entryOverlay}</>;
}
