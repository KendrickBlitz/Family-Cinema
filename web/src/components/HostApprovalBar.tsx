import { InviteMenu, KnockHint, NetworkBadge, type Sample } from './RoomShortcuts';
import { sealKnock } from '../utils/roomInvite';
import type { MediaPath } from '../utils/pairMedia';
import type { WatchMode } from '../utils/screenAudience';
import { RoomPanels, type RoomActions, type RoomNavigation } from './RoomPanels';
import { Mic, MicOff, Settings2, MessageCircle, Smile, ChevronUp, Clapperboard, Maximize, Minimize } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  LogOut,
  Check,
  X,
  MonitorUp,
  Radio,
  RefreshCw,
  SlidersHorizontal,
  Play,
  Pause,
  HardDrive,
  Folder,
  Film,
  ArrowUpLeft,
  Activity,
  Lock,
  Share2,
  Search,
  Loader2,
  Wand2,
  PictureInPicture2,
  Square,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { Socket } from 'socket.io-client';
import type {
  AuthUser,
  EncryptedMediaClearPayload,
  KnockRequestItem,
  NasEntryItem,
  NasWanProfile,
  ProbedMediaInfo,
  ResolvedStreamResult,
  RoomStateSnapshot,
  SecondaryPipConfig,
  StreamMode,
  StageLayoutMode,
  StreamSlot,
  TheaterCameraMode,
} from '../types';
import type { LiveTimeshiftState } from '../hooks/useSyncPlayer';
import { computeE2eeFingerprint } from '../utils/e2eeCrypto';
import { DEFAULT_PIP } from '../types';
import { ViewerLoginButton, PlatformLoginBar, PlatformSelector, type PlatformSelection } from './PlatformLoginBar';
import { currentStreamOption, formatRoomInput, platformFromRoomUrl, streamIdentity, unwrapProxyUrl, wrapProxyUrl } from '../utils/streamSelection';
import type { ResolvedStreams } from '../hooks/useRoomStreamSelection';
import { PlaybackTools } from './PlaybackTools';
import { LiveDiscovery } from './LiveDiscovery';
import type { Channel } from '../utils/liveDiscovery';

