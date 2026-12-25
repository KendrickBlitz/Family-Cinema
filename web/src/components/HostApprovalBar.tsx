import {DeckSelect,DeckRange,DeckTabs} from './MediaDeck';
import {QuickPicture} from './PicturePanel';
import {SourceShelf,rememberSource,type SavedSource} from './SourceShelf';
import type {NoticeOptions} from '../utils/cinemaNotices';
import { InviteMenu, KnockHint, NetworkBadge, type Sample } from './RoomShortcuts';
import {RoomSocial} from './FriendsCenter';
import {canUseFriends,type InvitationIntent} from '../hooks/useCinemaFriends';
import type {AccountModel} from '../hooks/useCinemaAccount';
import { roomInviteLink, sealKnock } from '../utils/roomInvite';
import { stopShareKey } from '../utils/mediaPrivacy';
import type { MediaPath } from '../utils/pairMedia';
import { WatchChoices, type ScreenWatch, type Receiver } from './ScreenReceiver';
import { RoomPanels, PanelChoice, VolumeRail, type RoomActions, type RoomNavigation } from './RoomPanels';
import {PlaybackRail,formatDuration} from './PlaybackRail';
import { Mic, MicOff, Headphones, Lightbulb, LightbulbOff, View, MessageCircle, ChevronUp, Clapperboard, Maximize, Minimize } from 'lucide-react';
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
  Ellipsis,
  Folder,
  Film,
  ArrowUpLeft,
  Activity,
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
import { currentStreamOption, formatRoomInput, platformFromRoomUrl, SelectionRequests, streamIdentity, unwrapProxyUrl, wrapProxyUrl } from '../utils/streamSelection';
import type { ResolvedStreams } from '../hooks/useRoomStreamSelection';
import { PlaybackTools } from './PlaybackTools';
import { LiveDiscovery } from './LiveDiscovery';
import type { Channel } from '../utils/liveDiscovery';

