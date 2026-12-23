import { useEffect, useRef, useState, useCallback } from 'react';
import Hls from 'hls.js';
import type Mpegts from 'mpegts.js';
import type { Socket } from 'socket.io-client';
import type { RoomStateSnapshot, StreamIdentity, StreamSlot } from '../types';
import { streamTransport, unwrapProxyUrl } from '../utils/streamSelection';
import { monitorStream } from '../utils/streamReconnect';
import { observeDvrDrift, planHlsDelay } from '../utils/hlsDelay';
import { getLowLoad, useBackgroundWindow, useLowLoad } from './usePlaybackBudget';

const LIVE_HLS_FORWARD_BUFFER = { primary: 105, secondary: 105 };

function bufferedWindow(video: HTMLVideoElement) {
  const ranges = video.buffered;
  if (!ranges || ranges.length === 0) return { start: 0, end: 0 };
  const now = video.currentTime;
  for (let i = ranges.length - 1; i >= 0; i--) {
    const start = ranges.start(i);
    const end = ranges.end(i);
    if (now >= start - 0.5 && now <= end + 0.5) return { start, end };
  }
  const last = ranges.length - 1;
  return { start: ranges.start(last), end: ranges.end(last) };
}

function setPlaying(media: HTMLMediaElement, playing: boolean) {
  if (playing && media.paused) media.play().catch(() => {});
  if (!playing && !media.paused) media.pause();
}

interface HlsDelayState {
  target: number;
  holding: boolean;
  heldAt: number | null;
  locked?: boolean;
  driftSince?: number;
}

export interface LiveTimeshiftState {
  windowStart: number;
  windowEnd: number;
  currentTime: number;
  behindLiveSec: number;
  isTimeshifting: boolean;
  localPaused: boolean;
}

const EMPTY_LIVE_TIMESHIFT: LiveTimeshiftState = {
  windowStart: 0,
  windowEnd: 0,
  currentTime: 0,
  behindLiveSec: 0,
  isTimeshifting: false,
  localPaused: false,
};

interface UseSyncPlayerParams {
  serverUrl: string;
  authToken: string;
  clientIsLan: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  primaryAudioRef: React.RefObject<HTMLAudioElement | null>;
  secondaryAudioRef: React.RefObject<HTMLVideoElement | null>;
  socket: Socket | null;
  roomState: RoomStateSnapshot | null;
  primaryVolume: number;
  secondaryVolume: number;
  autoDucking: boolean;
  isSomeoneSpeaking: boolean;
  identities: Partial<Record<StreamSlot, StreamIdentity>>;
  onStreamExhausted?: (slot: StreamSlot, url: string) => boolean;
}