interface HostApprovalBarProps {
  captureTools?: React.ReactNode;
  serverUrl: string;
  roomCode?: string;
  noMedia?: boolean;
  token: string;
  e2eePassphrase: string;
  e2eeMediaActive: boolean;
  user: AuthUser;
  socket: Socket | null;
  roomState: RoomStateSnapshot | null;
  knocks: KnockRequestItem[];
  driftMs: number;
  currentMediaTime: number;
  mediaDuration: number;
  liveTimeshift: LiveTimeshiftState;
  wanEgressMbps: number;
  onSyncNow: () => void;
  resolvedStreams: ResolvedStreams;
  playbackRoom: RoomStateSnapshot | null;
  onApplyMedia: (clear: EncryptedMediaClearPayload, mode: StreamMode, latency: number, catalog: ResolvedStreams) => Promise<boolean>;
  onStopPlayback: () => Promise<boolean>;
  onSwitchQuality: (slot: StreamSlot, optionId: string) => void;
  onRecoverStream: () => void;
  layoutMode: StageLayoutMode;
  onChangeLayout: (mode: StageLayoutMode) => void;
  onOpenCameraCrop: () => void;
  onSyncAllLatest: () => void;
  onSeekLiveLocal: (targetSec: number) => void;
  onToggleLocalLivePause: () => void;
  onJumpLiveSelf: () => void;
  cameraMode: TheaterCameraMode;
  onChangeCameraMode: (mode: TheaterCameraMode) => void;
  houseLightsOn: boolean;
  onToggleHouseLights: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  watch: { mode: WatchMode; choose: (mode: WatchMode) => void; active: boolean;
    canRelay: boolean; volunteer: boolean; setVolunteer: (enabled: boolean) => void };
  relayStatus: string;
  memberPaths: import('../utils/pairMedia').MemberPaths;
  preferDirect?: boolean;
  sampleNetwork: Sample;
  mediaPath: MediaPath;
  viewers?: {count: number; standby: boolean};
  isScreenSharing: boolean;
  screenCaptureInfo: {
    sourceName: string;
    width: number;
    height: number;
    fps: number;
    hasAudio: boolean;
    codec?: string;
  } | null;
  onOpenScreenShareModal: () => void;
  nav: RoomNavigation;
  actions: RoomActions;
  children: React.ReactNode;
  onAdjustSecondaryOffset: (nextOffset: number) => Promise<void>;
  onFineNudge?: (deltaSec: number) => void;
  onAutoAlign: () => Promise<void>;
  autoAlignProgress: number | null;
  primaryMuted?: boolean;
  onTogglePrimaryMute?: () => void;
  onLeaveRoom: () => void;
  onNotify: (msg: string) => void;
  playbackIssue?: string | null;
  voiceConnected?: boolean;
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '00:00';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export const HostApprovalBar: React.FC<HostApprovalBarProps> = ({
  captureTools,
  serverUrl,
  roomCode, noMedia,
  token,
  e2eePassphrase,
  e2eeMediaActive,
  user,
  socket,
  roomState,
  knocks,
  driftMs,
  currentMediaTime,
  mediaDuration,
  liveTimeshift,
  wanEgressMbps,
  onSyncNow,
  resolvedStreams,
  playbackRoom,
  onApplyMedia,
  onStopPlayback,
  onSwitchQuality,
  onRecoverStream,
  layoutMode,
  onChangeLayout,
  onOpenCameraCrop,
  onSyncAllLatest,
  onSeekLiveLocal,
  onToggleLocalLivePause,
  onJumpLiveSelf,
  cameraMode,
  onChangeCameraMode,
  houseLightsOn,
  onToggleHouseLights,
  isFullscreen,
  onToggleFullscreen,
  watch, viewers, relayStatus, memberPaths, preferDirect, sampleNetwork, mediaPath, isScreenSharing,
  screenCaptureInfo,
  onOpenScreenShareModal,
  nav, actions, children,
  onAdjustSecondaryOffset,
  onFineNudge,
  onAutoAlign,
  autoAlignProgress,
  primaryMuted,
  onTogglePrimaryMute,
  onLeaveRoom,
  onNotify,
  playbackIssue,
  voiceConnected,
}) => {
  const [showMediaModal, setShowMediaModal] = useState(false);
  const mediaDialog = useRef<HTMLDialogElement>(null);
  const [modalTab, setModalTab] = useState<'external' | 'nas'>('external');
  const [fingerprint, setFingerprint] = useState('');

  // 主画面源（Fy1Sync 风格：支持直接贴斗鱼/虎牙/B站/抖音/Twitch/YouTube 房间链接一键解析）
  const [primaryInputUrl, setPrimaryInputUrl] = useState('');
  const [primaryCookie, setPrimaryCookie] = useState('');
  const [resolvingPrimary, setResolvingPrimary] = useState(false);
  const [primaryPlatform, setPrimaryPlatform] = useState<PlatformSelection>('');
  const [secondaryPlatform, setSecondaryPlatform] = useState<PlatformSelection>('');
  const [loginPlatform, setLoginPlatform] = useState<PlatformSelection>('');
  const [applyingMedia, setApplyingMedia] = useState(false);
  const [primaryResolved, setPrimaryResolved] = useState<ResolvedStreamResult | null>(null);
  const [streamUrl, setStreamUrl] = useState('');
  const [primaryAudioUrl, setPrimaryAudioUrl] = useState('');
  const [streamTitle, setStreamTitle] = useState('');
  const [streamMode, setStreamMode] = useState<StreamMode>('live');
  const [referer, setReferer] = useState('');
  const [targetLatency, setTargetLatency] = useState(8);
  const [useLocalProxy, setUseLocalProxy] = useState(false);

  // 副路解说源（同样支持直播间解析、画质选择、偏移微调与主播摄像头小窗裁剪）
  const [secInputUrl, setSecInputUrl] = useState('');
  const [resolvingSec, setResolvingSec] = useState(false);
  const [secResolved, setSecResolved] = useState<ResolvedStreamResult | null>(null);
  const [secUrl, setSecUrl] = useState('');
  const [secTitle, setSecTitle] = useState('副路解说');
  const [secReferer, setSecReferer] = useState('');
  const [secOffset, setSecOffset] = useState(0);
  const [secPip, setSecPip] = useState<SecondaryPipConfig>(DEFAULT_PIP);
  const [resolveError, setResolveError] = useState<string | null>(null);

  const [nasPath, setNasPath] = useState('');
  const [nasItems, setNasItems] = useState<NasEntryItem[]>([]);
  const [nasLoading, setNasLoading] = useState(false);
  const [nasStarting, setNasStarting] = useState(false);
  const [probedInfo, setProbedInfo] = useState<ProbedMediaInfo | null>(null);
  const [selectedWanProfile, setSelectedWanProfile] = useState<NasWanProfile>('wan_4m');
  const [selectedAudioTrack, setSelectedAudioTrack] = useState(0);
  const [seekDraft, setSeekDraft] = useState<number | null>(null);
  const [liveSeekDraft, setLiveSeekDraft] = useState<number | null>(null);
  const [pendingSeek, setPendingSeek] = useState<{ target: number; until: number } | null>(null);
  const vodDragRef = useRef<{ active: boolean; value: number }>({ active: false, value: 0 });
  const liveDragRef = useRef<{ active: boolean; value: number }>({ active: false, value: 0 });
  useEffect(() => {
    const reset = () => {
      vodDragRef.current.active = liveDragRef.current.active = false;
      setSeekDraft(null);
      setLiveSeekDraft(null);
    };
    reset();
    window.addEventListener('blur', reset);
    return () => window.removeEventListener('blur', reset);
  }, [roomState?.streamUrl, roomState?.sourceMode, roomState?.mode]);

  const prevKnockCount = useRef(0);

  useEffect(() => {
    if (showMediaModal) mediaDialog.current?.showModal();
  }, [showMediaModal]);

  useEffect(() => {
    if (!e2eePassphrase) {
      setFingerprint('');
      return;
    }
    computeE2eeFingerprint(e2eePassphrase).then(setFingerprint);
  }, [e2eePassphrase]);

  useEffect(() => {
    if (user.role === 'host' && knocks.length > prevKnockCount.current) {
      try {
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(659.25, ctx.currentTime);
        osc.frequency.setValueAtTime(880, ctx.currentTime + 0.12);
        gain.gain.setValueAtTime(0.18, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.onended = () => {
          ctx.close().catch(() => {});
        };
        osc.start();
        osc.stop(ctx.currentTime + 0.45);
      } catch {}
    }
    prevKnockCount.current = knocks.length;
  }, [knocks.length, user.role]);

  const copyInviteLink = async () => {
    let base = serverUrl;
    if (roomCode) {
      const url = new URL(serverUrl);
      if (!url.pathname.endsWith('/')) url.pathname += '/';
      url.searchParams.set('room',roomCode);
      url.hash = new URLSearchParams({e2ee:e2eePassphrase}).toString();
      try {
        await navigator.clipboard.writeText(url.href);
        onNotify('已复制含暗语的房间邀请链接');
      } catch { onNotify('复制失败，请检查剪贴板权限'); }
      return;
    }
    if (
      /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(base) &&
      window.syncstageDesktop?.getLocalServerStatus
    ) {
      try {
        const st = await window.syncstageDesktop.getLocalServerStatus();
        if (st?.publicMode && !st.publicUrl) {
          onNotify('尚未获得公网邀请地址，请在开服设置填写公网 IPv4 或 DDNS。');
          return;
        }
        if (st?.publicMode && st?.publicUrl) {
          base = st.publicUrl;
        } else if (st?.lanUrl && !st.lanUrl.includes('127.0.0.1')) {
          base = st.lanUrl;
        }
      } catch {}
    }
    const link = e2eePassphrase
      ? `${base}/#e2ee=${encodeURIComponent(e2eePassphrase)}`
      : base;
    try {
      await navigator.clipboard.writeText(link);
      onNotify('已复制分享链接');
    } catch {
      onNotify('复制分享链接失败，请重试');
    }
  };

  const resolvePlatformUrl = async (rawUrl: string, platform: PlatformSelection, cookie?: string): Promise<ResolvedStreamResult> => {
    const resolveLocal = window.syncstageDesktop?.resolveStreamLocal;
    const clean = formatRoomInput(rawUrl, platform, Boolean(resolveLocal));
    if (!clean) throw new Error('请输入直播间或视频链接');

    // 优先使用桌面端本地解析（零知识云端模式下完全不向云服务器暴露链接）
    if (resolveLocal) {
      return await resolveLocal({
        url: clean,
        cookie,
      });
    }

    const resp = await fetch(`${serverUrl}/api/stream/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ url: clean }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data?.error || '解析流地址失败');
    }
    return data as ResolvedStreamResult;
  };

  const handleResolvePrimary = async () => {
    setResolveError(null);
    setResolvingPrimary(true);
    try {
      const res = await resolvePlatformUrl(primaryInputUrl || streamUrl, primaryPlatform, primaryCookie.trim() || undefined);
      setPrimaryResolved(res);
      if (res.title) setStreamTitle(res.title);
      setStreamMode(res.isLive ? 'live' : 'vod');
      setReferer(res.options[0]?.referer || res.referer || '');
      if (res.platformKey && res.platformKey !== 'direct') setLoginPlatform(res.platformKey);
      if (res.options.length > 0) {
        setStreamUrl(res.options[0].url);
        setPrimaryAudioUrl(res.options[0].audioUrl || '');
      } else if (res.warning) {
        setResolveError(res.warning);
      }
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : '解析主源失败');
    } finally {
      setResolvingPrimary(false);
    }
  };

  const handleResolveSecondary = async () => {
    setResolveError(null);
    setResolvingSec(true);
    try {
      const res = await resolvePlatformUrl(secInputUrl || secUrl, secondaryPlatform);
      setSecResolved(res);
      if (res.title) setSecTitle(res.title);
      setSecReferer(res.options[0]?.referer || res.referer || '');
      if (res.platformKey && res.platformKey !== 'direct') setLoginPlatform(res.platformKey);
      if (res.options.length > 0) {
        setSecUrl(res.options[0].url);
      } else if (res.warning) {
        setResolveError(res.warning);
      }
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : '解析副路解说源失败');
    } finally {
      setResolvingSec(false);
    }
  };

  const importId = useRef(0);
  const [importing, setImporting] = useState(false);
  const importChannel = async (choice: Channel, slot: 'primary' | 'secondary') => {
    const id = ++importId.current;
    setImporting(true);
    setResolveError(null);
    try {
      // Resolve locally with this platform's own credentials. Commit the draft only on success.
      const res = await resolvePlatformUrl(choice.url, choice.platform);
      if (id !== importId.current || !mediaDialog.current?.open) throw Error('选流已关闭');
      const option = res.options[0];
      if (!option?.url) throw Error(res.warning || '未获取到直播流，频道可能尚未开播');
      const title = res.title || choice.name;
      if (slot === 'primary') {
        setPrimaryCookie('');
        setPrimaryInputUrl(choice.url);
        setPrimaryPlatform(choice.platform);
        setPrimaryResolved(res);
        setStreamTitle(title);
        setStreamMode(res.isLive ? 'live' : 'vod');
        setReferer(option.referer || res.referer || '');
        setStreamUrl(option.url);
        setPrimaryAudioUrl(option.audioUrl || '');
      } else {
        setSecInputUrl(choice.url);
        setSecondaryPlatform(choice.platform);
        setSecResolved(res);
        setSecTitle(title);
        setSecReferer(option.referer || res.referer || '');
        setSecUrl(option.url);
      }
      setLoginPlatform(choice.platform);
      return title;
    } finally {
      if (id === importId.current) setImporting(false);
    }
  };

  const loadNasDir = async (subpath: string) => {
    setNasLoading(true);
    setProbedInfo(null);
    try {
      const resp = await fetch(
        `${serverUrl}/api/nas/browse?subpath=${encodeURIComponent(subpath)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await resp.json().catch(() => null);
      if (resp.ok && data) {
        setNasPath(data.currentPath || '');
        setNasItems(data.items || []);
      } else {
        onNotify(data?.error || '读取电影库目录失败');
      }
    } catch {
      onNotify('读取电影库目录失败，请检查网络连接');
    } finally {
      setNasLoading(false);
    }
  };

  const handleClickNasItem = async (item: NasEntryItem) => {
    if (item.isDir) {
      await loadNasDir(item.relPath);
      return;
    }
    try {
      const resp = await fetch(
        `${serverUrl}/api/nas/probe?relPath=${encodeURIComponent(item.relPath)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (resp.ok) {
        const info = (await resp.json()) as ProbedMediaInfo;
        setProbedInfo(info);
        setSelectedAudioTrack(0);
      } else {
        const data = await resp.json().catch(() => null);
        onNotify(data?.error || '读取影片信息失败');
      }
    } catch {
      onNotify('读取影片信息失败，请检查网络连接');
    }
  };

  const handleStartNasMovie = async () => {
    if (!probedInfo || nasStarting) return;
    setNasStarting(true);
    try {
      const resp = await fetch(`${serverUrl}/api/nas/select`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          relPath: probedInfo.relPath,
          wanProfile: selectedWanProfile,
          audioTrackIndex: selectedAudioTrack,
        }),
      });
      if (resp.ok) {
        setShowMediaModal(false);
      } else {
        const data = await resp.json().catch(() => null);
        onNotify(data?.error || '启动本地影片放映失败');
      }
    } catch {
      onNotify('启动本地影片放映失败，请检查网络连接');
    } finally {
      setNasStarting(false);
    }
  };

  const openMediaDialog = () => {
    ++importId.current;
    setImporting(false);
    setResolveError(null);
    const rawPrimary = roomState?.sourceMode === 'direct_stream' ? roomState.streamUrl : '';
    const unwrappedPrimary = unwrapProxyUrl(rawPrimary);
    const unwrappedPrimaryAudio = unwrapProxyUrl(
      roomState?.sourceMode === 'direct_stream' ? roomState.primaryAudioUrl || '' : ''
    );
    setStreamUrl(unwrappedPrimary.url);
    setPrimaryAudioUrl(unwrappedPrimaryAudio.url);
    setPrimaryInputUrl(resolvedStreams.primary?.originalUrl || unwrappedPrimary.url);
    setPrimaryResolved(resolvedStreams.primary || null);
    setPrimaryPlatform('');
    const primaryKey=resolvedStreams.primary?.platformKey;
    setLoginPlatform(primaryKey && primaryKey!=='direct' ? primaryKey : '');
    setPrimaryCookie('');
    setStreamTitle(roomState?.streamTitle || '');
    setStreamMode(roomState?.mode || 'live');
    setReferer(unwrappedPrimary.referer || roomState?.referer || '');
    setTargetLatency(roomState?.targetLiveLatencySec || 8);

    const curSec = roomState?.secondaryStream;
    const unwrappedSec = unwrapProxyUrl(curSec?.streamUrl || '');
    setSecUrl(unwrappedSec.url);
    setSecInputUrl(resolvedStreams.secondary?.originalUrl || unwrappedSec.url);
    setSecResolved(resolvedStreams.secondary || null);
    setSecondaryPlatform('');
    setSecTitle(curSec?.streamTitle || '副路解说');
    setSecReferer(unwrappedSec.referer || curSec?.referer || '');
    setSecOffset(curSec?.offsetSec || 0);
    setSecPip(curSec?.pip || DEFAULT_PIP);
    setUseLocalProxy(unwrappedPrimary.proxied || unwrappedSec.proxied);

    if (roomState?.sourceMode === 'nas_movie' && roomState?.deployMode !== 'cloud') {
      setModalTab('nas');
      loadNasDir(nasPath);
    } else {
      setModalTab('external');
    }
    setShowMediaModal(true);
  };

  const applyExternalStream = async (event: React.FormEvent) => {
    event.preventDefault();
    if (applyingMedia || importing || resolvingPrimary || resolvingSec) return;
    const proxied = useLocalProxy && !isCloudNode && !e2eePassphrase;
    const finalPrimaryUrl = wrapProxyUrl(streamUrl, referer, proxied);
    const finalPrimaryAudioUrl = wrapProxyUrl(primaryAudioUrl, referer, proxied);
    const finalSecUrl = wrapProxyUrl(secUrl, secReferer || referer, proxied);
    const primary = currentStreamOption(primaryResolved, finalPrimaryUrl, finalPrimaryAudioUrl);
    const secondary = currentStreamOption(secResolved, finalSecUrl);
    const clear: EncryptedMediaClearPayload = {
      streamUrl: finalPrimaryUrl,
      primaryAudioUrl: finalPrimaryAudioUrl || undefined,
      streamTitle: streamTitle.trim() || (e2eePassphrase ? '端到端加密节目' : '房主指定流媒体'),
      referer: referer.trim(),
      secondaryStream: finalSecUrl ? {
        streamUrl: finalSecUrl,
        streamTitle: secTitle.trim() || '副路解说音轨',
        referer: secReferer.trim() || referer.trim(),
        offsetSec: secOffset,
        pip: secPip,
      } : null,
      identities: {
        primary: primary && primaryResolved ? streamIdentity(primaryResolved, primary) : undefined,
        secondary: secondary && secResolved ? streamIdentity(secResolved, secondary) : undefined,
      },
    };
    setApplyingMedia(true);
    try {
      if (await onApplyMedia(clear, streamMode, targetLatency, {
        primary: primary ? primaryResolved || undefined : undefined,
        secondary: secondary ? secResolved || undefined : undefined,
      })) {
        setPrimaryCookie('');
        setShowMediaModal(false);
      }
    } finally {
      setApplyingMedia(false);
    }
  };

  const nudgeSecondaryOffset = (delta: number) => {
    if (!roomState?.secondaryStream) return;
    const next = Math.max(
      -90,
      Math.min(90, Number(((roomState.secondaryStream.offsetSec || 0) + delta).toFixed(2)))
    );
    onAdjustSecondaryOffset(next);
    onNotify(`副路解说偏移已调整至 ${next >= 0 ? '+' : ''}${next}s`);
  };

  const viewerPlatform=resolvedStreams.primary?.platformKey??roomState?.identities?.primary?.platformKey;
  const isHost = user.role === 'host';
  const canShare = !noMedia && (isHost || user.canScreenShare);
  const members = roomState?.members || [];
  const lanCount = members.filter((m) => m.isLan).length;
  const wanCount = members.length - lanCount;
  const limitMbps = roomState?.homeUploadLimitMbps || 30;
  const overUploadWarn = wanEgressMbps > limitMbps * 0.85;
  const isCloudNode = roomState?.deployMode === 'cloud';
  const canStopPlayback = roomState?.sourceMode === 'nas_movie' || (
    roomState?.sourceMode === 'direct_stream' && Boolean(roomState.streamUrl || roomState.secondaryStream?.streamUrl)
  );

  const stopPlayback = async () => {
    setApplyingMedia(true);
    try {
      if (await onStopPlayback()) {
        onNotify('已停止全员播放');
        setShowMediaModal(false);
      }
    } finally {
      setApplyingMedia(false);
    }
  };

  const isVodOrNas =
    roomState?.sourceMode === 'nas_movie' ||
    (roomState?.sourceMode === 'direct_stream' &&
      roomState.mode === 'vod' &&
      Boolean(roomState.streamUrl));
  const isLiveDirectStream =
    roomState?.sourceMode === 'direct_stream' &&
    roomState.mode === 'live' &&
    Boolean(roomState.streamUrl);
  const totalDuration = roomState?.nasMovie?.durationSec || mediaDuration || 0;
  // 乐观保持刚提交的跳转目标，直到播放器实际追上或超时（避免点击/松手瞬间滑块弹回旧位置）
  const effectivePendingSeek =
    pendingSeek &&
    Date.now() < pendingSeek.until &&
    Math.abs(currentMediaTime - pendingSeek.target) > 1.2
      ? pendingSeek.target
      : null;
  const displayedTime =
    seekDraft !== null
      ? seekDraft
      : effectivePendingSeek !== null
      ? effectivePendingSeek
      : currentMediaTime;
  const commitSeek = (val: number) => {
    const clamped = Math.max(0, totalDuration > 0 ? Math.min(totalDuration, val) : val);
    vodDragRef.current.active = false;
    setSeekDraft(null);
    setPendingSeek({ target: clamped, until: Date.now() + 900 });
    socket?.emit('player:control', {
      mediaTime: clamped,
      isPlaying: roomState?.isPlaying ?? true,
    });
  };
  const calcScrubValue = (el: HTMLElement, clientX: number, min: number, max: number) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return min;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return min + ratio * (max - min);
  };

  const liveWindowStart = liveTimeshift.windowStart;
  const liveWindowEnd = liveTimeshift.windowEnd;
  const liveSpan = Math.max(0, liveWindowEnd - liveWindowStart);
  const liveSliderVal =
    liveSeekDraft !== null
      ? Math.max(liveWindowStart, Math.min(liveWindowEnd, liveSeekDraft))
      : Math.max(liveWindowStart, Math.min(liveWindowEnd, liveTimeshift.currentTime));
  const liveBehindSec =
    liveSpan > 0 ? Math.max(0, liveWindowEnd - liveSliderVal) : liveTimeshift.behindLiveSec;
  const commitLiveSeek = (val: number) => {
    liveDragRef.current.active = false;
    setLiveSeekDraft(null);
    onSeekLiveLocal(val);
  };

  const {page, toggle} = nav;
  const {mic, volume} = actions;
  const micLabel = mic.deafened ? '恢复通话' : !voiceConnected ? '语音未连接' : mic.ptt ? '按住 '+mic.key+' 说话' :
    mic.armed || mic.active ? '关麦' : '开麦';
  const playing = isVodOrNas || isLiveDirectStream || roomState?.sourceMode === 'webrtc_screenshare';
  const title = roomState?.sourceMode === 'webrtc_screenshare' ? (roomState.screenSharerName || '成员')+' 的投屏'
    : playing ? roomState?.streamTitle || (isLiveDirectStream ? '直播' : '正在放映') : '等待放映';
  const quality = (
    <div className="rp-stream">
          {playbackRoom?.sourceMode === 'direct_stream' && (['primary', 'secondary'] as const).map((slot) => {
            const result = resolvedStreams[slot];
            if (!result || result.options.length < (isHost ? 2 : 1)) return null;
            const primary = slot === 'primary';
            const label = (isHost ? '全房默认 · ' : '本机 · ') + (primary ? '主路' : '副路') + '画质/线路';
            const selected = currentStreamOption(result,
              primary ? playbackRoom.streamUrl : playbackRoom.secondaryStream?.streamUrl || '',
              primary ? playbackRoom.primaryAudioUrl || '' : undefined);
            return (
              <label key={slot} className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px]">
                {label}
                <select value={selected?.id || ''} onChange={(event) => onSwitchQuality(slot, event.target.value)}
                  className="max-w-[9rem] truncate bg-zinc-900 text-zinc-100">
                  {!isHost && <option value="">房主线路</option>}
                  {result.options.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.lineName && !option.label.includes(option.lineName)
                        ? option.label + ' · ' + option.lineName : option.label}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
          {roomState?.sourceMode === 'direct_stream' && roomState.secondaryStream?.streamUrl && (
            <div className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px]">
              <select aria-label="多屏布局" value={layoutMode}
                onChange={(event) => onChangeLayout(event.target.value as StageLayoutMode)}
                className="bg-zinc-900 text-zinc-100">
                <option value="theater_pip">影院小窗</option>
                <option value="split_lr">左右分屏</option>
                <option value="split_tb">上下分屏</option>
              </select>
              <button type="button" onClick={onOpenCameraCrop} title="框选摄像头" aria-label="框选摄像头"
                className="rounded p-0.5 text-amber-300 hover:bg-zinc-700">
                <PictureInPicture2 className="h-3.5 w-3.5" />
              </button>
              {onTogglePrimaryMute && (
                <button
                  type="button"
                  onClick={onTogglePrimaryMute}
                  title={primaryMuted ? '恢复主画面声音' : '静音主画面（仅听副路解说）'}
                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition ${
                    primaryMuted
                      ? 'bg-rose-600/80 text-white hover:bg-rose-500'
                      : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                  }`}
                >
                  {primaryMuted ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
                  {primaryMuted ? '主流已静音' : '静音主流'}
                </button>
              )}
            </div>
          )}

          {/* Fy1Sync 风格：副路解说快捷对时微调条 */}
          {isHost && roomState?.secondaryStream && roomState.sourceMode === 'direct_stream' && (
            <div className="flex items-center gap-1 rounded-xl bg-amber-950/40 border border-amber-700/60 px-2 py-0.5 text-[11px]">
              <span className="text-amber-200 font-medium mr-0.5">解说对时</span>
              <button
                type="button"
                onClick={() => nudgeSecondaryOffset(-5)}
                className="rounded bg-zinc-900 hover:bg-zinc-800 px-1.5 py-0.5 text-zinc-200"
              >
                -5s
              </button>
              <button
                type="button"
                onClick={() => nudgeSecondaryOffset(-0.5)}
                className="rounded bg-zinc-900 hover:bg-zinc-800 px-1.5 py-0.5 text-zinc-200"
              >
                -0.5s
              </button>
              {onFineNudge && (
                <button
                  type="button"
                  onClick={() => onFineNudge(-0.1)}
                  title="无感微调主流放慢 0.1 秒（不跳关键帧）"
                  className="rounded bg-zinc-900 hover:bg-zinc-800 px-1.5 py-0.5 text-amber-200"
                >
                  -0.1s
                </button>
              )}
              <span className="font-mono text-amber-300 px-1">
                {roomState.secondaryStream.offsetSec >= 0 ? '+' : ''}
                {roomState.secondaryStream.offsetSec}s
              </span>
              {onFineNudge && (
                <button
                  type="button"
                  onClick={() => onFineNudge(0.1)}
                  title="无感微调主流加快 0.1 秒（不跳关键帧）"
                  className="rounded bg-zinc-900 hover:bg-zinc-800 px-1.5 py-0.5 text-amber-200"
                >
                  +0.1s
                </button>
              )}
              <button
                type="button"
                onClick={() => nudgeSecondaryOffset(0.5)}
                className="rounded bg-zinc-900 hover:bg-zinc-800 px-1.5 py-0.5 text-zinc-200"
              >
                +0.5s
              </button>
              <button
                type="button"
                onClick={() => nudgeSecondaryOffset(5)}
                className="rounded bg-zinc-900 hover:bg-zinc-800 px-1.5 py-0.5 text-zinc-200"
              >
                +5s
              </button>
              <button
                type="button"
                onClick={onAutoAlign}
                title={autoAlignProgress !== null ? '点击或按 A 取消自动对齐' : '按 A 自动对齐主副路计时或画面（支持 ±75 秒）'}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium text-white ml-0.5 ${
                  autoAlignProgress !== null
                    ? 'bg-rose-600 hover:bg-rose-500'
                    : 'bg-amber-600 hover:bg-amber-500'
                }`}
              >
                <Wand2 className="w-3 h-3" />
                {autoAlignProgress !== null ? `${autoAlignProgress}% 取消` : '自动对齐'}
              </button>
            </div>
          )}
    </div>
  );
  const diagnostics = <>
          <PlaybackTools source={roomState?.sourceMode === 'direct_stream' && !canStopPlayback ? undefined : roomState?.sourceMode} drift={driftMs} connected={voiceConnected}
            error={playbackIssue} label={playbackIssue ? '反馈此问题' : undefined} />
          {!roomCode && !isCloudNode && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] ${
                overUploadWarn
                  ? 'bg-rose-950/70 border-rose-600 text-rose-200'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-400'
              }`}
            >
              <Activity className="w-3.5 h-3.5 text-emerald-400" />
              <span>🏠{lanCount}</span>
              <span>·</span>
              <span>🌐{wanCount}</span>
              <span className="text-zinc-300 font-medium">
                ({wanEgressMbps.toFixed(1)}/{limitMbps}M)
              </span>
            </span>
          )}

          {roomState?.sourceMode !== 'webrtc_screenshare' &&
            (roomState?.streamUrl || roomState?.nasMovie) && (
              <button
                type="button"
                onClick={isLiveDirectStream ? onSyncAllLatest : onSyncNow}
                title={
                  isLiveDirectStream
                    ? '点击刷新：所有人立即同步至最新实时直播画面'
                    : '点击立即校准本机播放进度'
                }
                className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 px-2 py-1 text-xs text-zinc-300 transition"
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    isLiveDirectStream && liveTimeshift.isTimeshifting
                      ? 'bg-amber-400'
                      : Math.abs(driftMs) < 350
                      ? 'bg-emerald-400'
                      : 'bg-amber-400'
                  }`}
                />
                <span>
                  {isLiveDirectStream && liveTimeshift.isTimeshifting
                    ? `回播 -${Math.round(liveTimeshift.behindLiveSec)}s`
                    : `${(driftMs / 1000).toFixed(2)}s`}
                </span>
                <RefreshCw className="w-3 h-3 text-zinc-400" />
              </button>
            )}

          {roomState?.sourceMode !== 'webrtc_screenshare' && (roomState?.streamUrl || roomState?.nasMovie) && (
            <button type="button" onClick={onRecoverStream}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs hover:bg-zinc-800">
              <RefreshCw className="h-3 w-3" /> 断流一键恢复
            </button>
          )}
  </>;
  async function approve(request:KnockRequestItem,canScreenShare:boolean){
    try {
      const sealed=request.joinKey && roomCode
        ? await sealKnock(roomCode,request.joinKey,e2eePassphrase) : undefined;
      socket?.emit('host:decide_knock',{knockId:request.knockId,approved:true,canScreenShare,sealed});
    } catch { onNotify('无法加密本次邀请，请让好友重新敲门。'); }
  }
  const review = isHost && <div id="room-knock-review">
                  {knocks.length === 0 ? (
                    <p className="text-xs text-zinc-500 py-4 text-center">当前无人敲门等候</p>
                  ) : (
                    <div className="min-h-0 space-y-2 overscroll-contain [overflow-wrap:anywhere]">
                      {knocks.map((k) => (
                        <div
                          key={k.knockId}
                          className="rounded-xl bg-zinc-950 border border-zinc-800 p-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-x-2">
                            <span className="font-semibold text-white">{k.nickname}</span>
                            <span className="text-[10px] text-zinc-400">
                              {roomCode ? '批准后协商连接' : k.isLan ? '🏠 局域网' : `🌐 外网 (${k.ipMasked})`}
                            </span>
                          </div>
                          {k.joinKey && <KnockHint value={k.joinKey}/>}
                          {k.note && <p className="text-zinc-400 mt-1">备注：{k.note}</p>}
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={()=>void approve(k,!noMedia)}
                              className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 py-1 font-medium text-white"
                            >
                              <Check className="w-3.5 h-3.5" /> {noMedia?'批准入场':'批准+可投屏'}
                            </button>
                            {!noMedia && <button
                              type="button"
                              onClick={()=>void approve(k,false)}
                              className="rounded-lg bg-zinc-700 hover:bg-zinc-600 px-2.5 py-1 font-medium text-zinc-100"
                            >
                              仅观看
                            </button>}
                            <button
                              type="button"
                              onClick={() =>
                                socket?.emit('host:decide_knock', {
                                  knockId: k.knockId,
                                  approved: false,
                                })
                              }
                              aria-label="拒绝入场"
                              className="inline-flex items-center justify-center rounded-lg bg-rose-700 hover:bg-rose-600 px-2 py-1 text-white"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
  </div>;
  return (
    <>
      <header className="rp-controls" aria-label="放映厅控制">
        <div className="rp-top">
          <div className="rp-brand"><span aria-hidden="true"><i/><i/><i/></span>
            <div>{roomCode ? <InviteMenu room={roomCode} share={copyInviteLink} notify={onNotify}/> : 'SyncStage'} <small><i/>{isHost ? '房主' : '来宾'} · {e2eePassphrase ? '端到端加密' : '私人放映厅'}</small></div>
          </div>
          <div className="rp-spacer"/>
          {isHost && knocks.length>0 && <button type="button" className="rp-knock"
            onClick={()=>toggle('knocks')} aria-expanded={page==='knocks'} aria-controls="room-knock-review">
            <Bell/>有人敲门 · {knocks.length}
          </button>}
          {!noMedia && <NetworkBadge room={roomState} url={serverUrl} self={user.userId} paths={memberPaths}
            smart={!!roomCode} direct={!!preferDirect} socket={socket} publishing={isScreenSharing} sample={sampleNetwork} path={mediaPath} connected={!!voiceConnected}
            screen={watch.active && watch.mode==='video' && !isScreenSharing} relay={relayStatus}
            assisting={watch.canRelay && watch.volunteer} more={()=>toggle('advanced')}/>}
          <button type="button" onClick={copyInviteLink}
            title={e2eePassphrase
              ? `复制加密邀请链接 · E2EE ${e2eeMediaActive ? '已锁' : '待命'}${fingerprint ? ` · #${fingerprint}` : ''}`
              : '复制房间邀请链接'}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition ${
              e2eePassphrase ? 'border-emerald-600/70 bg-emerald-950/80 text-emerald-300 hover:bg-emerald-900/80'
                : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'}`}>
            {e2eePassphrase && <Lock className="w-3 h-3" />}
            <span>分享链接</span>
            <Share2 className="w-3 h-3 ml-0.5" />
          </button>
          <button type="button" aria-label="房间" title="房间、成员与个人音量" aria-expanded={page==='room'}
            onClick={()=>toggle('room')}><Users/>房间 · {members.length} 人</button>
          <button type="button" aria-label="退出放映厅" title="退出放映厅" onClick={()=>toggle('leave')}><LogOut/></button>
        </div>
        <div className="rp-bottom">
          <div className="rp-meta">
            <strong>{title}</strong>
            {isScreenSharing && viewers && <span className="rp-viewers" role="status">
              {viewers.standby ? '投屏待机 · 无人观看' : viewers.count + ' 人观看'}
            </span>}
            {watch.active && watch.canRelay && <>
              {relayStatus && <span className="rp-viewers" role="status">{relayStatus}</span>}
              <button type="button" data-volunteer aria-pressed={watch.volunteer}
                title="关闭后会将下游观众切换到其他节点或投屏者直连，不会退出房间"
                onClick={() => watch.setVolunteer(!watch.volunteer)}>
                {watch.volunteer ? '停止协助转发' : '允许协助转发'}
              </button>
            </>}
            {watch.active && roomState?.sourceMode === 'webrtc_screenshare' &&
              <div role="group" aria-label="本机观看投屏" className="rp-watch">
                {(['video','audio','off'] as const).map(mode =>
                  <button type="button" key={mode} data-watch={mode} aria-pressed={watch.mode === mode}
                    onClick={() => watch.choose(mode)}>
                    {mode === 'video' ? '观看' : mode === 'audio' ? '仅收听' : '停止观看'}
                  </button>)}
              </div>}
            {overUploadWarn && !isCloudNode && <small>上行接近上限</small>}
            {playbackIssue && <button type="button" onClick={()=>toggle('advanced')}>播放诊断</button>}
            {roomState?.secondaryStream && <button type="button" onClick={()=>toggle('quick')}>双路调整</button>}
            {captureTools}
          </div>
          <div className="rp-transport">
        {isVodOrNas && (
          <div className="flex items-center gap-2.5 w-full mt-2 pt-2 border-t border-zinc-800/70 text-xs">
            {isHost ? (
              <button
                type="button"
                onClick={() =>
                  socket?.emit('player:control', { isPlaying: !roomState?.isPlaying })
                }
                title={roomState?.isPlaying ? '暂停全员播放' : '继续全员播放'}
                className="inline-flex items-center justify-center rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 p-1.5 text-zinc-100 transition shrink-0"
              >
                {roomState?.isPlaying ? (
                  <Pause className="w-3.5 h-3.5" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
              </button>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 border border-zinc-800 px-2 py-1 text-[11px] text-zinc-400 shrink-0">
                {roomState?.isPlaying ? (
                  <>
                    <Play className="w-3 h-3 text-emerald-400" /> 播放中
                  </>
                ) : (
                  <>
                    <Pause className="w-3 h-3 text-amber-400" /> 已暂停
                  </>
                )}
              </span>
            )}

            {isHost && totalDuration > 0 && (
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => commitSeek(displayedTime - 5)}
                  title="快退 5 秒"
                  className="rounded-md bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-300 transition"
                >
                  -5s
                </button>
                <button
                  type="button"
                  onClick={() => commitSeek(displayedTime + 5)}
                  title="快进 5 秒"
                  className="rounded-md bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-300 transition"
                >
                  +5s
                </button>
              </div>
            )}

            <span className="text-[11px] font-mono text-zinc-200 tabular-nums shrink-0 min-w-[44px] text-right">
              {formatDuration(displayedTime)}
            </span>

            {totalDuration > 0 ? (
              <div
                role="slider"
                tabIndex={isHost ? 0 : -1}
                aria-label="视频播放进度"
                aria-valuemin={0}
                aria-valuemax={Math.round(totalDuration)}
                aria-valuenow={Math.round(Math.min(totalDuration, Math.max(0, displayedTime)))}
                onPointerDown={(e) => {
                  if (!isHost || e.button !== 0) return;
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  const val = calcScrubValue(e.currentTarget, e.clientX, 0, totalDuration);
                  vodDragRef.current = { active: true, value: val };
                  setSeekDraft(val);
                }}
                onPointerMove={(e) => {
                  if (!isHost || !vodDragRef.current.active) return;
                  const val = calcScrubValue(e.currentTarget, e.clientX, 0, totalDuration);
                  vodDragRef.current.value = val;
                  setSeekDraft(val);
                }}
                onPointerUp={(e) => {
                  if (!isHost || !vodDragRef.current.active) return;
                  const val = calcScrubValue(e.currentTarget, e.clientX, 0, totalDuration);
                  try {
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                      e.currentTarget.releasePointerCapture(e.pointerId);
                    }
                  } catch {}
                  commitSeek(val);
                }}
                onPointerCancel={() => {
                  if (!vodDragRef.current.active) return;
                  commitSeek(vodDragRef.current.value);
                }}
                onLostPointerCapture={() => {
                  if (!vodDragRef.current.active) return;
                  commitSeek(vodDragRef.current.value);
                }}
                onKeyDown={(e) => {
                  if (!isHost) return;
                  if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    commitSeek(displayedTime - 5);
                  } else if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    commitSeek(displayedTime + 5);
                  }
                }}
                className={`group relative flex-1 min-w-0 h-5 flex items-center select-none touch-none ${
                  isHost ? 'cursor-pointer' : 'cursor-default opacity-80'
                }`}
              >
                <div className="relative w-full h-1.5 group-hover:h-2 rounded-full bg-zinc-800 overflow-hidden transition-all">
                  <div
                    className="h-full bg-sky-500 rounded-full"
                    style={{
                      width: `${Math.min(100, Math.max(0, (displayedTime / totalDuration) * 100))}%`,
                    }}
                  />
                </div>
                {isHost && (
                  <div
                    className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white border-2 border-sky-500 shadow transition-transform group-hover:scale-110"
                    style={{
                      left: `${Math.min(100, Math.max(0, (displayedTime / totalDuration) * 100))}%`,
                    }}
                  />
                )}
              </div>
            ) : (
              <div className="flex-1 h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                <div className="h-full w-1/3 bg-sky-600/60 animate-pulse rounded-full" />
              </div>
            )}

            <span className="text-[11px] font-mono text-zinc-400 tabular-nums shrink-0 min-w-[44px]">
              {totalDuration > 0 ? formatDuration(totalDuration) : '--:--'}
            </span>
          </div>
        )}

        {isLiveDirectStream && (
          <div className="flex items-center gap-2.5 w-full mt-2 pt-2 border-t border-zinc-800/70 text-xs">
            <button
              type="button"
              onClick={onToggleLocalLivePause}
              title={liveTimeshift.localPaused ? '继续本机回播' : '暂停本机画面（不影响他人）'}
              className="inline-flex items-center justify-center rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 p-1.5 text-zinc-100 transition shrink-0"
            >
              {liveTimeshift.localPaused ? (
                <Play className="w-3.5 h-3.5 text-amber-300" />
              ) : (
                <Pause className="w-3.5 h-3.5" />
              )}
            </button>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                disabled={liveSpan < 2}
                onClick={() => onSeekLiveLocal(liveSliderVal - 10)}
                title="本机回看 10 秒"
                className="rounded-md bg-zinc-900 hover:bg-zinc-800 disabled:opacity-40 border border-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-300 transition"
              >
                -10s
              </button>
              <button
                type="button"
                disabled={liveSpan < 2}
                onClick={() => onSeekLiveLocal(liveSliderVal + 10)}
                title="本机快进 10 秒"
                className="rounded-md bg-zinc-900 hover:bg-zinc-800 disabled:opacity-40 border border-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-300 transition"
              >
                +10s
              </button>
            </div>

            {liveTimeshift.isTimeshifting ? (
              <button
                type="button"
                onClick={onJumpLiveSelf}
                title="当前正在本机回播，点击仅让自己回到实时直播"
                className="inline-flex items-center gap-1 rounded-full bg-amber-950/80 hover:bg-amber-900 border border-amber-500/70 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200 shrink-0 transition"
              >
                <span className="w-2 h-2 rounded-full bg-amber-400" />
                <span>回播 -{formatDuration(liveBehindSec)}</span>
                <span className="text-[10px] text-amber-300/80 underline ml-0.5">回实时</span>
              </button>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-950/60 border border-emerald-700/60 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300 shrink-0">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                直播
              </span>
            )}

            {liveSpan >= 1 ? (
              <div
                role="slider"
                tabIndex={0}
                aria-label="直播本机回播进度"
                aria-valuemin={Math.round(liveWindowStart)}
                aria-valuemax={Math.round(liveWindowEnd)}
                aria-valuenow={Math.round(liveSliderVal)}
                title="可自由拖动本机回看已缓存的直播画面（不影响他人）"
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  const val = calcScrubValue(e.currentTarget, e.clientX, liveWindowStart, liveWindowEnd);
                  liveDragRef.current = { active: true, value: val };
                  setLiveSeekDraft(val);
                }}
                onPointerMove={(e) => {
                  if (!liveDragRef.current.active) return;
                  const val = calcScrubValue(e.currentTarget, e.clientX, liveWindowStart, liveWindowEnd);
                  liveDragRef.current.value = val;
                  setLiveSeekDraft(val);
                }}
                onPointerUp={(e) => {
                  if (!liveDragRef.current.active) return;
                  const val = calcScrubValue(e.currentTarget, e.clientX, liveWindowStart, liveWindowEnd);
                  try {
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                      e.currentTarget.releasePointerCapture(e.pointerId);
                    }
                  } catch {}
                  commitLiveSeek(val);
                }}
                onPointerCancel={() => {
                  if (!liveDragRef.current.active) return;
                  commitLiveSeek(liveDragRef.current.value);
                }}
                onLostPointerCapture={() => {
                  if (!liveDragRef.current.active) return;
                  commitLiveSeek(liveDragRef.current.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    commitLiveSeek(liveSliderVal - 5);
                  } else if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    commitLiveSeek(liveSliderVal + 5);
                  }
                }}
                className="group relative flex-1 min-w-0 h-5 flex items-center select-none touch-none cursor-pointer"
              >
                <div className="relative w-full h-1.5 group-hover:h-2 rounded-full bg-zinc-800 overflow-hidden transition-all">
                  <div
                    className={`h-full rounded-full ${
                      liveTimeshift.isTimeshifting ? 'bg-amber-500' : 'bg-emerald-500'
                    }`}
                    style={{
                      width: `${Math.min(
                        100,
                        Math.max(0, ((liveSliderVal - liveWindowStart) / liveSpan) * 100)
                      )}%`,
                    }}
                  />
                </div>
                <div
                  className={`pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white border-2 shadow transition-transform group-hover:scale-110 ${
                    liveTimeshift.isTimeshifting ? 'border-amber-500' : 'border-emerald-500'
                  }`}
                  style={{
                    left: `${Math.min(
                      100,
                      Math.max(0, ((liveSliderVal - liveWindowStart) / liveSpan) * 100)
                    )}%`,
                  }}
                />
              </div>
            ) : (
              <div className="flex-1 flex items-center gap-2 min-w-0">
                <div className="flex-1 h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                  <div className="h-full w-full bg-emerald-500/70 rounded-full" />
                </div>
              </div>
            )}

            <span className="text-[11px] font-mono text-zinc-400 tabular-nums shrink-0">
              {liveSpan >= 2 ? `可回播 ${formatDuration(liveSpan)}` : '缓存中...'}
            </span>

            <button
              type="button"
              onClick={onSyncAllLatest}
              title="刷新并通知房间内所有人一起跳到最新实时直播画面"
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 active:scale-95 px-2.5 py-1 text-[11px] font-semibold text-white shrink-0 transition shadow"
            >
              <RefreshCw className="w-3 h-3" />
              <span>全员回实时</span>
            </button>
          </div>
        )}
          </div>
          <div className="rp-tools">
            <div className="rp-start">
              <button type="button" title={primaryMuted?'恢复影片声音':'静音影片'} aria-label={primaryMuted?'恢复影片声音':'静音影片'}
                onClick={onTogglePrimaryMute}>{primaryMuted?<VolumeX/>:<Volume2/>}</button>
              <input aria-label="本机影片音量" type="range" min={0} max={1} step={.01} value={volume.value}
                onChange={e=>volume.change(e.target.valueAsNumber)}/>
              {isHost && <button type="button" className={!playing?'rp-primary':''} aria-label="选流与影库" title="选流与影库"
                onClick={()=>{nav.close();openMediaDialog()}}><Clapperboard/><span>选流</span></button>}
              {canShare && <button type="button" aria-label={isScreenSharing?'投屏导播':'投屏'}
                title={isScreenSharing ? '投屏导播 · '+(screenCaptureInfo?.height||1080)+'p'+(screenCaptureInfo?.fps||60)+' '+(screenCaptureInfo?.codec||'') : '投屏'}
                aria-pressed={isScreenSharing} onClick={()=>{nav.close();onOpenScreenShareModal()}}>
                <MonitorUp/><span>{isScreenSharing?'投屏中':'投屏'}</span></button>}
              {!isHost && <ViewerLoginButton onNotify={onNotify} manage={()=>nav.settings('accounts')}
                platform={viewerPlatform && viewerPlatform!=='direct' ? viewerPlatform : 'bilibili'}/>}
            </div>
            <div className="rp-end">
              {!noMedia && <div className="rp-mic">
                <button type="button" aria-label={micLabel} title={micLabel} aria-pressed={!!voiceConnected && (mic.active || (!mic.ptt && mic.armed && !mic.deafened))}
                  onClick={()=>mic.deafened ? mic.resume() : !voiceConnected || mic.ptt ? toggle('voice') : mic.toggle()}>
                  {voiceConnected && (mic.active || (mic.armed && !mic.deafened)) ? <Mic/> : <MicOff/>}<span>{micLabel}</span>
                </button>
                <button type="button" aria-label="语音通话" title="语音通话与喊话" aria-expanded={page==='voice'}
                  onClick={()=>toggle('voice')}><ChevronUp/></button>
              </div>}
              <button type="button" aria-label="聊天" title="聊天与弹幕" aria-expanded={page==='chat'} onClick={()=>toggle('chat')}><MessageCircle/><span>聊天</span></button>
              <button type="button" aria-label="道具" title="道具与音效" aria-expanded={page==='sfx'} onClick={()=>toggle('sfx')}><Smile/><span>道具</span></button>
              <button type="button" aria-label="快捷调整" title="视角、画质、音量、灯光" aria-expanded={page==='quick'} onClick={()=>toggle('quick')}><SlidersHorizontal/><span>快捷调整</span></button>
              <button type="button" aria-label="设置" title="个人设置" aria-haspopup="dialog" onClick={()=>nav.settings()}><Settings2/><span>设置</span></button>
              <button type="button" aria-label={isFullscreen?'退出全屏':'全屏'} title="全屏 · Shift + F" onClick={onToggleFullscreen}>{isFullscreen?<Minimize/>:<Maximize/>}</button>
            </div>
          </div>
        </div>
      </header>
      <RoomPanels nav={nav} actions={actions} host={isHost} cameraMode={cameraMode} changeCamera={onChangeCameraMode}
        houseLightsOn={houseLightsOn} onToggleHouseLights={onToggleHouseLights} onLeaveRoom={onLeaveRoom}
        quality={quality} diagnostics={diagnostics} review={review} knockCount={knocks.length}>
        {children}
      </RoomPanels>

      {/* Fy1Sync 风格多源选流与本地/NAS 影库弹窗 */}
      {showMediaModal && (
        <dialog ref={mediaDialog} aria-label="选流与影库" onClose={() => {setPrimaryCookie(''); setShowMediaModal(false)}}
          className="m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-2xl flex-col gap-3 rounded-2xl border border-zinc-700 bg-zinc-900 p-3 text-zinc-100 shadow-2xl backdrop:bg-black/80 open:flex sm:p-5">
            <div className="flex shrink-0 items-center justify-between gap-2">
              <div className="flex min-w-0 gap-1 rounded-xl bg-zinc-950 p-1">
                <button
                  type="button"
                  onClick={() => setModalTab('external')}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    modalTab === 'external' ? 'bg-sky-600 text-white' : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  <Radio className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{e2eePassphrase ? '🔒 多平台加密选流' : '多平台选流与双源对齐'}</span>
                  <span className="sm:hidden">{e2eePassphrase ? '加密选流' : '选流'}</span>
                </button>
                {!isCloudNode && (
                  <button
                    type="button"
                    onClick={() => {
                      setModalTab('nas');
                      loadNasDir(nasPath);
                    }}
                    className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      modalTab === 'nas' ? 'bg-amber-600 text-white' : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    <HardDrive className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">本地 / NAS 影库</span>
                    <span className="sm:hidden">影库</span>
                  </button>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {canStopPlayback && (
                  <button type="button" onClick={stopPlayback} disabled={applyingMedia}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-700 px-3 py-2 text-xs font-semibold text-white hover:bg-rose-600 disabled:opacity-50">
                    <Square className="w-3.5 h-3.5 fill-current" /> 停止播放
                  </button>
                )}
                <button type="button" onClick={() => setShowMediaModal(false)} aria-label="关闭选流"
                  className="text-zinc-400 hover:text-white">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {modalTab === 'external' ? (
              <form onSubmit={applyExternalStream} className="flex min-h-0 flex-col gap-3">
                <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain pr-1 [overflow-wrap:anywhere]">
                {e2eePassphrase && (
                  <div className="rounded-lg bg-emerald-950/40 border border-emerald-800/60 px-3 py-2 text-[11px] text-emerald-200">
                    🔒 零知识保护已生效：直播间解析在本地桌面端完成，最终流地址与解说源在本地 AES-256-GCM 加密后同步，云服务器 100% 不可见。
                  </div>
                )}

                <LiveDiscovery onImport={importChannel} busy={importing || resolvingPrimary || resolvingSec || applyingMedia} />
                <fieldset className="min-w-0 space-y-3" disabled={importing}>
                <PlatformLoginBar preferredPlatform={loginPlatform} manage={()=>nav.settings('accounts')} onChange={platform => {
                  // Refresh only resolved draft sources. Never submit a changed URL or
                  // replace a manually entered one-shot cookie without user action.
                  if (primaryResolved?.platformKey === platform && !resolvingPrimary && !primaryCookie.trim()
                    && primaryResolved.originalUrl === formatRoomInput(primaryInputUrl, primaryPlatform, true))
                    void handleResolvePrimary();
                  if (secResolved?.platformKey === platform && !resolvingSec
                    && secResolved.originalUrl === formatRoomInput(secInputUrl, secondaryPlatform, true))
                    void handleResolveSecondary();
                }} />

                {/* 主画面：多平台直播间智能解析 */}
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-sky-300">
                      1. 主画面源（支持直接粘贴 B站/斗鱼/虎牙/抖音/Twitch/YouTube 直播间或直链）
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <PlatformSelector value={primaryPlatform} onChange={(value) => {
                      setPrimaryPlatform(value);
                      setLoginPlatform(value);
                    }} />
                    <input
                      type="text"
                      value={primaryInputUrl}
                      onChange={(e) => {
                        setPrimaryInputUrl(e.target.value);
                        setLoginPlatform(platformFromRoomUrl(e.target.value)??primaryPlatform);
                        if (/\.(m3u8|flv|ts|mp4|webm)(\?|$)/i.test(e.target.value)) {
                          setStreamUrl(e.target.value);
                          setPrimaryAudioUrl('');
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing && primaryInputUrl.trim() && !resolvingPrimary) {
                          e.preventDefault();
                          void handleResolvePrimary();
                        }
                      }}
                      placeholder="房间 ID、https://live.bilibili.com/6 或直链"
                      className="min-w-0 flex-1 basis-28 rounded-lg bg-zinc-900 border border-zinc-700 px-3 py-1.5 text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={resolvingPrimary || !primaryInputUrl.trim()}
                      onClick={handleResolvePrimary}
                      className="inline-flex items-center gap-1 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 px-3 py-1.5 text-xs font-semibold text-white shrink-0"
                    >
                      {resolvingPrimary ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Search className="w-3.5 h-3.5" />
                      )}
                      智能解析
                    </button>
                  </div>

                  {primaryResolved && primaryResolved.options.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex items-center justify-between text-[11px] text-zinc-400">
                        <span>
                          已识别：<strong className="text-emerald-300">{primaryResolved.platform}</strong> ·{' '}
                          {primaryResolved.title}
                        </span>
                        <span>选择清晰度 / CDN 线路：</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                        {primaryResolved.options.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setStreamUrl(opt.url);
                              setPrimaryAudioUrl(opt.audioUrl || '');
                              setReferer(opt.referer || primaryResolved.referer || '');
                            }}
                            className={`rounded-md px-2 py-1 text-[10px] border transition ${
                              streamUrl === opt.url
                                ? 'border-sky-400 bg-sky-600/30 text-white font-medium'
                                : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-600'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-3">
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] text-zinc-400 mb-0.5">当前选用流直链</label>
                      <input
                        type="text"
                        required
                        value={streamUrl}
                        onChange={(e) => {
                          setStreamUrl(e.target.value);
                          setPrimaryAudioUrl('');
                        }}
                        placeholder="解析后自动填入，或手动粘贴 .m3u8 / .flv / .mp4"
                        className="w-full rounded-lg bg-zinc-900 border border-zinc-700 px-2.5 py-1 text-[11px] text-zinc-200"
                      />
                      {primaryAudioUrl && (
                        <p className="text-[10px] text-emerald-400 mt-0.5">
                          🔊 已自动配对独立高清音轨（音画双轨同步播放）
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-0.5">同步类型</label>
                      <select
                        value={streamMode}
                        onChange={(e) => setStreamMode(e.target.value as StreamMode)}
                        className="w-full rounded-lg bg-zinc-900 border border-zinc-700 px-2 py-1 text-[11px] text-white"
                      >
                        <option value="live">实时直播 (Live)</option>
                        <option value="vod">网络点播 (VOD)</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-3">
                    <div>
                      <label className="block text-zinc-400 mb-0.5">节目标题</label>
                      <input
                        type="text"
                        value={streamTitle}
                        onChange={(e) => setStreamTitle(e.target.value)}
                        placeholder="例如：Major 决赛"
                        className="w-full rounded-lg bg-zinc-900 border border-zinc-700 px-2 py-1 text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-zinc-400 mb-0.5">防盗链 Referer (自动)</label>
                      <input
                        type="text"
                        value={referer}
                        onChange={(e) => setReferer(e.target.value)}
                        placeholder="留空则不注入"
                        className="w-full rounded-lg bg-zinc-900 border border-zinc-700 px-2 py-1 text-white"
                      />
                    </div>
                    {window.syncstageDesktop?.resolveStreamLocal && <div>
                      <label className="block text-zinc-400 mb-0.5">
                        临时 Cookie（仅本机）
                      </label>
                      <input
                        type="password"
                        value={primaryCookie}
                        onChange={(e) => setPrimaryCookie(e.target.value)}
                        placeholder="留空使用平台账号" autoComplete="off"
                        className="w-full rounded-lg bg-zinc-900 border border-zinc-700 px-2 py-1 text-white"
                      />
                    </div>}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
                    <div className="flex flex-wrap items-center gap-2 text-zinc-400">
                      <span>防剧透缓冲延迟 ({targetLatency}s):</span>
                      <input
                        type="range"
                        min={3}
                        max={25}
                        value={targetLatency}
                        onChange={(e) => setTargetLatency(Number(e.target.value))}
                        className="w-28"
                      />
                    </div>
                    {!isCloudNode && !e2eePassphrase && (
                      <label className="inline-flex items-center gap-1.5 text-emerald-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={useLocalProxy}
                          onChange={(e) => setUseLocalProxy(e.target.checked)}
                        />
                        🛡️ 经本机防盗链代理转发（解决浏览器跨域/403）
                      </label>
                    )}
                  </div>
                </div>

                {/* 副路解说源 + 偏移对时 + 主播摄像头小窗 (Fy1Sync 核心能力) */}
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 space-y-2">
                  <span className="text-xs font-semibold text-amber-300 block">
                    2. 可选副路解说 / 主播视角（支持独立解析 + 自动/手动对时 + 主播摄像头裁剪小窗）
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    <PlatformSelector value={secondaryPlatform} onChange={(value) => {
                      setSecondaryPlatform(value);
                      setLoginPlatform(value);
                    }} />
                    <input
                      type="text"
                      value={secInputUrl}
                      onChange={(e) => {
                        setSecInputUrl(e.target.value);
                        setLoginPlatform(platformFromRoomUrl(e.target.value)??secondaryPlatform);
                        if (!e.target.value.trim() || /\.(m3u8|flv|ts|mp4|mp3)(\?|$)/i.test(e.target.value)) {
                          setSecUrl(e.target.value);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing && secInputUrl.trim() && !resolvingSec) {
                          e.preventDefault();
                          void handleResolveSecondary();
                        }
                      }}
                      placeholder="链接或房间 ID，留空关闭副路"
                      className="min-w-0 flex-1 basis-28 rounded-lg bg-zinc-900 border border-zinc-700 px-3 py-1.5 text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={resolvingSec || !secInputUrl.trim()}
                      onClick={handleResolveSecondary}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 px-3 py-1.5 text-xs font-semibold text-white shrink-0"
                    >
                      {resolvingSec ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Search className="w-3.5 h-3.5" />
                      )}
                      解析解说源
                    </button>
                  </div>

                  {secResolved && secResolved.options.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 max-h-20 overflow-y-auto">
                      {secResolved.options.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setSecUrl(opt.url);
                            setSecReferer(opt.referer || secResolved.referer || '');
                          }}
                          className={`rounded-md px-2 py-0.5 text-[10px] border transition ${
                            secUrl === opt.url
                              ? 'border-amber-400 bg-amber-600/30 text-white font-medium'
                              : 'border-zinc-800 bg-zinc-900 text-zinc-300'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}

                  {secUrl.trim() && (
                    <div className="space-y-2 pt-1 border-t border-zinc-800/80">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-zinc-400">解说延迟偏移:</span>
                          {[-5, -0.5, 0.5, 5].map((d) => (
                            <button
                              key={d}
                              type="button"
                              onClick={() => setSecOffset((v) => Number((v + d).toFixed(2)))}
                              className="rounded bg-zinc-800 hover:bg-zinc-700 px-1.5 py-0.5 text-zinc-200"
                            >
                              {d > 0 ? `+${d}s` : `${d}s`}
                            </button>
                          ))}
                          <input
                            type="number"
                            step="any"
                            min={-90}
                            max={90}
                            value={secOffset}
                            onChange={(e) => {
                              const parsed = Number(e.target.value);
                              if (Number.isFinite(parsed)) {
                                setSecOffset(Math.max(-90, Math.min(90, parsed)));
                              }
                            }}
                            className="w-16 rounded bg-zinc-900 border border-zinc-700 px-1.5 py-0.5 text-white font-mono"
                          />
                        </div>

                        <label className="inline-flex items-center gap-1.5 text-amber-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={secPip.enabled}
                            onChange={(e) => setSecPip((p) => ({ ...p, enabled: e.target.checked }))}
                          />
                          <PictureInPicture2 className="w-3.5 h-3.5" />
                          显示副画面 / 主播摄像头小窗
                        </label>
                      </div>

                      {secPip.enabled && (
                        <div className="rounded-lg bg-zinc-900/80 border border-zinc-800 p-2.5 space-y-2 text-[10px]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="text-zinc-400">快速框选:</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setSecPip((p) => ({
                                    ...p,
                                    cropTop: 0,
                                    cropBottom: 0,
                                    cropLeft: 0,
                                    cropRight: 0,
                                  }))
                                }
                                className="rounded bg-zinc-800 hover:bg-zinc-700 px-1.5 py-0.5 text-zinc-200"
                              >
                                完整副画面
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setSecPip((p) => ({
                                    ...p,
                                    cropTop: 0.65,
                                    cropBottom: 0,
                                    cropLeft: 0.72,
                                    cropRight: 0,
                                  }))
                                }
                                className="rounded bg-zinc-800 hover:bg-zinc-700 px-1.5 py-0.5 text-zinc-200"
                              >
                                右下角摄像头
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setSecPip((p) => ({
                                    ...p,
                                    cropTop: 0.65,
                                    cropBottom: 0,
                                    cropLeft: 0,
                                    cropRight: 0.72,
                                  }))
                                }
                                className="rounded bg-zinc-800 hover:bg-zinc-700 px-1.5 py-0.5 text-zinc-200"
                              >
                                左下角摄像头
                              </button>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <span className="text-zinc-400">角落:</span>
                              <select
                                value={secPip.corner}
                                onChange={(e) =>
                                  setSecPip((p) => ({
                                    ...p,
                                    corner: e.target.value as SecondaryPipConfig['corner'],
                                  }))
                                }
                                className="rounded bg-zinc-950 border border-zinc-700 px-1.5 py-0.5 text-white"
                              >
                                <option value="br">右下角</option>
                                <option value="bl">左下角</option>
                                <option value="tr">右上角</option>
                                <option value="tl">左上角</option>
                              </select>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2 text-zinc-400 sm:grid-cols-4">
                            <label>
                              裁上 ({Math.round(secPip.cropTop * 100)}%)
                              <input
                                type="range"
                                min={0}
                                max={80}
                                value={Math.round(secPip.cropTop * 100)}
                                onChange={(e) =>
                                  setSecPip((p) => ({ ...p, cropTop: Number(e.target.value) / 100 }))
                                }
                                className="w-full"
                              />
                            </label>
                            <label>
                              裁下 ({Math.round(secPip.cropBottom * 100)}%)
                              <input
                                type="range"
                                min={0}
                                max={80}
                                value={Math.round(secPip.cropBottom * 100)}
                                onChange={(e) =>
                                  setSecPip((p) => ({
                                    ...p,
                                    cropBottom: Number(e.target.value) / 100,
                                  }))
                                }
                                className="w-full"
                              />
                            </label>
                            <label>
                              裁左 ({Math.round(secPip.cropLeft * 100)}%)
                              <input
                                type="range"
                                min={0}
                                max={80}
                                value={Math.round(secPip.cropLeft * 100)}
                                onChange={(e) =>
                                  setSecPip((p) => ({ ...p, cropLeft: Number(e.target.value) / 100 }))
                                }
                                className="w-full"
                              />
                            </label>
                            <label>
                              裁右 ({Math.round(secPip.cropRight * 100)}%)
                              <input
                                type="range"
                                min={0}
                                max={80}
                                value={Math.round(secPip.cropRight * 100)}
                                onChange={(e) =>
                                  setSecPip((p) => ({
                                    ...p,
                                    cropRight: Number(e.target.value) / 100,
                                  }))
                                }
                                className="w-full"
                              />
                            </label>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                </fieldset>
                {resolveError && (
                  <div className="rounded-lg bg-rose-950/70 border border-rose-800 px-3 py-2 text-xs text-rose-200">
                    {resolveError}
                    <PlaybackTools source={roomState?.sourceMode} drift={driftMs} connected={voiceConnected}
                      error={resolveError} label="反馈此问题" />
                  </div>
                )}

                </div>
                <div className="flex shrink-0 items-center justify-between gap-2 border-t border-zinc-800 pt-2">
                  <button
                    type="button"
                    onClick={() =>
                      socket?.emit('player:control', { curtainOpen: !roomState?.curtainOpen })
                    }
                    className="rounded-lg bg-zinc-800 hover:bg-zinc-700 px-3 py-2 text-xs text-zinc-200"
                  >
                    {roomState?.curtainOpen ? '拉上影院幕布' : '拉开影院幕布'}
                  </button>
                  <button
                    type="submit"
                    disabled={applyingMedia || importing || resolvingPrimary || resolvingSec}
                    className="rounded-xl bg-sky-600 hover:bg-sky-500 px-5 py-2 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    {e2eePassphrase ? '全员加密切换并同步' : '全员切换并开始同步放映'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain text-xs">
                <div className="flex items-center justify-between rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-1.5">
                  <span className="text-zinc-400 truncate">目录: /nas/{nasPath || ''}</span>
                  {nasPath && (
                    <button
                      type="button"
                      onClick={() => {
                        const parent = nasPath.includes('/')
                          ? nasPath.slice(0, nasPath.lastIndexOf('/'))
                          : '';
                        loadNasDir(parent);
                      }}
                      className="inline-flex items-center gap-1 text-amber-400 hover:text-amber-300"
                    >
                      <ArrowUpLeft className="w-3.5 h-3.5" /> 返回上级
                    </button>
                  )}
                </div>

                <div className="max-h-52 overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-950/70 divide-y divide-zinc-800/70">
                  {nasLoading ? (
                    <p className="py-8 text-center text-zinc-500">正在读取本地 / NAS 影库目录...</p>
                  ) : nasItems.length === 0 ? (
                    <p className="py-8 text-center text-zinc-500">
                      当前电影库目录为空（可在登录页本机开服面板点「更换目录」选择电脑电影文件夹）
                    </p>
                  ) : (
                    nasItems.map((item) => (
                      <button
                        key={item.relPath}
                        type="button"
                        onClick={() => handleClickNasItem(item)}
                        className={`w-full flex items-center justify-between px-3 py-2 text-left hover:bg-zinc-800/70 transition ${
                          probedInfo?.relPath === item.relPath ? 'bg-amber-600/20' : ''
                        }`}
                      >
                        <span className="flex items-center gap-2 truncate text-zinc-200">
                          {item.isDir ? (
                            <Folder className="w-4 h-4 text-amber-400 shrink-0" />
                          ) : (
                            <Film className="w-4 h-4 text-sky-400 shrink-0" />
                          )}
                          <span className="truncate">{item.name}</span>
                          {item.hasExternalSub && (
                            <span className="rounded bg-emerald-900/60 px-1.5 py-0.5 text-[10px] text-emerald-300">
                              外挂字幕
                            </span>
                          )}
                        </span>
                        {!item.isDir && (
                          <span className="text-[11px] text-zinc-500 shrink-0 ml-2">
                            {formatSize(item.sizeBytes)}
                          </span>
                        )}
                      </button>
                    ))
                  )}
                </div>

                {probedInfo && (
                  <div className="rounded-xl border border-amber-700/60 bg-amber-950/20 p-3 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-amber-200 truncate">
                        已选：{probedInfo.filename}
                      </span>
                      <span className="text-[11px] text-zinc-400">
                        {formatDuration(probedInfo.durationSec)} · {probedInfo.videoCodec.toUpperCase()}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">
                          外网省流防 PCDN 档位（内网始终原画）
                        </label>
                        <select
                          value={selectedWanProfile}
                          onChange={(e) => setSelectedWanProfile(e.target.value as NasWanProfile)}
                          className="w-full rounded-lg bg-zinc-950 border border-zinc-700 px-2 py-1.5 text-white"
                        >
                          <option value="wan_4m">🛡️ 4 Mbps 1080p (推荐 2~4 外网好友)</option>
                          <option value="wan_8m">✨ 8 Mbps 1080p (1~2 外网好友)</option>
                          <option value="wan_2m">🍃 2.5 Mbps 720p (多人极省上行)</option>
                          <option value="original">🔥 原盘直出 (纯局域网观影)</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">音轨选择</label>
                        <select
                          value={selectedAudioTrack}
                          onChange={(e) => setSelectedAudioTrack(Number(e.target.value))}
                          className="w-full rounded-lg bg-zinc-950 border border-zinc-700 px-2 py-1.5 text-white"
                        >
                          {probedInfo.audioTracks.length === 0 ? (
                            <option value={0}>默认音轨</option>
                          ) : (
                            probedInfo.audioTracks.map((a) => (
                              <option key={a.index} value={a.index}>
                                音轨 #{a.index + 1} ({a.codec.toUpperCase()})
                              </option>
                            ))
                          )}
                        </select>
                      </div>
                    </div>

                    <div className="flex items-center justify-end pt-1">
                      <button
                        type="button"
                        disabled={nasStarting}
                        onClick={handleStartNasMovie}
                        className="rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 px-5 py-2 text-xs font-semibold text-white"
                      >
                        {nasStarting ? '正在启动放映...' : '全员同步放映此影片'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
        </dialog>
      )}
    </>
  );
};