interface HostApprovalBarProps {
  screenControls:React.RefObject<HTMLDivElement>;
  account:AccountModel;
  inviteStage?:string;
  onSwitch:(intent:InvitationIntent)=>void;
  captureTools?: React.ReactNode;
  serverUrl: string;
  roomCode?: string;
  noMedia?: boolean;
  token: string;
  e2eePassphrase: string;
  e2eeMediaActive: boolean;
  mediaBlocked?: boolean;
  globalStop?: boolean;
  user: AuthUser;
  socket: Socket | null;
  roomState: RoomStateSnapshot | null;
  knocks: KnockRequestItem[];
  noticeOptions:NoticeOptions;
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
  watch: ScreenWatch;
  receiverVideo: Receiver['video'];
  receiverSurface: Receiver['decoded'];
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

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export const HostApprovalBar: React.FC<HostApprovalBarProps> = ({
  captureTools,screenControls,
  serverUrl,
  roomCode, noMedia, account, inviteStage, onSwitch,
  token,
  e2eePassphrase,
  e2eeMediaActive,
  mediaBlocked,
  globalStop,
  user,
  socket,
  roomState,
  knocks,noticeOptions,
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
  watch, receiverVideo, receiverSurface, viewers, relayStatus, memberPaths, preferDirect, sampleNetwork, mediaPath, isScreenSharing,
  screenCaptureInfo,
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
  const mediaOpen=nav.page==='media'&&user.role==='host';
  const mediaSession=useRef(0);
  const [history,setHistory]=useState<SavedSource[]>([]);
  const [nasError,setNasError]=useState('');
  const [probing,setProbing]=useState('');
  const [tab,setTab]=useState<'main'|'live'|'nas'|'second'|'history'>('main');
  const [requests] = useState(() => new SelectionRequests());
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
  const [moreOpen,setMoreOpen]=useState(false);
  useEffect(()=>{
    if(!moreOpen)return;
    function dismiss(e:PointerEvent){
      if(e.button===0&&screenControls.current?.closest('[data-free-look]'))return;
      if(e.target instanceof Node&&!screenControls.current?.contains(e.target))setMoreOpen(false);
    }
    function escape(e:KeyboardEvent){
      if(e.key==='Escape'&&!e.defaultPrevented&&!document.querySelector('dialog[open]')){
        setMoreOpen(false);
        screenControls.current?.querySelector<HTMLButtonElement>('.sc-more')?.focus();
      }
    }
    const rail=screenControls.current;
    const observer=new MutationObserver(()=>{
      if(rail?.closest('[data-free-look]')&&(rail.inert||rail.dataset.gaze!=='true'))setMoreOpen(false);
    });
    if(rail)observer.observe(rail,{attributes:true,attributeFilter:['inert','data-gaze']});
    document.addEventListener('pointerdown',dismiss,true);
    document.addEventListener('keydown',escape);
    return ()=>{
      observer.disconnect();
      document.removeEventListener('pointerdown',dismiss,true);
      document.removeEventListener('keydown',escape);
    };
  },[moreOpen,screenControls]);
  const [pendingSeek, setPendingSeek] = useState<{ target: number; until: number } | null>(null);
  useEffect(()=>{
    setPendingSeek(null);setMoreOpen(false);
  },[roomState?.streamUrl,roomState?.sourceMode,roomState?.mode,roomState?.nasMovie?.ticket]);

  React.useLayoutEffect(()=>{
    setHistory([]);
  },[serverUrl,token,user.role]);

  useEffect(() => {
    if (!e2eePassphrase) {
      setFingerprint('');
      return;
    }
    computeE2eeFingerprint(e2eePassphrase).then(setFingerprint);
  }, [e2eePassphrase]);



  const copyInviteLink = async () => {
    let base = serverUrl;
    if (roomCode) {
      try {
        await navigator.clipboard.writeText(roomInviteLink(serverUrl,roomCode));
        onNotify('已复制邀请链接 · 需房主批准');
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
    const current = requests.begin('primary');
    setResolveError(null);
    setResolvingPrimary(true);
    try {
      const res = await resolvePlatformUrl(primaryInputUrl || streamUrl, primaryPlatform, primaryCookie.trim() || undefined);
      if (!current()) return;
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
      if (current()) setResolveError(err instanceof Error ? err.message : '解析主源失败');
    } finally {
      if (current()) setResolvingPrimary(false);
    }
  };

  const handleResolveSecondary = async () => {
    const current = requests.begin('secondary');
    setResolveError(null);
    setResolvingSec(true);
    try {
      const res = await resolvePlatformUrl(secInputUrl || secUrl, secondaryPlatform);
      if (!current()) return;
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
      if (current()) setResolveError(err instanceof Error ? err.message : '解析副路解说源失败');
    } finally {
      if (current()) setResolvingSec(false);
    }
  };

  const importId = useRef(0);
  React.useLayoutEffect(()=>{
    if(!mediaOpen)return;
    return ()=>{
      mediaSession.current++;
      requests.reset();
      ++importId.current;
      setPrimaryCookie('');
    };
  },[requests,mediaOpen,serverUrl,token]);
  const [importing, setImporting] = useState(false);
  const importChannel = async (choice: Channel, slot: 'primary' | 'secondary') => {
    const id = ++importId.current;
    setImporting(true);
    setResolveError(null);
    try {
      // Resolve locally with this platform's own credentials. Commit the draft only on success.
      const res = await resolvePlatformUrl(choice.url, choice.platform);
      if (id !== importId.current) throw Error('选流已关闭');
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
      setTab(slot==='primary'?'main':'second');
      return title;
    } finally {
      if (id === importId.current) setImporting(false);
    }
  };

  const loadNasDir = async (subpath: string) => {
    if (nasStarting) return;
    const current = requests.begin('nas');
    setNasLoading(true);
    setNasError('');setProbing('');setNasItems([]);
    setProbedInfo(null);
    try {
      const resp = await fetch(
        `${serverUrl}/api/nas/browse?subpath=${encodeURIComponent(subpath)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await resp.json().catch(() => null);
      if (!current()) return;
      if (resp.ok && data) {
        setNasPath(data.currentPath || '');
        setNasItems(data.items || []);
      } else {
        setNasError(data?.error || '读取电影库目录失败');
      }
    } catch {
      if (current()) setNasError('读取电影库目录失败，请检查网络连接');
    } finally {
      if (current()) setNasLoading(false);
    }
  };

  const handleClickNasItem = async (item: NasEntryItem) => {
    if (nasStarting) return;
    if (item.isDir) {
      await loadNasDir(item.relPath);
      return;
    }
    const current = requests.begin('nas');
    setProbedInfo(null);
    setNasError('');setProbing(item.relPath);
    try {
      const resp = await fetch(
        `${serverUrl}/api/nas/probe?relPath=${encodeURIComponent(item.relPath)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (resp.ok) {
        const info = (await resp.json()) as ProbedMediaInfo;
        if (!current()) return;
        setProbedInfo(info);
        setSelectedAudioTrack(0);
      } else {
        const data = await resp.json().catch(() => null);
        if (current()) setNasError(data?.error || '读取影片信息失败');
      }
    } catch {
      if (current()) setNasError('读取影片信息失败，请检查网络连接');
    }finally{
      if(current())setProbing('');
    }
  };

  const handleStartNasMovie = async () => {
    if (!probedInfo || nasStarting) return;
    const current = requests.begin('nas');
    setNasStarting(true);
    setNasError('');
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
      if (!current()) return;
      if (resp.ok) {
        nav.close();
      } else {
        const data = await resp.json().catch(() => null);
        if (current()) setNasError(data?.error || '启动本地影片放映失败');
      }
    } catch {
      if (current()) setNasError('启动本地影片放映失败，请检查网络连接');
    } finally {
      setNasStarting(false);
    }
  };

  const openMedia = () => {
    requests.reset();
    setResolvingPrimary(false);
    setResolvingSec(false);
    setNasLoading(false);
    setProbedInfo(null);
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
      setTab('nas');
      loadNasDir(nasPath);
    } else {
      setTab('main');
    }
    nav.push('media');
  };

  const applyExternalStream = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!mediaOpen || !streamUrl.trim() || (secInputUrl.trim()&&!secUrl.trim()) || applyingMedia || importing || resolvingPrimary || resolvingSec) return;
    const session=mediaSession.current;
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
        if(session!==mediaSession.current)return;
        const original=primary?primaryResolved?.originalUrl:undefined;
        setHistory(prev=>rememberSource(prev,{url:original||streamUrl,mode:streamMode,
          title:streamTitle,platform:original?primaryPlatform:'',direct:!original,pinned:false}));
        setPrimaryCookie('');
        nav.close();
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
    const session=mediaSession.current;
    setApplyingMedia(true);
    try {
      if (await onStopPlayback()) {
        onNotify('已停止全员播放');
        if(session===mediaSession.current)nav.close();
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
  const duration=roomState?.nasMovie?.durationSec||mediaDuration;
  const totalDuration=Number.isFinite(duration)&&duration>0?duration:0;
  // 乐观保持刚提交的跳转目标，直到播放器实际追上或超时（避免点击/松手瞬间滑块弹回旧位置）
  const effectivePendingSeek =
    pendingSeek &&
    Date.now() < pendingSeek.until &&
    Math.abs(currentMediaTime - pendingSeek.target) > 1.2
      ? pendingSeek.target
      : null;
  const displayedTime = effectivePendingSeek ?? currentMediaTime;
  const commitSeek = (val: number) => {
    const clamped = Math.max(0, totalDuration > 0 ? Math.min(totalDuration, val) : val);
    if(!isHost||!isVodOrNas)return;
    setPendingSeek({ target: clamped, until: Date.now() + 900 });
    socket?.emit('player:control', {
      mediaTime: clamped,
      isPlaying: roomState?.isPlaying ?? true,
    });
  };
  const liveWindowStart = liveTimeshift.windowStart;
  const liveWindowEnd = liveTimeshift.windowEnd;
  const liveSpan = Math.max(0, liveWindowEnd - liveWindowStart);
  const liveSliderVal = Math.max(liveWindowStart, Math.min(liveWindowEnd, liveTimeshift.currentTime));
  const liveBehindSec =
    liveSpan > 0 ? Math.max(0, liveWindowEnd - liveSliderVal) : liveTimeshift.behindLiveSec;
  const commitLiveSeek = (val: number) => {
    if(!isLiveDirectStream)return;
    onSeekLiveLocal(val);
  };

  const {page, toggle} = nav;
  const {mic, volume} = actions;
  const micLabel = mic.deafened ? '恢复通话' : !voiceConnected ? mic.armed&&!mic.ptt?'关麦':'语音未连接' : mic.muted&&!mic.armed?'增益静音':mic.ptt ? '按住 '+mic.key+' 说话' :
    mic.armed || mic.active ? '关麦' : '开麦';
  const playing = isVodOrNas || isLiveDirectStream || roomState?.sourceMode === 'webrtc_screenshare';
  const title = roomState?.sourceMode === 'webrtc_screenshare' ? (roomState.screenSharerName || '成员')+' 的投屏'
    : playing ? roomState?.streamTitle || (isLiveDirectStream ? '直播' : '正在放映')
    : roomState?.encryptedMediaEnvelope ? '加密片源不可用，请检查入场暗语' : '等待放映';
  const receiver:Receiver|undefined = watch.active && !isScreenSharing && !noMedia &&
    roomState?.sourceMode==='webrtc_screenshare' && roomState.screenSharerIdentity &&
    roomState.screenSharerIdentity!==user.userId ? {
      owner:roomState.screenSharerIdentity, name:roomState.screenSharerName||'成员',
      watch, relayStatus, video:receiverVideo, decoded:receiverSurface,
      muted:primaryMuted, toggleMute:onTogglePrimaryMute,
    } : undefined;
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
              <PanelChoice key={slot} label={label} value={selected?.id||''} change={id=>onSwitchQuality(slot,id)}
                options={[
                  ...(!isHost?[{value:'',label:'房主线路'}]:[]),
                  ...result.options.map(option=>({
                    value:option.id,label:option.lineName&&!option.label.includes(option.lineName)
                      ?option.label+' · '+option.lineName:option.label
                  }))
                ]}/>
            );
          })}
          {roomState?.sourceMode === 'direct_stream' && roomState.secondaryStream?.streamUrl && (
            <div className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px]">
              <PanelChoice label="多屏布局" value={layoutMode} change={value=>onChangeLayout(value as StageLayoutMode)}
                options={[{value:'theater_pip',label:'影院小窗'},{value:'split_lr',label:'左右分屏'},{value:'split_tb',label:'上下分屏'}]}/>
              <button type="button" data-cursor onClick={onOpenCameraCrop} title="框选摄像头" aria-label="框选摄像头"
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
  // Keep a single network sampler mounted while navigation changes.
  const [detailTarget,setDetailTarget]=useState<HTMLDivElement|null>(null);
  const diagnostics = <>
          {!noMedia&&<div className="sc-network-detail" ref={setDetailTarget}/>}
          <PlaybackTools inline source={roomState?.sourceMode === 'direct_stream' && !canStopPlayback ? undefined : roomState?.sourceMode} drift={driftMs} connected={voiceConnected}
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
                onClick={isLiveDirectStream ? (isHost?onSyncAllLatest:onJumpLiveSelf) : onSyncNow}
                title={
                  isLiveDirectStream
                    ? (isHost?'全员回实时':'仅本机回实时')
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
                          {k.invitedHandle&&<p className="text-emerald-300 mt-1">定向邀请 · 影院 ID <bdi>{k.invitedHandle}</bdi></p>}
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
            <div>{account.user&&canUseFriends(account)?
              <RoomSocial key={[account.user.id,account.user.current,account.user.friendActivity,account.user.privateChat].join(':')} account={account} host={isHost} stage={inviteStage}
                room={roomCode} share={copyInviteLink} notify={onNotify} onGo={onSwitch} noticeOptions={noticeOptions}/>:
              <InviteMenu room={roomCode} share={copyInviteLink} notify={onNotify}/>} <small
                data-security={mediaBlocked?'blocked':e2eeMediaActive?'secure':'idle'}
                title={e2eeMediaActive ? '本端通话与投屏已启用端到端加密'+(fingerprint?' · #'+fingerprint:'') :
                  mediaBlocked?'加密校验未通过，通话和投屏已阻止':voiceConnected?'未启用端到端加密':'通话和投屏尚未连接'}>
                <i/>{isHost ? '房主' : '来宾'} · {noMedia?'无音视频':mediaBlocked?'加密受阻':e2eeMediaActive?'端到端加密':
                  voiceConnected?'仅传输加密':'音视频未连接'}</small></div>
          </div>
          <div className="rp-spacer"/>
          {isHost && !noticeOptions.hideSocial && knocks.length>0 && <button type="button" className="rp-knock"
            onClick={()=>toggle('knocks')} aria-expanded={page==='knocks'} aria-controls="room-knock-review">
            <Bell/>有人敲门 · {knocks.length}
          </button>}
          {!noMedia && <NetworkBadge detailTarget={detailTarget} room={roomState} url={serverUrl} self={user.userId} paths={memberPaths}
            smart={!!roomCode} direct={!!preferDirect} socket={socket} publishing={isScreenSharing} sample={sampleNetwork} path={mediaPath} connected={!!voiceConnected}
            screen={watch.active && watch.mode==='video' && !isScreenSharing} relay={relayStatus}
            assisting={watch.canRelay && watch.volunteer} more={()=>toggle('advanced')}/>}
          <button type="button" aria-label="房间" title="房间、成员与个人音量" aria-expanded={page==='room'}
            onClick={()=>toggle('room')}><Users/>房间 · {members.length} 人</button>
          <button type="button" aria-label="退出放映厅" title="退出放映厅" onClick={()=>toggle('leave')}><LogOut/></button>
        </div>
        <div className="rp-bottom">
          <div className="sc-range">
          <div role="region" ref={screenControls} className="sc-shelf sc-glass" data-playing={playing} data-rail={isVodOrNas||isLiveDirectStream}
            data-browsing={!playing&&!roomState?.encryptedMediaEnvelope&&(cameraMode==='overview'||cameraMode==='audience')}
            data-expanded={moreOpen} aria-label="银幕控制">
          <div className="rp-meta" id="screen-actions">
            {(playing||!isHost||roomState?.encryptedMediaEnvelope)&&<strong>{title}</strong>}
            {isScreenSharing && viewers && <span className="rp-viewers" role="status">
              {viewers.standby ? '投屏待机 · 无人观看' : viewers.count + ' 人观看'}
            </span>}
            {receiver && watch.canRelay && <>
              {relayStatus && <span className="rp-viewers" role="status">{relayStatus}</span>}
              <button type="button" data-aim-action data-volunteer aria-pressed={watch.volunteer}
                title="关闭后会将下游观众切换到其他节点或投屏者直连，不会退出房间"
                onClick={() => watch.setVolunteer(!watch.volunteer)}>
                {watch.volunteer ? '停止协助转发' : '允许协助转发'}
              </button>
            </>}
            {receiver && <WatchChoices watch={watch} rail/>}
            {overUploadWarn && !isCloudNode && <small>上行接近上限</small>}
            {playbackIssue && <button type="button" data-aim-action data-playback-issue onClick={()=>toggle('advanced')}>播放诊断</button>}
            {roomState?.secondaryStream && <button type="button" data-aim-action onClick={()=>toggle('quick')}>双路调整</button>}
            {captureTools}
            {isLiveDirectStream&&<button type="button" data-aim-action onClick={()=>toggle('quick')}>线路与画质</button>}
              {isHost && <button type="button" data-aim-action className={!playing?'rp-primary':''} aria-label="选流与影库" title="选流与影库"
                onClick={openMedia}><Clapperboard/><span>{playing?'选流':'选择影片'}</span></button>}
              {canShare && <button type="button" data-aim-action aria-label={isScreenSharing?'投屏导播':'投屏'}
                title={isScreenSharing ? '投屏导播 · '+(screenCaptureInfo?.height||1080)+'p'+(screenCaptureInfo?.fps||60)+' '+(screenCaptureInfo?.codec||'') : '投屏'}
                aria-pressed={isScreenSharing} onClick={()=>nav.push('share')}>
                <MonitorUp/><span>{isScreenSharing?'投屏中':'投屏'}</span></button>}
              {!isHost && <ViewerLoginButton onNotify={onNotify} manage={()=>nav.settings('accounts')}
                platform={viewerPlatform && viewerPlatform!=='direct' ? viewerPlatform : 'bilibili'}/>}
          </div>
          <div className="rp-transport">
            {isVodOrNas&&<PlaybackRail key={roomState?.nasMovie?.ticket??roomState?.streamUrl} label="视频播放进度" title={title}
              pauseLabel={roomState?.isPlaying?'暂停全员播放':'继续全员播放'} paused={!roomState?.isPlaying}
              toggle={isHost?()=>socket?.emit('player:control',{isPlaying:!roomState?.isPlaying}):undefined}
              start={0} end={totalDuration} time={displayedTime} step={5} commit={commitSeek}
              before={formatDuration(displayedTime)} after={totalDuration>0?formatDuration(totalDuration):'--:--'}/>}
            {isLiveDirectStream&&<PlaybackRail key={roomState?.streamUrl} label="直播本机回播进度" title={title} live
              pauseLabel={liveTimeshift.localPaused?'继续本机回播':'暂停本机画面（不影响他人）'} paused={liveTimeshift.localPaused}
              toggle={onToggleLocalLivePause} start={liveWindowStart} end={liveSpan>=1?liveWindowEnd:liveWindowStart}
              time={liveSliderVal} step={10} commit={commitLiveSeek}
              before={liveTimeshift.isTimeshifting?'−'+formatDuration(liveBehindSec):'直播'}
              after={liveSpan>=1?formatDuration(liveSpan):'缓存中'}
              extra={<>
                <button type="button" title="仅本机回到实时直播" onClick={onJumpLiveSelf}>回实时</button>
                {isHost&&<button type="button" title="全员回实时" aria-label="全员回实时" onClick={onSyncAllLatest}><RefreshCw/></button>}
              </>}/>}
            {(isVodOrNas||isLiveDirectStream)&&<button type="button" className="sc-more" aria-label="更多放映操作"
              aria-controls="screen-actions" aria-expanded={moreOpen} title={title+' · 更多放映操作'}
              onClick={()=>setMoreOpen(v=>!v)}><Ellipsis/></button>}
          </div>
          </div>
          </div>
          <div className="rp-tools sc-glass" role="group" aria-label="影院快捷控制">
            <div className="rp-start">
              <button type="button" title={primaryMuted?'恢复影片声音':'静音影片'} aria-label={primaryMuted?'恢复影片声音':'静音影片'}
                onClick={onTogglePrimaryMute}>{primaryMuted?<VolumeX/>:<Volume2/>}</button>
              <VolumeRail label="本机影片音量" volume={volume}/>
            </div>
              {!noMedia && <div className="rp-mic">
                <button type="button" aria-label={micLabel} title={micLabel} aria-pressed={!!voiceConnected && (mic.active || (!mic.ptt && mic.armed && !mic.deafened))}
                  onClick={()=>mic.deafened ? mic.resume() : mic.ptt || (!voiceConnected||mic.muted)&&!mic.armed ? toggle('voice') : mic.toggle()}>
                  {voiceConnected && (mic.active || (mic.armed && !mic.deafened)) ? <Mic/> : <MicOff/>}<span>{micLabel}</span>
                </button>
                <button type="button" aria-label="语音通话" title="语音通话与喊话" aria-expanded={page==='voice'}
                  onClick={()=>toggle('voice')}><ChevronUp/></button>
              </div>}
            <button type="button" aria-label="混音" title={noMedia?'播放与混音':'影片、好友与空间语音'} aria-expanded={page==='mix'} onClick={()=>toggle('mix')}><Headphones/></button>
            <button type="button" aria-label="观影视角" title="观影视角与选座" aria-expanded={page==='views'} onClick={()=>toggle('views')}><View/></button>
            <button type="button" aria-label={houseLightsOn?'关灯 · 全房':'开灯 · 全房'} title={houseLightsOn?'全房关灯':'全房开灯'}
              aria-pressed={houseLightsOn} onClick={onToggleHouseLights}>{houseLightsOn?<Lightbulb/>:<LightbulbOff/>}</button>
            <button type="button" className="sc-chat" aria-label="聊天" title="聊天与弹幕" aria-expanded={page==='chat'} onClick={()=>toggle('chat')}><MessageCircle/></button>
            <button type="button" aria-label="快捷调整" title="控制中心" aria-expanded={page==='quick'} onClick={()=>toggle('quick')}><SlidersHorizontal/></button>
            <button type="button" className="sc-full" aria-label={isFullscreen?'退出全屏':'全屏'} title="全屏 · Shift + F" onClick={onToggleFullscreen}>{isFullscreen?<Minimize/>:<Maximize/>}</button>
          </div>
        </div>
        {(isScreenSharing||voiceConnected&&mic.active)&&<div className="sc-live" role="status">
          {isScreenSharing&&<span><MonitorUp/>投屏中 · {globalStop?'':'窗口内 '}{stopShareKey}</span>}{voiceConnected&&mic.active&&<span><Mic/>麦克风开启</span>}
        </div>}
      </header>
      <RoomPanels receiver={receiver} nav={nav} actions={actions} host={isHost} cameraMode={cameraMode} changeCamera={onChangeCameraMode}
        houseLightsOn={houseLightsOn} onToggleHouseLights={onToggleHouseLights} onLeaveRoom={onLeaveRoom}
        quickTools={{
          select:isHost?openMedia:undefined,
          share:canShare?()=>nav.push('share'):undefined,
          sharing:!!isScreenSharing,fullscreen:isFullscreen,toggleFullscreen:onToggleFullscreen,noMedia:!!noMedia
        }}
        quality={quality} diagnostics={diagnostics} review={review} knockCount={knocks.length} noticeOptions={noticeOptions}>
        {children}
        {page==='picture'&&<QuickPicture sharing={!!isScreenSharing} more={()=>nav.settings('picture')}/>}
        {mediaOpen&&<section className="media-deck md-media" aria-label="选流与影库">
          <DeckTabs label="选择片源" items={[
            ['main','主画面'],['live','直播'],...(!isCloudNode?[['nas','影库'] as const]:[]),['second','副路'],['history','最近']
          ]} value={tab} disabled={nasStarting||applyingMedia||importing} change={next=>{
            setTab(next);
            if(next==='nas')void loadNasDir(nasPath);
          }}/>
          <div className="md-info">
            <small>{e2eePassphrase?'本地解析 · 加密同步':'确认后同步到全房'}</small>
            {canStopPlayback&&<button type="button" onClick={stopPlayback} disabled={applyingMedia||nasStarting}>
              <Square size={12}/>停止播放</button>}
          </div>
          {tab==='history'&&<SourceShelf items={history} change={setHistory} choose={item=>{
            setTab('main');
            requests.begin('primary');setResolvingPrimary(false);
            setPrimaryCookie('');setPrimaryResolved(null);setPrimaryAudioUrl('');
            setPrimaryPlatform(item.platform);setLoginPlatform(item.platform);
            setPrimaryInputUrl(item.url);setStreamTitle(item.title);setStreamMode(item.mode);
            setStreamUrl(item.direct?item.url:'');setReferer('');
            setResolveError(null);
          }}/>}
          <div className="md-content" hidden={tab!=='live'}>
                <LiveDiscovery onImport={importChannel} busy={importing || resolvingPrimary || resolvingSec || applyingMedia} />
          </div>
          {tab!=='nas'&&tab!=='history'&&<>
          <form className="md-content" onSubmit={applyExternalStream} onKeyDown={event=>{
            // Enter resolves the focused source, never submits the whole room while editing.
            if(event.key==='Enter'&&event.target instanceof HTMLInputElement&&!event.nativeEvent.isComposing)event.preventDefault();
          }}>
            <fieldset className="md-fields" disabled={importing||applyingMedia}>
            {(tab==='main'||tab==='second')&&<>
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
            </>}
            {tab==='main'&&<div className="md-source">
              <h3><Radio size={16}/>网络视频或直播间</h3>
                  <div className="flex flex-wrap gap-1.5">
                    <PlatformSelector value={primaryPlatform} onChange={(value) => {
                      requests.begin('primary');
                      setResolvingPrimary(false);
                      setPrimaryPlatform(value);
                      setLoginPlatform(value);
                    }} />
                    <input
                      type="text"
                      value={primaryInputUrl}
                      onChange={(e) => {
                        requests.begin('primary');
                        setResolvingPrimary(false);
                        setPrimaryResolved(null);
                        setPrimaryInputUrl(e.target.value);
                        setStreamUrl('');setPrimaryAudioUrl('');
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
                      <div className="flex flex-wrap gap-1.5">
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
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-0.5">同步类型</label>
                      <DeckSelect aria-label="同步类型" value={streamMode}
                        onValue={next=> setStreamMode(next as StreamMode)}>
                        <option value="live">实时直播 (Live)</option>
                        <option value="vod">网络点播 (VOD)</option>
                      </DeckSelect>
                    </div>
              <details className="md-more">
                <summary>直链与高级设置</summary>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] text-zinc-400 mb-0.5">当前选用流直链</label>
                      <input
                        type="text"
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
                          已自动配对独立高清音轨（音画双轨同步播放）
                        </p>
                      )}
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
                        onChange={(e) => {
                          requests.begin('primary');
                          setResolvingPrimary(false);
                          setPrimaryCookie(e.target.value);
                        }}
                        placeholder="留空使用平台账号" autoComplete="off"
                        className="w-full rounded-lg bg-zinc-900 border border-zinc-700 px-2 py-1 text-white"
                      />
                    </div>}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
                    <div className="flex flex-wrap items-center gap-2 text-zinc-400">
                      <span>防剧透缓冲延迟 ({targetLatency}s):</span>
                      <DeckRange label="防剧透缓冲" unit="s"
                        min={3}
                        max={25}
                        value={targetLatency}
                        onValue={v=> setTargetLatency(v)}
                      />
                    </div>
                    {!isCloudNode && !e2eePassphrase && (
                      <label className="inline-flex items-center gap-1.5 text-emerald-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={useLocalProxy}
                          onChange={(e) => setUseLocalProxy(e.target.checked)}
                        />
                        经本机防盗链代理转发（解决浏览器跨域/403）
                      </label>
                    )}
                  </div>
              </details>
            </div>}
            {tab==='second'&&<div className="md-source">
              <h3><PictureInPicture2 size={16}/>副路解说与主播视角</h3>
                  <div className="flex flex-wrap gap-1.5">
                    <PlatformSelector value={secondaryPlatform} onChange={(value) => {
                      requests.begin('secondary');
                      setResolvingSec(false);
                      setSecondaryPlatform(value);
                      setLoginPlatform(value);
                    }} />
                    <input
                      type="text"
                      value={secInputUrl}
                      onChange={(e) => {
                        requests.begin('secondary');
                        setResolvingSec(false);
                        setSecResolved(null);
                        setSecInputUrl(e.target.value);
                        setSecUrl('');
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
                    <div className="flex flex-wrap gap-1.5">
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
                              onClick={() => setSecOffset((v) => Math.max(-90,Math.min(90,Number((v + d).toFixed(2)))))}
                              className="rounded bg-zinc-800 hover:bg-zinc-700 px-1.5 py-0.5 text-zinc-200"
                            >
                              {d > 0 ? `+${d}s` : `${d}s`}
                            </button>
                          ))}
                          <input aria-label="副路偏移秒数"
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
                              <DeckSelect aria-label="小窗位置" value={secPip.corner}
                                onValue={next=>
                                  setSecPip((p) => ({
                                    ...p,
                                    corner: next as SecondaryPipConfig['corner'],
                                  }))
                                }>
                                <option value="br">右下角</option>
                                <option value="bl">左下角</option>
                                <option value="tr">右上角</option>
                                <option value="tl">左上角</option>
                              </DeckSelect>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2 text-zinc-400 sm:grid-cols-4">
                            <label>
                              裁上 ({Math.round(secPip.cropTop * 100)}%)
                              <DeckRange label="副路裁上"
                                min={0}
                                max={80}
                                value={Math.round(secPip.cropTop * 100)}
                                onValue={v=>
                                  setSecPip((p) => ({ ...p, cropTop: v / 100 }))
                                }
                              />
                            </label>
                            <label>
                              裁下 ({Math.round(secPip.cropBottom * 100)}%)
                              <DeckRange label="副路裁下"
                                min={0}
                                max={80}
                                value={Math.round(secPip.cropBottom * 100)}
                                onValue={v=>
                                  setSecPip((p) => ({
                                    ...p,
                                    cropBottom: v / 100,
                                  }))
                                }
                              />
                            </label>
                            <label>
                              裁左 ({Math.round(secPip.cropLeft * 100)}%)
                              <DeckRange label="副路裁左"
                                min={0}
                                max={80}
                                value={Math.round(secPip.cropLeft * 100)}
                                onValue={v=>
                                  setSecPip((p) => ({ ...p, cropLeft: v / 100 }))
                                }
                              />
                            </label>
                            <label>
                              裁右 ({Math.round(secPip.cropRight * 100)}%)
                              <DeckRange label="副路裁右"
                                min={0}
                                max={80}
                                value={Math.round(secPip.cropRight * 100)}
                                onValue={v=>
                                  setSecPip((p) => ({
                                    ...p,
                                    cropRight: v / 100,
                                  }))
                                }
                              />
                            </label>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
            }
            </fieldset>
                {resolveError && (
                  <div className="rounded-lg bg-rose-950/70 border border-rose-800 px-3 py-2 text-xs text-rose-200">
                    {resolveError}
                    <PlaybackTools inline source={roomState?.sourceMode} drift={driftMs} connected={voiceConnected}
                      error={resolveError} label="反馈此问题" />
                  </div>
                )}
            {tab!=='main'&&<div className="md-note">{streamUrl?'主画面 · '+(streamTitle||'已选择'):'请先选择主画面'}
              {secUrl&&'　＋　'+(secTitle||'副路解说')}</div>}
            <div className="md-actions">
                  <button
                    type="button"
                    onClick={() =>
                      socket?.emit('player:control', { curtainOpen: !roomState?.curtainOpen })
                    }
                    className="rounded-lg bg-zinc-800 hover:bg-zinc-700 px-3 py-2 text-xs text-zinc-200"
                  >
                    {roomState?.curtainOpen ? '拉上影院幕布' : '拉开影院幕布'}
                  </button>
              <button className="md-go" type="submit" disabled={!streamUrl.trim()||!!(secInputUrl.trim()&&!secUrl.trim())||applyingMedia||importing||resolvingPrimary||resolvingSec}>
                {applyingMedia?'切换中…':e2eePassphrase?'加密同步放映':'全员同步放映'}
              </button>
            </div>
          </form>
          </>}
          {tab==='nas'&&!isCloudNode&&<div className="md-content">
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
            {nasError&&<p className="md-error" role="alert">{nasError} <button type="button" onClick={()=>void loadNasDir(nasPath)}>重试</button></p>}
            {probing&&<p role="status" className="md-note">正在读取影片信息…</p>}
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
                          外网画质 · 局域网保留原画
                        </label>
                        <DeckSelect aria-label="外网画质" value={selectedWanProfile}
                          onValue={next=> setSelectedWanProfile(next as NasWanProfile)}>
                          <option value="wan_4m">4 Mbps 1080p (推荐 2~4 外网好友)</option>
                          <option value="wan_8m">8 Mbps 1080p (1~2 外网好友)</option>
                          <option value="wan_2m">2.5 Mbps 720p (多人极省上行)</option>
                          <option value="original">原盘直出 (纯局域网观影)</option>
                        </DeckSelect>
                      </div>

                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">音轨选择</label>
                        <DeckSelect aria-label="音轨选择" value={selectedAudioTrack}
                          onValue={next=> setSelectedAudioTrack(Number(next))}>
                          {probedInfo.audioTracks.length === 0 ? (
                            <option value={0}>默认音轨</option>
                          ) : (
                            probedInfo.audioTracks.map((a) => (
                              <option key={a.index} value={a.index}>
                                音轨 #{a.index + 1} ({a.codec.toUpperCase()})
                              </option>
                            ))
                          )}
                        </DeckSelect>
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
            <div className="md-library">
                  {nasLoading ? (
                    <p className="py-8 text-center text-zinc-500">正在读取本地 / NAS 影库目录...</p>
                  ) : nasError&&!nasItems.length ? null : nasItems.length === 0 ? (
                    <p className="py-8 text-center text-zinc-500">
                      当前电影库目录为空（可在登录页本机开服面板点「更换目录」选择电脑电影文件夹）
                    </p>
                  ) : (
                    nasItems.map((item) => (
                      <button
                        key={item.relPath}
                        type="button"
                        onClick={() => handleClickNasItem(item)} aria-pressed={probedInfo?.relPath===item.relPath}
                        disabled={nasStarting}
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
          </div>}
        </section>}
      </RoomPanels>
    </>
  );
};