export function useSyncPlayer({
  serverUrl,
  authToken,
  clientIsLan,
  videoRef,
  primaryAudioRef,
  secondaryAudioRef,
  socket,
  roomState,
  primaryVolume,
  secondaryVolume,
  autoDucking,
  isSomeoneSpeaking,
  identities,
  onStreamExhausted,
}: UseSyncPlayerParams) {
  const hlsRef = useRef<Hls | null>(null);
  const background = useBackgroundWindow();
  const lowLoad = useLowLoad();
  const flvRef = useRef<Mpegts.Player | null>(null);
  const secHlsRef = useRef<Hls | null>(null);
  useEffect(() => {
    const hls = secHlsRef.current;
    if (hls && window.syncstageDesktop?.buildHlsDvrUrl && hls.config.liveSyncDurationCount === 2) {
      hls.config.maxBufferLength = lowLoad ? 12 : 30;
    }
  }, [lowLoad]);
  const secFlvRef = useRef<Mpegts.Player | null>(null);
  const hlsDelays = useRef<Partial<Record<StreamSlot, HlsDelayState>>>({});
  const fineNudgeRef = useRef<{ remainingSec: number; timer: number; lastWallMs: number } | null>(null);
  const fineLatencyShiftRef = useRef<number>(0);
  const primaryVolumeRef = useRef(primaryVolume);
  primaryVolumeRef.current = primaryVolume;
  const stopSource = useRef<Partial<Record<StreamSlot, () => void>>>({});
  const exhaustedRef = useRef(onStreamExhausted);
  exhaustedRef.current = onStreamExhausted;
  const [primaryRecovery, setPrimaryRecovery] = useState(0);
  const [secondaryRecovery, setSecondaryRecovery] = useState(0);
  const recoverStream = useCallback((slot: StreamSlot | 'both' = 'both') => {
    if (slot !== 'secondary') setPrimaryRecovery((value) => value + 1);
    if (slot !== 'primary') setSecondaryRecovery((value) => value + 1);
  }, []);

  const clockOffsetRef = useRef<number>(0);
  const soundOffset = useRef<number>();
  // 当 NAS 走 FFmpeg 管道实时转封装/限流 (?start=X) 时，记录当前流起点偏移秒数
  const nasPipeBaseSecRef = useRef<number>(0);
  const lastPipeReloadAtRef = useRef<number>(0);
  const roomStateRef = useRef<RoomStateSnapshot | null>(roomState);
  roomStateRef.current = roomState;

  const [driftMs, setDriftMs] = useState<number>(0);
  const driftMsRef = useRef<number>(0);
  driftMsRef.current = driftMs;
  const [currentMediaTime, setCurrentMediaTime] = useState<number>(0);
  const [mediaDuration, setMediaDuration] = useState<number>(0);
  const [primaryError, setPrimaryError] = useState<string | null>(null);
  const [secondaryError, setSecondaryError] = useState<string | null>(null);
  const [danmakuDelayMs, setDanmakuDelayMs] = useState<Record<StreamSlot, number | null>>({
    primary: null, secondary: null,
  });
  const rawOffset = roomState?.secondaryStream?.offsetSec || 0;
  const offsetSource = roomState?.secondaryStream?.streamUrl || '';
  const [offsetAlignment, setOffsetAlignment] = useState({ source: offsetSource, offset: rawOffset });
  const liveOffset = offsetSource === offsetAlignment.source ? offsetAlignment.offset : rawOffset;
  useEffect(() => {
    if (offsetSource !== offsetAlignment.source) {
      setOffsetAlignment({ source: offsetSource, offset: rawOffset });
      return;
    }
    if (rawOffset === offsetAlignment.offset) return;
    const timer = window.setTimeout(() => setOffsetAlignment({ source: offsetSource, offset: rawOffset }), 450);
    return () => window.clearTimeout(timer);
  }, [rawOffset, offsetSource, offsetAlignment]);

  const primaryProtocol = identities.primary?.protocol;
  const secondaryProtocol = identities.secondary?.protocol;
  const primaryDelay = Math.max(0, -liveOffset);
  const secondaryDelay = Math.max(0, liveOffset);
  const nativeDelayFor = (url: string, protocol: StreamIdentity['protocol'] | undefined, delay: number) =>
    roomState?.sourceMode === 'direct_stream' && roomState.mode === 'live' &&
    window.syncstageDesktop?.buildTimeshiftUrl && streamTransport(url, protocol) === 'flv' && delay > 4
      ? Math.max(5, Math.min(90, Math.round(delay)))
      : 0;
  const primaryNativeDelay = nativeDelayFor(roomState?.streamUrl || '', primaryProtocol, primaryDelay);
  const secondaryNativeDelay = nativeDelayFor(
    roomState?.secondaryStream?.streamUrl || '', secondaryProtocol, secondaryDelay
  );
  const primaryLongHls = primaryDelay > 2 && primaryNativeDelay === 0 &&
    streamTransport(roomState?.streamUrl || '', primaryProtocol) === 'hls';
  const secondaryLongHls = secondaryDelay > 2 && secondaryNativeDelay === 0 &&
    streamTransport(roomState?.secondaryStream?.streamUrl || '', secondaryProtocol) === 'hls';
  const localLiveTimeshiftRef = useRef<boolean>(false);
  const localLivePausedRef = useRef<boolean>(false);
  const [liveTimeshift, setLiveTimeshift] = useState<LiveTimeshiftState>(EMPTY_LIVE_TIMESHIFT);

  // 安全获取直播流的可回播区间 [start, end]（FLV 严格限制在内存 buffered 区间内，HLS 结合 backBuffer + seekable）
  const getLiveWindow = useCallback((video: HTMLVideoElement, flv = Boolean(flvRef.current)): { start: number; end: number } => {
    const { start: bufStart, end: bufEnd } = bufferedWindow(video);

    if (flv) {
      if (Number.isFinite(bufStart) && Number.isFinite(bufEnd) && bufEnd > bufStart) {
        const margin = bufEnd - bufStart > 1.5 ? 0.3 : 0;
        return { start: bufStart + margin, end: bufEnd };
      }
      return { start: 0, end: 0 };
    }

    let seekStart = NaN;
    let seekEnd = NaN;
    if (video.seekable && video.seekable.length > 0) {
      seekStart = video.seekable.start(0);
      seekEnd = video.seekable.end(video.seekable.length - 1);
    }

    const candidatesEnd = [seekEnd, bufEnd].filter((v) => Number.isFinite(v) && v > 0);
    const end = candidatesEnd.length > 0 ? Math.max(...candidatesEnd) : 0;
    const candidatesStart = [seekStart, bufEnd > bufStart ? bufStart : NaN].filter((v) => Number.isFinite(v) && v >= 0);
    const rawStart = candidatesStart.length > 0 ? Math.min(...candidatesStart) : 0;
    if (end <= rawStart) return { start: 0, end: 0 };
    const margin = end - rawStart > 1.5 ? 0.3 : 0;
    return { start: rawStart + margin, end };
  }, []);

  // 1. NTP 5 轮最小 RTT 时钟校准
  useEffect(() => {
    if (!socket) return;
    soundOffset.current=undefined;
    const samples: Array<{ rtt: number; offset: number }> = [];

    const onPong = (data: { clientTime: number; serverTime: number }) => {
      const now = Date.now();
      const rtt = now - data.clientTime;
      const offset = data.serverTime - (data.clientTime + rtt / 2);
      samples.push({ rtt, offset });
      // Short effects may arrive before video finishes its five-sample calibration.
      if (samples.length === 1) soundOffset.current = offset;
      if (samples.length >= 5) {
        samples.sort((a, b) => a.rtt - b.rtt);
        clockOffsetRef.current = samples[0].offset;
        soundOffset.current = samples[0].offset;
      }
    };

    socket.on('sync:pong', onPong);
    for (let i = 0; i < 5; i++) {
      setTimeout(() => socket.emit('sync:ping', { clientTime: Date.now() }), i * 240);
    }

    return () => {
      socket.off('sync:pong', onPong);
    };
  }, [socket]);

  const attachExternalSource = useCallback((
    el: HTMLVideoElement,
    url: string,
    isLive: boolean,
    referer: string | undefined,
    slot: StreamSlot,
    protocol: StreamIdentity['protocol'] | undefined,
    nativeDelay: number
  ) => {
    const isPrimary = slot === 'primary';
    const hlsPlayer = isPrimary ? hlsRef : secHlsRef;
    const flvPlayer = isPrimary ? flvRef : secFlvRef;
    const setError = isPrimary ? setPrimaryError : setSecondaryError;
    const label = isPrimary ? '主路' : '副路';
    setError(null);

    if (isPrimary) {
      nasPipeBaseSecRef.current = 0;
      localLiveTimeshiftRef.current = false;
      localLivePausedRef.current = false;
      fineLatencyShiftRef.current = 0;
      cancelFineNudge();
      setLiveTimeshift(EMPTY_LIVE_TIMESHIFT);
    }
    setDanmakuDelayMs((previous) => ({ ...previous, [slot]: null }));

    const clearMedia = () => {
      delete hlsDelays.current[slot];
      hlsPlayer.current?.destroy();
      hlsPlayer.current = null;
      flvPlayer.current?.destroy();
      flvPlayer.current = null;
      el.pause();
      el.removeAttribute('src');
      el.load();
    };
    Array.from(el.querySelectorAll('track')).forEach((track) => track.remove());
    if (!url) {
      clearMedia();
      return;
    }

    let resolvedUrl = url;
    if (url.startsWith('/api/stream/proxy')) {
      const proxy = new URL(url, serverUrl || window.location.origin);
      if (!proxy.searchParams.has('token')) proxy.searchParams.set('token', authToken);
      resolvedUrl = proxy.href;
    }
    const transport = streamTransport(url, protocol);
    let generation = 0;
    let active = true;
    let monitor: ReturnType<typeof monitorStream> | undefined;
    const shouldPlay = () => Boolean(roomStateRef.current?.isPlaying) &&
      !hlsDelays.current[slot]?.holding && (!isPrimary || !localLivePausedRef.current);
    const exhausted = (detail: string) => {
      cleanup();
      if (!exhaustedRef.current?.(slot, url)) setError(`${label}拉流失败（${detail}），可尝试一键恢复或切换线路。`);
    };
    const fail = (detail: string) => {
      if (!active) return;
      if (monitor) monitor.fail(detail);
      else exhausted(detail);
    };
    const onError = () => { if (el.error) fail(el.error.message || '媒体加载失败'); };
    const onSeeking = () => {
      const delay = hlsDelays.current[slot];
      if (!delay) return;
      const { start, end } = getLiveWindow(el, false);
      // hls.js can seek to the sliding playlist after the delayed position leaves it,
      // especially during the transition from a hold back to playback.
      if (delay.holding && delay.heldAt !== null) {
        if (delay.heldAt >= start && delay.heldAt < end && Math.abs(el.currentTime - delay.heldAt) >= 0.05) {
          el.currentTime = delay.heldAt;
        }
      } else if (hlsPlayer.current && end - start >= delay.target - 0.5) {
        const targetTime = Math.max(start + 0.1, end - delay.target);
        if (el.currentTime > targetTime + 2) el.currentTime = targetTime;
      }
    };
    const onCanPlay = () => {
      if (active && shouldPlay() && el.paused) el.play().catch(() => {});
    };
    const cleanup = () => {
      active = false;
      monitor?.dispose();
      el.removeEventListener('error', onError);
      el.removeEventListener('seeking', onSeeking);
      el.removeEventListener('canplay', onCanPlay);
      clearMedia();
      delete stopSource.current[slot];
    };

    async function connect() {
      const version = ++generation;
      const isCurrent = () => active && generation === version;
      clearMedia();
      try {
        const requestReferer = referer || unwrapProxyUrl(url).referer || undefined;
        const useLocalHlsDvr = isLive && transport === 'hls' && !nativeDelay &&
          Boolean(window.syncstageDesktop?.buildHlsDvrUrl);
        const playbackUrl = nativeDelay
          ? window.syncstageDesktop!.buildTimeshiftUrl!(resolvedUrl, nativeDelay, requestReferer)
          : useLocalHlsDvr
            ? window.syncstageDesktop!.buildHlsDvrUrl!(resolvedUrl, requestReferer)
            : resolvedUrl;
        if (requestReferer && !nativeDelay && !useLocalHlsDvr) {
          window.syncstageDesktop?.setRefererRule({ url: resolvedUrl, referer: requestReferer });
          window.postMessage({ type: 'SYNCSTAGE_SET_REFERER', url: resolvedUrl, referer: requestReferer }, '*');
        }

        el.crossOrigin = 'anonymous';
        if (transport === 'flv' || transport === 'ts') {
          const { default: mpegts } = await import('mpegts.js');
          if (!isCurrent()) return;
          if (mpegts.isSupported()) {
            const player = mpegts.createPlayer(
              { type: transport === 'flv' ? 'flv' : 'mse', isLive, url: playbackUrl },
              {
                enableWorker: true,
                liveBufferLatencyChasing: false,
                autoCleanupSourceBuffer: true,
                autoCleanupMaxBackwardDuration: isPrimary ? 180 : 90,
                autoCleanupMinBackwardDuration: isPrimary ? 120 : 65,
              }
            );
            flvPlayer.current = player;
            player.on(mpegts.Events.ERROR, (_type, detail) => {
              if (isCurrent()) fail(detail);
            });
            player.attachMediaElement(el);
            player.load();
            if (shouldPlay()) player.play()?.catch(() => {});
            return;
          }
        } else if (transport === 'hls' && Hls.isSupported()) {
          const hls = new Hls({
            lowLatencyMode: isLive && !useLocalHlsDvr,
            enableWorker: true,
            backBufferLength: isLive ? 180 : 30,
            maxBufferLength: useLocalHlsDvr ? (slot === 'secondary' && getLowLoad() ? 12 : 30)
              : isLive ? LIVE_HLS_FORWARD_BUFFER[slot] : 30,
            maxMaxBufferLength: useLocalHlsDvr ? 60 : isLive ? 180 : 60,
            maxBufferSize: isLive ? 120 * 1000 * 1000 : 60 * 1000 * 1000,
            liveSyncDurationCount: useLocalHlsDvr ? 2 : 3,
            liveMaxLatencyDurationCount: Infinity,
          });
          hlsPlayer.current = hls;
          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (isCurrent() && data.fatal) fail(data.details);
          });
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (isCurrent() && shouldPlay()) el.play().catch(() => {});
          });
          hls.loadSource(playbackUrl);
          hls.attachMedia(el);
          return;
        }
        el.src = playbackUrl;
        el.load();
        if (shouldPlay()) el.play().catch(() => {});
      } catch {
        if (isCurrent()) fail('无法连接媒体源');
      }
    }

    stopSource.current[slot] = cleanup;
    el.addEventListener('error', onError);
    el.addEventListener('seeking', onSeeking);
    el.addEventListener('canplay', onCanPlay);
    if (transport !== 'native') {
      monitor = monitorStream({ video: el, reconnect: () => void connect(), exhausted, shouldPlay, nativeDelay });
    }
    void connect();
  }, [serverUrl, authToken, getLiveWindow]);


  // 关键：从 roomStateRef 读取最新状态，绝不把 isPlaying 或整个 nasMovie 对象放进依赖，防止暂停/继续或成员更新触发整片重载
  const loadNasMovieAt = useCallback(
    (startSec: number) => {
      const video = videoRef.current;
      const curState = roomStateRef.current;
      const nas = curState?.nasMovie;
      if (!video || !nas || !serverUrl || !authToken) return;

      hlsRef.current?.destroy();
      hlsRef.current = null;
      flvRef.current?.destroy();
      flvRef.current = null;
      setPrimaryError(null);

      const isPiped = nas.needsRemux || (!clientIsLan && nas.wanProfile !== 'original');
      const effectiveStart = isPiped ? Math.max(0, startSec) : 0;
      nasPipeBaseSecRef.current = effectiveStart;
      lastPipeReloadAtRef.current = Date.now();

      video.crossOrigin = 'anonymous';
      Array.from(video.querySelectorAll('track')).forEach((t) => t.remove());

      if (nas.hasSubtitle) {
        const trackEl = document.createElement('track');
        trackEl.kind = 'subtitles';
        trackEl.label = 'NAS 字幕';
        trackEl.srclang = 'zh';
        trackEl.default = true;
        trackEl.src = `${serverUrl}/api/nas/subtitle/${nas.ticket}?token=${encodeURIComponent(authToken)}`;
        video.appendChild(trackEl);
      }

      const startQuery = effectiveStart > 0.5 ? `&start=${effectiveStart.toFixed(1)}` : '';
      video.src = `${serverUrl}/api/nas/stream/${nas.ticket}?token=${encodeURIComponent(authToken)}${startQuery}`;
      video.load();
      if (!isPiped && startSec > 0.5) {
        video.currentTime = startSec;
      }
      if (curState?.isPlaying) {
        video.play().catch(() => {});
      }
    },
    [videoRef, serverUrl, authToken, clientIsLan]
  );

  // 2. 主画面信号源切换（外部直链 vs NAS 电影 vs WebRTC 投屏）
  useEffect(() => {
    const video = videoRef.current;
    const curState = roomStateRef.current;
    if (!video || !curState) return;

    if (curState.sourceMode === 'webrtc_screenshare') {
      hlsRef.current?.destroy();
      hlsRef.current = null;
      flvRef.current?.destroy();
      flvRef.current = null;
      // 切入投屏时必须暂停并清空直链/NAS 视频，防止背景电影声音与投屏音频串音混叠
      video.pause();
      video.removeAttribute('src');
      video.load();
      setMediaDuration(0);
      setPrimaryError(null);
      return;
    }

    if (curState.sourceMode === 'nas_movie' && curState.nasMovie) {
      const serverNow = Date.now() + clockOffsetRef.current;
      const elapsed = curState.isPlaying ? (serverNow - curState.baseServerTime) / 1000 : 0;
      const initialTarget = Math.max(0, curState.baseMediaTime + elapsed * curState.playbackRate);
      setMediaDuration(curState.nasMovie.durationSec || 0);
      loadNasMovieAt(initialTarget);
      return;
    }

    setMediaDuration(0);
    attachExternalSource(
      video,
      curState.streamUrl,
      curState.mode === 'live',
      curState.referer,
      'primary',
      primaryProtocol,
      primaryNativeDelay
    );
    return () => stopSource.current.primary?.();
  }, [
    videoRef,
    attachExternalSource,
    loadNasMovieAt,
    roomState?.sourceMode,
    roomState?.streamUrl,
    roomState?.mode,
    roomState?.referer,
    primaryProtocol,
    primaryNativeDelay,
    primaryRecovery,
    roomState?.nasMovie?.ticket,
    roomState?.nasMovie?.wanProfile,
    roomState?.nasMovie?.audioTrackIndex,
  ]);

  // 2.5 主画面 DASH 伴随音轨挂载与严密音画锁步同步（彻底解决 B 站/YouTube 等点播链接音画分离导致无声的问题）
  useEffect(() => {
    const audioEl = primaryAudioRef.current;
    const videoEl = videoRef.current;
    if (!audioEl) return;

    const rawAudioUrl =
      roomState?.sourceMode === 'direct_stream' ? (roomState.primaryAudioUrl || '').trim() : '';

    if (!rawAudioUrl) {
      audioEl.pause();
      audioEl.removeAttribute('src');
      audioEl.load();
      return;
    }

    let resolvedUrl = rawAudioUrl;
    if (resolvedUrl.startsWith('/api/stream/proxy')) {
      const proxy = new URL(resolvedUrl, serverUrl || window.location.origin);
      if (!proxy.searchParams.has('token')) proxy.searchParams.set('token', authToken);
      resolvedUrl = proxy.href;
    }

    if (roomState?.referer) {
      window.syncstageDesktop?.setRefererRule({ url: resolvedUrl, referer: roomState.referer });
      window.postMessage(
        { type: 'SYNCSTAGE_SET_REFERER', url: resolvedUrl, referer: roomState.referer },
        '*'
      );
    }

    audioEl.crossOrigin = 'anonymous';
    audioEl.src = resolvedUrl;
    audioEl.load();

    if (!videoEl) return;

    const alignAndPlay = () => {
      if (Number.isFinite(videoEl.currentTime)) {
        if (Math.abs(audioEl.currentTime - videoEl.currentTime) > 0.12) {
          audioEl.currentTime = videoEl.currentTime;
        }
      }
      audioEl.playbackRate = videoEl.playbackRate || 1;
      if (!videoEl.paused && audioEl.paused) {
        audioEl.play().catch(() => {});
      }
    };

    const onPauseOrWait = () => {
      if (!audioEl.paused) audioEl.pause();
    };
    const onSeeked = () => {
      if (Number.isFinite(videoEl.currentTime)) {
        audioEl.currentTime = videoEl.currentTime;
      }
      if (!videoEl.paused && audioEl.paused) {
        audioEl.play().catch(() => {});
      }
    };
    const onRateChange = () => {
      audioEl.playbackRate = videoEl.playbackRate || 1;
    };
    const onTimeUpdate = () => {
      if (videoEl.paused) return;
      if (audioEl.paused && audioEl.readyState >= 2) {
        audioEl.currentTime = videoEl.currentTime;
        audioEl.play().catch(() => {});
        return;
      }
      if (Math.abs(audioEl.currentTime - videoEl.currentTime) > 0.16) {
        audioEl.currentTime = videoEl.currentTime;
      }
      if (Math.abs(audioEl.playbackRate - videoEl.playbackRate) > 0.005) {
        audioEl.playbackRate = videoEl.playbackRate || 1;
      }
    };

    videoEl.addEventListener('play', alignAndPlay);
    videoEl.addEventListener('playing', alignAndPlay);
    videoEl.addEventListener('pause', onPauseOrWait);
    videoEl.addEventListener('waiting', onPauseOrWait);
    videoEl.addEventListener('seeking', onPauseOrWait);
    videoEl.addEventListener('seeked', onSeeked);
    videoEl.addEventListener('ratechange', onRateChange);
    videoEl.addEventListener('timeupdate', onTimeUpdate);
    audioEl.addEventListener('canplay', alignAndPlay);

    if (!videoEl.paused) {
      alignAndPlay();
    }

    return () => {
      videoEl.removeEventListener('play', alignAndPlay);
      videoEl.removeEventListener('playing', alignAndPlay);
      videoEl.removeEventListener('pause', onPauseOrWait);
      videoEl.removeEventListener('waiting', onPauseOrWait);
      videoEl.removeEventListener('seeking', onPauseOrWait);
      videoEl.removeEventListener('seeked', onSeeked);
      videoEl.removeEventListener('ratechange', onRateChange);
      videoEl.removeEventListener('timeupdate', onTimeUpdate);
      audioEl.removeEventListener('canplay', alignAndPlay);
    };
  }, [
    primaryAudioRef,
    videoRef,
    serverUrl,
    authToken,
    roomState?.sourceMode,
    roomState?.primaryAudioUrl,
    roomState?.referer,
    primaryRecovery,
  ]);

  // 3. 副流解说挂载
  useEffect(() => {
    const secEl = secondaryAudioRef.current;
    if (!secEl) return;
    const sec = roomState?.secondaryStream;
    if (!sec || roomState?.sourceMode !== 'direct_stream') {
      attachExternalSource(secEl, '', true, undefined, 'secondary', undefined, 0);
      return;
    }
    attachExternalSource(
      secEl,
      sec.streamUrl,
      roomState.mode === 'live',
      sec.referer,
      'secondary',
      secondaryProtocol,
      secondaryNativeDelay
    );
    return () => stopSource.current.secondary?.();
  }, [
    secondaryAudioRef,
    attachExternalSource,
    roomState?.sourceMode,
    roomState?.mode,
    secondaryProtocol,
    secondaryNativeDelay,
    secondaryRecovery,
    roomState?.secondaryStream?.streamUrl,
    roomState?.secondaryStream?.referer,
  ]);

  // 4. Auto-Ducking 语音自动闪避（覆盖主画面、DASH 主音轨与副路解说，vol=0 时同时置 muted=true 确保彻底静音）
  useEffect(() => {
    const factor = autoDucking && isSomeoneSpeaking ? 0.35 : 1.0;
    const primaryVol = Math.max(0, Math.min(1, primaryVolume * factor));
    const primaryMuted = primaryVolume <= 0.001;
    if (videoRef.current) {
      videoRef.current.volume = primaryVol;
      videoRef.current.muted = primaryMuted;
    }
    if (primaryAudioRef.current) {
      primaryAudioRef.current.volume = primaryVol;
      primaryAudioRef.current.muted = primaryMuted;
    }
    const secVol = Math.max(0, Math.min(1, secondaryVolume * factor));
    if (secondaryAudioRef.current) {
      secondaryAudioRef.current.volume = secVol;
      secondaryAudioRef.current.muted = secondaryVolume <= 0.001;
    }
  }, [
    videoRef,
    primaryAudioRef,
    secondaryAudioRef,
    primaryVolume,
    secondaryVolume,
    autoDucking,
    isSomeoneSpeaking,
    roomState?.streamUrl,
    roomState?.primaryAudioUrl,
    roomState?.secondaryStream?.streamUrl,
    primaryRecovery,
    secondaryRecovery,
    identities,
    onStreamExhausted,
  ]);

  const cancelFineNudge = useCallback(() => {
    const active = fineNudgeRef.current;
    if (!active) return;
    window.clearInterval(active.timer);
    fineNudgeRef.current = null;
    if (videoRef.current) videoRef.current.playbackRate = 1.0;
  }, [videoRef]);

  useEffect(() => {
    fineLatencyShiftRef.current = 0;
    return () => cancelFineNudge();
  }, [cancelFineNudge, roomState?.streamUrl, roomState?.sourceMode, roomState?.secondaryStream?.streamUrl, liveOffset]);

  /**
   * Smoothly eliminate sub-2s residual A/V error on primary via playbackRate without keyframe seeks.
   * Mirrors Fy1Sync's rateNudge: silent primary unlocks 0.75x-1.25x; audible primary stays in 0.95x-1.05x.
   */
  const applyFineNudge = useCallback((residualSec: number): boolean => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(residualSec) || Math.abs(residualSec) < 0.04) {
      cancelFineNudge();
      return false;
    }
    const clamped = Math.max(-2.5, Math.min(2.5, residualSec));
    if (fineNudgeRef.current) {
      window.clearInterval(fineNudgeRef.current.timer);
      fineNudgeRef.current = null;
    }
    const state = { remainingSec: clamped, timer: 0, lastWallMs: performance.now() };
    const step = () => {
      const el = videoRef.current;
      if (!el || fineNudgeRef.current !== state) {
        window.clearInterval(state.timer);
        return;
      }
      const now = performance.now();
      const dt = Math.min(0.25, Math.max(0, (now - state.lastWallMs) / 1000));
      state.lastWallMs = now;
      if (el.paused || el.seeking || el.readyState < 2) {
        return;
      }
      const prevRate = el.playbackRate || 1.0;
      const shifted = dt * (prevRate - 1.0);
      if (shifted !== 0) {
        fineLatencyShiftRef.current = Math.max(-3, Math.min(3, fineLatencyShiftRef.current - shifted));
      }
      const nextRemaining = state.remainingSec - shifted;
      if (
        Math.abs(nextRemaining) <= 0.025 ||
        Math.sign(nextRemaining) !== Math.sign(state.remainingSec)
      ) {
        window.clearInterval(state.timer);
        fineNudgeRef.current = null;
        el.playbackRate = 1.0;
        return;
      }
      state.remainingSec = nextRemaining;

      const silent = primaryVolumeRef.current <= 0.001 || el.muted;
      const maxDelta = silent ? 0.24 : 0.05;
      const minDelta = silent ? 0.06 : 0.02;
      // Guard live forward headroom when speeding up so we never stall against the live edge.
      if (nextRemaining > 0) {
        const { end } = getLiveWindow(el, Boolean(flvRef.current));
        const headroom = end - el.currentTime;
        if (end > 0 && headroom < 0.6) {
          window.clearInterval(state.timer);
          fineNudgeRef.current = null;
          el.playbackRate = 1.0;
          return;
        }
      }
      const gain = silent ? 1.2 : 0.25;
      const mag = Math.max(minDelta, Math.min(maxDelta, Math.abs(nextRemaining) * gain));
      const rate = Number((1.0 + (nextRemaining > 0 ? mag : -mag)).toFixed(3));
      if (Math.abs(el.playbackRate - rate) > 0.002) {
        el.playbackRate = rate;
      }
    };
    state.timer = window.setInterval(step, 80);
    fineNudgeRef.current = state;
    step();
    return true;
  }, [videoRef, cancelFineNudge, getLiveWindow]);

  const isPrimarySettled = useCallback(() => {
    const el = videoRef.current;
    if (!el || el.paused || el.seeking || el.readyState < 2) return false;
    return !hlsDelays.current.primary?.holding;
  }, [videoRef]);

  const syncLongHls = useCallback((slot: StreamSlot, el: HTMLVideoElement, target: number,
    playing: boolean, forceSeek: boolean) => {
    const hls = slot === 'primary' ? hlsRef.current : secHlsRef.current;
    const isLocalDvr = Boolean(window.syncstageDesktop?.buildHlsDvrUrl);
    if (hls && !isLocalDvr) {
      // A paused playhead still needs new fragments beyond the default forward-buffer cap
      // when there is no local DVR playlist backing seekable ranges.
      hls.config.maxBufferLength = Math.max(LIVE_HLS_FORWARD_BUFFER[slot], target + 15);
    }
    const previous = hlsDelays.current[slot];
    // For local DVR HLS, `getLiveWindow` exposes the full 150s seekable DVR window;
    // for raw remote HLS without DVR, fall back to the local MSE buffered range.
    const { start, end } = hls && !isLocalDvr ? bufferedWindow(el) : getLiveWindow(el, false);
    const targetChanged = Boolean(previous && Math.abs(previous.target - target) > 0.5);

    const drift = target - (end - el.currentTime);
    const observation = observeDvrDrift(drift, previous?.driftSince, performance.now(),
      playing && !el.seeking && !(slot === 'primary' && fineNudgeRef.current));
    const recover = isLocalDvr && previous?.locked && observation.recover;
    if (
      isLocalDvr &&
      previous?.locked &&
      !recover &&
      !forceSeek &&
      !targetChanged &&
      end > start &&
      el.currentTime >= start + 1.5
    ) {
      previous.driftSince = observation.since;
      if (!(slot === 'primary' && fineNudgeRef.current)) {
        el.playbackRate = 1.0;
      }
      setPlaying(el, playing);
      return target - (end - el.currentTime);
    }

    const plan = planHlsDelay(el.currentTime, start, end, target, previous?.heldAt ?? null,
      forceSeek || targetChanged || Boolean(recover));
    const seek = plan.time !== null && Math.abs(el.currentTime - plan.time) > 0.05;
    const locked = isLocalDvr && !plan.hold && (seek || (plan.drift !== null && Math.abs(plan.drift) <= 2.2));
    hlsDelays.current[slot] = { target, holding: plan.hold, heldAt: plan.hold ? plan.time : null, locked };
    if (plan.hold) setPlaying(el, false);
    if (plan.time !== null && seek) {
      if (slot === 'primary') cancelFineNudge();
      el.currentTime = plan.time;
    }
    if (!(slot === 'primary' && fineNudgeRef.current)) {
      el.playbackRate = plan.hold || seek || locked || plan.drift === null || Math.abs(plan.drift) <= 0.6
        ? 1.0
        : Math.max(0.96, Math.min(1.12, 1 - plan.drift * 0.06));
    }
    if (!plan.hold) setPlaying(el, playing);
    return plan.drift;
  }, [getLiveWindow, cancelFineNudge]);

  const releaseLongHls = useCallback((slot: StreamSlot) => {
    if (!hlsDelays.current[slot]) return false;
    delete hlsDelays.current[slot];
    const hls = slot === 'primary' ? hlsRef.current : secHlsRef.current;
    if (hls) hls.config.maxBufferLength = window.syncstageDesktop?.buildHlsDvrUrl
      ? (slot === 'secondary' && getLowLoad() ? 12 : 30) : LIVE_HLS_FORWARD_BUFFER[slot];
    return true;
  }, []);

  // 5. 定时平滑同步（兼容 VOD 直链、NAS 原盘/实时转码管道、以及 Live 直播）
  const syncNow = useCallback(
    (forceHardSeek = false, pausing = false) => {
      const video = videoRef.current;
      if (!video || !roomState || roomState.sourceMode === 'webrtc_screenshare') {
        setDriftMs(0);
        return;
      }
      if (roomState.sourceMode === 'direct_stream' && !roomState.streamUrl) return;
      if (roomState.sourceMode === 'nas_movie' && !roomState.nasMovie) return;

      const isLiveMode = roomState.sourceMode === 'direct_stream' && roomState.mode === 'live';

      if (!isLiveMode) setPlaying(video, roomState.isPlaying);

      if (roomState.mode === 'vod' || roomState.sourceMode === 'nas_movie') {
        const serverNow = Date.now() + clockOffsetRef.current;
        const elapsed = roomState.isPlaying ? (serverNow - roomState.baseServerTime) / 1000 : 0;
        const target = Math.max(0, roomState.baseMediaTime + elapsed * roomState.playbackRate);

        const nas = roomState.nasMovie;
        const isPipedNas =
          roomState.sourceMode === 'nas_movie' &&
          Boolean(nas && (nas.needsRemux || (!clientIsLan && nas.wanProfile !== 'original')));

        const actualTime = isPipedNas
          ? nasPipeBaseSecRef.current + video.currentTime
          : video.currentTime;

        setCurrentMediaTime(actualTime);
        const reportedDur =
          roomState.sourceMode === 'nas_movie'
            ? roomState.nasMovie?.durationSec || 0
            : Number.isFinite(video.duration) && video.duration > 0
            ? video.duration
            : 0;
        if (reportedDur > 0) setMediaDuration(reportedDur);
        const drift = actualTime - target;
        setDriftMs(Math.round(drift * 1000));

        // Pausing rebases the room clock too. Don't seek (or restart a NAS
        // transcode) when we already stopped within the 50 ms sync tolerance.
        const seekRequired = forceHardSeek && !(pausing && Math.abs(drift) <= 0.05);
        if (seekRequired || Math.abs(drift) > 2.2) {
          if (isPipedNas) {
            if (seekRequired || Date.now() - lastPipeReloadAtRef.current > 3500) {
              loadNasMovieAt(target);
            }
          } else {
            video.currentTime = target;
            video.playbackRate = roomState.playbackRate;
          }
        } else if (Math.abs(drift) > 0.16) {
          const adjust = Math.max(-0.05, Math.min(0.05, -drift * 0.16));
          video.playbackRate = Number((roomState.playbackRate + adjust).toFixed(3));
        } else {
          video.playbackRate = roomState.playbackRate;
        }

        const primaryAudio = primaryAudioRef.current;
        if (primaryAudio && roomState.primaryAudioUrl) {
          if (Math.abs(primaryAudio.currentTime - video.currentTime) > 0.16) {
            primaryAudio.currentTime = video.currentTime;
          }
          primaryAudio.playbackRate = video.playbackRate;
          if (roomState.isPlaying && !video.paused && primaryAudio.paused) {
            primaryAudio.play().catch(() => {});
          } else if ((!roomState.isPlaying || video.paused) && !primaryAudio.paused) {
            primaryAudio.pause();
          }
        }

        const secEl = secondaryAudioRef.current;
        if (secEl && roomState.secondaryStream) {
          const secTarget = Math.max(0, target - roomState.secondaryStream.offsetSec);
          if (Math.abs(secEl.currentTime - secTarget) > 0.4) {
            secEl.currentTime = secTarget;
          }
          if (roomState.isPlaying && secEl.paused) secEl.play().catch(() => {});
          if (!roomState.isPlaying && !secEl.paused) secEl.pause();
        }
      } else {
        const { start: winStart, end: winEnd } = getLiveWindow(video);
        const secEl = roomState.secondaryStream ? secondaryAudioRef.current : null;
        const primaryBaseline = Boolean(window.syncstageDesktop?.buildHlsDvrUrl) &&
          streamTransport(roomState.streamUrl, primaryProtocol) === 'hls'
          ? Math.min(roomState.targetLiveLatencySec || 4, 4)
          : (roomState.targetLiveLatencySec || 8);
        const targetPrimary = Math.max(1.0, primaryBaseline + primaryDelay - primaryNativeDelay + fineLatencyShiftRef.current);
        // Only apply the sliding-playlist cap to short delays.
        const seekable = video.seekable;
        const seekableSpan = seekable.length ? seekable.end(seekable.length - 1) - seekable.start(0) : 0;
        const safeTargetLat = primaryLongHls ? targetPrimary
          : seekableSpan > 2 ? Math.min(targetPrimary, Math.max(2.5, seekableSpan * 0.65))
          : Math.min(targetPrimary, 4);
        const secondaryBaseline = Boolean(window.syncstageDesktop?.buildHlsDvrUrl) &&
          streamTransport(roomState.secondaryStream?.streamUrl || '', secondaryProtocol) === 'hls'
          ? 4 : 2;
        const desiredSecLat = secondaryBaseline + secondaryDelay - secondaryNativeDelay;
        const secondaryReleased = !secondaryLongHls && releaseLongHls('secondary');
        if (secEl && secondaryLongHls) {
          syncLongHls('secondary', secEl, Math.max(1.5, desiredSecLat), roomState.isPlaying, forceHardSeek);
        } else if (secEl && secondaryReleased) {
          setPlaying(secEl, roomState.isPlaying);
        }

        // 本地回播状态：跳过自动追帧，只保护不掉出已回收的后向缓冲起点
        if (localLiveTimeshiftRef.current && !forceHardSeek) {
          if (winEnd > winStart) {
            if (video.currentTime < winStart - 0.4) {
              video.currentTime = winStart + 0.2;
            }
            const behind = Math.max(0, winEnd - video.currentTime);
            setDriftMs(-Math.round(behind * 1000));
            setLiveTimeshift({
              windowStart: winStart,
              windowEnd: winEnd,
              currentTime: Math.max(winStart, Math.min(winEnd, video.currentTime)),
              behindLiveSec: behind + primaryNativeDelay,
              isTimeshifting: true,
              localPaused: localLivePausedRef.current || video.paused,
            });
          }
          return;
        }

        if (primaryLongHls) {
          const drift = syncLongHls('primary', video, targetPrimary, roomState.isPlaying, forceHardSeek);
          if (drift !== null) setDriftMs(Math.round(drift * 1000));
        } else {
          const primaryReleased = releaseLongHls('primary');
          const hlsLat = hlsRef.current?.latency;
          const currentLatency = (typeof hlsLat === 'number' && Number.isFinite(hlsLat) && hlsLat > 0)
            ? hlsLat
            : (winEnd > 0 ? winEnd - video.currentTime : null);
          if (currentLatency !== null) {
            const drift = safeTargetLat - currentLatency;
            setDriftMs(Math.round(drift * 1000));
            if ((forceHardSeek || primaryReleased) && winEnd > winStart) {
              const latency = primaryReleased ? safeTargetLat : Math.min(safeTargetLat, 2.0);
              video.currentTime = Math.max(winStart, winEnd - latency);
              video.playbackRate = 1.0;
            } else if (!fineNudgeRef.current && Math.abs(drift) > 0.6) {
              const forwardBuf = bufferedWindow(video).end - video.currentTime;
              const rawAdjust = Math.max(-0.04, Math.min(0.12, -drift * 0.06));
              const adjust = rawAdjust > 0 && forwardBuf < 2.5 ? 0 : rawAdjust;
              video.playbackRate = Number((1.0 + adjust).toFixed(3));
            } else if (!fineNudgeRef.current) {
              video.playbackRate = 1.0;
            }
          }
          setPlaying(video, roomState.isPlaying);
        }

        const primaryAudio = primaryAudioRef.current;
        if (primaryAudio && roomState.primaryAudioUrl) {
          if (Math.abs(primaryAudio.currentTime - video.currentTime) > 0.16) {
            primaryAudio.currentTime = video.currentTime;
          }
          primaryAudio.playbackRate = video.playbackRate;
          setPlaying(primaryAudio, roomState.isPlaying && !video.paused);
        }

        if (secEl && !secondaryLongHls) {
          setPlaying(secEl, roomState.isPlaying);
          const isSecFlv = Boolean(secFlvRef.current);
          const { start: secStart, end: secEnd } = getLiveWindow(secEl, isSecFlv);
          const secSpan = secEnd - secStart;
          if (secSpan > 0) {
            const secHlsLat = secHlsRef.current?.latency;
            const secLatency = (typeof secHlsLat === 'number' && Number.isFinite(secHlsLat) && secHlsLat > 0)
              ? secHlsLat
              : (secEnd - secEl.currentTime);
            // When secondary does NOT need delay (secondaryDelay === 0, e.g. Douyu commentary
            // is the slower stream), NEVER hard-seek live FLV backwards to chase targetLiveLatencySec.
            // Backward-seeking mpegts.js live FLV flushes MSE audio decoders and causes silence/stalls.
            if (secondaryDelay <= 0.05) {
              if (secLatency > 12 && secEnd > secStart + 2) {
                secEl.currentTime = Math.max(secStart + 0.2, secEnd - 1.5);
                secEl.playbackRate = 1.0;
              } else if (secLatency > 4.5) {
                secEl.playbackRate = 1.04;
              } else {
                secEl.playbackRate = 1.0;
              }
            } else {
              const safeSecLat = secSpan > 2
                ? Math.max(1.5, Math.min(desiredSecLat, Math.max(2.0, secSpan * 0.85)))
                : Math.max(1.5, Math.min(desiredSecLat, 15));
              const secDrift = safeSecLat - secLatency;
              if (!isSecFlv && secSpan > 1.2 && (forceHardSeek || secondaryReleased || Math.abs(secDrift) > 2.2)) {
                secEl.currentTime = Math.max(secStart + 0.2, Math.min(secEnd - 0.8, secEnd - safeSecLat));
                secEl.playbackRate = 1.0;
              } else if (Math.abs(secDrift) > 0.35) {
                const secFwd = bufferedWindow(secEl).end - secEl.currentTime;
                const rawSecAdj = Math.max(-0.08, Math.min(0.14, -secDrift * 0.08));
                const secAdj = rawSecAdj > 0 && secFwd < 2.0 ? 0 : rawSecAdj;
                secEl.playbackRate = Number((1.0 + secAdj).toFixed(3));
              } else {
                secEl.playbackRate = 1.0;
              }
            }
          }
        }
      }
    },
    [videoRef, primaryAudioRef, secondaryAudioRef, roomState, clientIsLan, loadNasMovieAt, getLiveWindow,
      liveOffset, primaryDelay, primaryNativeDelay, secondaryNativeDelay, primaryLongHls, secondaryLongHls,
      syncLongHls, releaseLongHls]
  );

  // 本地直播进度条拖拽回播（仅影响本机播放位置，不打扰房间内其他观众）
  const seekLiveLocal = useCallback(
    (targetSec: number) => {
      const video = videoRef.current;
      const curState = roomStateRef.current;
      if (!video || !curState || curState.sourceMode !== 'direct_stream' || curState.mode !== 'live') {
        return;
      }
      const { start, end } = getLiveWindow(video);
      if (end <= start) return;

      const clamped = Math.max(start, Math.min(Math.max(start, end - 0.6), targetSec));
      const behind = Math.max(0, end - clamped);
      const backToLive = behind <= 2.2 && !localLivePausedRef.current;

      releaseLongHls('primary');
      localLiveTimeshiftRef.current = !backToLive;
      video.currentTime = clamped;
      video.playbackRate = 1.0;

      const primaryAudio = primaryAudioRef.current;
      if (primaryAudio && curState.primaryAudioUrl) {
        primaryAudio.currentTime = clamped;
        primaryAudio.playbackRate = 1.0;
      }

      if (!localLivePausedRef.current && video.paused) {
        video.play().catch(() => {});
      }

      setLiveTimeshift({
        windowStart: start,
        windowEnd: end,
        currentTime: clamped,
        behindLiveSec: behind + primaryNativeDelay,
        isTimeshifting: localLiveTimeshiftRef.current,
        localPaused: localLivePausedRef.current,
      });
    },
    [videoRef, primaryAudioRef, getLiveWindow, primaryNativeDelay, releaseLongHls]
  );

  // 本地直播暂停/继续（暂停时自动进入回播状态，方便慢看精彩瞬间）
  const toggleLocalLivePause = useCallback(() => {
    const video = videoRef.current;
    const curState = roomStateRef.current;
    if (!video || !curState || curState.sourceMode !== 'direct_stream' || curState.mode !== 'live') {
      return;
    }
    const { start, end } = getLiveWindow(video);
    const wasHeld = hlsDelays.current.primary?.holding;
    releaseLongHls('primary');
    if (!video.paused || wasHeld) {
      localLivePausedRef.current = true;
      localLiveTimeshiftRef.current = true;
      video.pause();
      primaryAudioRef.current?.pause();
    } else {
      localLivePausedRef.current = false;
      const behind = end > start ? Math.max(0, end - video.currentTime) : 0;
      localLiveTimeshiftRef.current = behind > 2.2;
      video.play().catch(() => {});
      if (primaryAudioRef.current && curState.primaryAudioUrl) {
        primaryAudioRef.current.currentTime = video.currentTime;
        primaryAudioRef.current.play().catch(() => {});
      }
    }
    const behindNow = end > start ? Math.max(0, end - video.currentTime) : 0;
    setLiveTimeshift({
      windowStart: start,
      windowEnd: end,
      currentTime: end > start ? Math.max(start, Math.min(end, video.currentTime)) : 0,
      behindLiveSec: behindNow + primaryNativeDelay,
      isTimeshifting: localLiveTimeshiftRef.current,
      localPaused: localLivePausedRef.current,
    });
  }, [videoRef, primaryAudioRef, getLiveWindow, primaryNativeDelay, releaseLongHls]);

  // 立即跳至最新实时直播前沿（同时用于「仅自己回实时」和服务端广播的「全员刷新至最新」）
  const jumpToLiveEdge = useCallback(
    (allowReload = true) => {
      const video = videoRef.current;
      const curState = roomStateRef.current;
      if (!video || !curState) return;

      localLiveTimeshiftRef.current = false;
      localLivePausedRef.current = false;
      fineLatencyShiftRef.current = 0;
      cancelFineNudge();

      if (curState.sourceMode !== 'direct_stream' || curState.mode !== 'live') {
        syncNow(true);
        return;
      }
      if (!curState.streamUrl) return;

      const { start, end } = getLiveWindow(video);
      if (allowReload && (video.readyState < 2 || end <= start || primaryError)) {
        recoverStream('primary');
        return;
      }
      if (primaryLongHls || secondaryLongHls) {
        syncNow(true);
        return;
      }

      let target = Math.max(start, end - 1.5);
      const hlsSyncPos = hlsRef.current?.liveSyncPosition;
      if (typeof hlsSyncPos === 'number' && Number.isFinite(hlsSyncPos) && hlsSyncPos >= start && hlsSyncPos <= end) {
        target = Math.max(hlsSyncPos, end - 2.5);
      }

      video.currentTime = target;
      video.playbackRate = 1.0;
      video.play().catch(() => {});

      const primaryAudio = primaryAudioRef.current;
      if (primaryAudio && curState.primaryAudioUrl) {
        primaryAudio.currentTime = target;
        primaryAudio.playbackRate = 1.0;
        primaryAudio.play().catch(() => {});
      }

      // 副路解说也同步拉齐至最新实时前沿（FLV 跳过硬 seek 避免清空音频解码器导致无声）
      const secEl = secondaryAudioRef.current;
      if (secEl && curState.secondaryStream && !secFlvRef.current) {
        const { start: secStart, end: secEnd } = getLiveWindow(secEl, false);
        if (secEnd > secStart) {
          const offset = primaryNativeDelay + liveOffset - secondaryNativeDelay;
          const secTarget = Math.max(secStart + 0.2, Math.min(secEnd - 0.8, secEnd - Math.max(1.5, 1.5 + offset)));
          secEl.currentTime = secTarget;
          secEl.playbackRate = 1.0;
          secEl.play().catch(() => {});
        }
      }

      setLiveTimeshift({
        windowStart: start,
        windowEnd: end,
        currentTime: target,
        behindLiveSec: Math.max(0, end - target) + primaryNativeDelay,
        isTimeshifting: false,
        localPaused: false,
      });
      setDriftMs(0);
    },
    [videoRef, primaryAudioRef, secondaryAudioRef, getLiveWindow, syncNow, cancelFineNudge, primaryError, recoverStream, liveOffset,
      primaryNativeDelay, secondaryNativeDelay, primaryLongHls, secondaryLongHls]
  );

  // 高频（500ms）更新点播进度条与直播回播窗口，让进度条滑动丝滑顺畅
  useEffect(() => {
    const timer = setInterval(() => {
      const video = videoRef.current;
      const curState = roomStateRef.current;
      if (!video || !curState || curState.sourceMode === 'webrtc_screenshare') return;

      if (curState.mode === 'vod' || curState.sourceMode === 'nas_movie') {
        const nas = curState.nasMovie;
        const isPipedNas =
          curState.sourceMode === 'nas_movie' &&
          Boolean(nas && (nas.needsRemux || (!clientIsLan && nas.wanProfile !== 'original')));
        const actual = isPipedNas ? nasPipeBaseSecRef.current + video.currentTime : video.currentTime;
        if (Number.isFinite(actual)) setCurrentMediaTime(actual);
        const dur =
          curState.sourceMode === 'nas_movie'
            ? curState.nasMovie?.durationSec || 0
            : Number.isFinite(video.duration) && video.duration > 0
            ? video.duration
            : 0;
        if (dur > 0) setMediaDuration(dur);
        return;
      }

      if (curState.sourceMode === 'direct_stream' && curState.mode === 'live' && curState.streamUrl) {
        const { start, end } = getLiveWindow(video);
        if (end > start) {
          if (localLiveTimeshiftRef.current && video.currentTime < start - 0.4) {
            video.currentTime = start + 0.2;
          }
          const clampedNow = Math.max(start, Math.min(end, video.currentTime));
          const behind = Math.max(0, end - clampedNow);
          setLiveTimeshift({
            windowStart: start,
            windowEnd: end,
            currentTime: clampedNow,
            behindLiveSec: behind + primaryNativeDelay,
            isTimeshifting: localLiveTimeshiftRef.current,
            localPaused: localLivePausedRef.current || video.paused,
          });
        }
      }
    }, background ? 1500 : lowLoad ? 350 : 150);
    return () => clearInterval(timer);
  }, [videoRef, clientIsLan, getLiveWindow, primaryNativeDelay, background, lowLoad]);

  // 当房主暂停/继续/拖拽进度/修改副路偏移时立即同步；若 baseMediaTime 显式变化则强制硬跳转（避免 ≤2.2s 微调不立即跳）
  const prevBaseMediaRef = useRef<number | undefined>(undefined);
  const wasPlayingRef = useRef(false);
  useEffect(() => {
    const mediaTimeChanged =
      prevBaseMediaRef.current !== undefined &&
      roomState?.baseMediaTime !== undefined &&
      Math.abs(roomState.baseMediaTime - prevBaseMediaRef.current) > 0.05;
    prevBaseMediaRef.current = roomState?.baseMediaTime;
    const pausing = wasPlayingRef.current && roomState?.isPlaying === false;
    wasPlayingRef.current = !!roomState?.isPlaying;
    syncNow(mediaTimeChanged, pausing);
  }, [
    roomState?.isPlaying,
    roomState?.baseMediaTime,
    roomState?.baseServerTime,
    roomState?.playbackRate,
    roomState?.mode === 'live' ? liveOffset : rawOffset,
    syncNow,
  ]);

  useEffect(() => {
    const timer = setInterval(() => syncNow(false), 2000);
    return () => clearInterval(timer);
  }, [syncNow]);

  useEffect(() => {
    if (!socket) return;
    const timer = setInterval(() => {
      socket.emit('player:report', { driftMs: driftMsRef.current });
    }, 3000);
    return () => clearInterval(timer);
  }, [socket]);

  useEffect(() => {
    const sample = (el: HTMLVideoElement | null, hls: Hls | null, flv: boolean,
      nativeDelay: number, fallback: number) => {
      if (!el || el.paused || el.seeking || el.readyState < 2) return null;
      const { start, end } = getLiveWindow(el, flv);
      const latency = hls && Number.isFinite(hls.latency) && hls.latency > 0
        ? hls.latency : end > start ? end - el.currentTime : fallback;
      return Math.round((Math.max(0, latency) + nativeDelay) * 1000);
    };
    const update = () => {
      const state = roomStateRef.current;
      const live = state?.sourceMode === 'direct_stream' && state.mode === 'live';
      const baseline = state?.targetLiveLatencySec || 8;
      const primary = live && state.streamUrl ? sample(videoRef.current, hlsRef.current,
        Boolean(flvRef.current), primaryNativeDelay, baseline + primaryDelay - primaryNativeDelay) : null;
      const secondary = live && state.secondaryStream ? sample(secondaryAudioRef.current, secHlsRef.current,
        Boolean(secFlvRef.current), secondaryNativeDelay, baseline + secondaryDelay - secondaryNativeDelay) : null;
      setDanmakuDelayMs((previous) => previous.primary === primary && previous.secondary === secondary
        ? previous : { primary, secondary });
    };
    update();
    const timer = window.setInterval(update, background ? 1500 : lowLoad ? 350 : 150);
    return () => window.clearInterval(timer);
  }, [getLiveWindow, videoRef, secondaryAudioRef, primaryDelay, secondaryDelay, primaryNativeDelay, secondaryNativeDelay, background, lowLoad]);

  return {
    roomTime: () => soundOffset.current == null ? undefined : Date.now()+soundOffset.current,
    driftMs,
    currentMediaTime,
    mediaDuration,
    liveTimeshift,
    syncNow,
    seekLiveLocal,
    toggleLocalLivePause,
    jumpToLiveEdge,
    streamError: primaryError || secondaryError,
    recoverStream,
    applyFineNudge,
    cancelFineNudge,
    isPrimarySettled,
    nativeDelaySec: { primary: primaryNativeDelay, secondary: secondaryNativeDelay },
    danmakuDelayMs,
  };
}
