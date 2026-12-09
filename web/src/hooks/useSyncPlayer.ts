import { useEffect, useRef, useState, useCallback } from 'react';
import Hls from 'hls.js';
import type Mpegts from 'mpegts.js';
import type { Socket } from 'socket.io-client';
import type { RoomStateSnapshot, StreamIdentity, StreamSlot } from '../types';
import { streamTransport, unwrapProxyUrl } from '../utils/streamSelection';
import { monitorStream } from '../utils/streamReconnect';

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
  const flvRef = useRef<Mpegts.Player | null>(null);
  const secHlsRef = useRef<Hls | null>(null);
  const secFlvRef = useRef<Mpegts.Player | null>(null);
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
  const localLiveTimeshiftRef = useRef<boolean>(false);
  const localLivePausedRef = useRef<boolean>(false);
  const [liveTimeshift, setLiveTimeshift] = useState<LiveTimeshiftState>(EMPTY_LIVE_TIMESHIFT);

  // 安全获取直播流的可回播区间 [start, end]（FLV 严格限制在内存 buffered 区间内，HLS 结合 backBuffer + seekable）
  const getLiveWindow = useCallback((video: HTMLVideoElement, flv = Boolean(flvRef.current)): { start: number; end: number } => {
    let bufStart = NaN;
    let bufEnd = NaN;
    if (video.buffered && video.buffered.length > 0) {
      const lastIdx = video.buffered.length - 1;
      bufStart = video.buffered.start(lastIdx);
      bufEnd = video.buffered.end(lastIdx);
    }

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
    const candidatesStart = [seekStart, bufStart].filter((v) => Number.isFinite(v) && v >= 0);
    const rawStart = candidatesStart.length > 0 ? Math.min(...candidatesStart) : 0;
    if (end <= rawStart) return { start: 0, end: 0 };
    const margin = end - rawStart > 1.5 ? 0.3 : 0;
    return { start: rawStart + margin, end };
  }, []);

  // 1. NTP 5 轮最小 RTT 时钟校准
  useEffect(() => {
    if (!socket) return;
    const samples: Array<{ rtt: number; offset: number }> = [];

    const onPong = (data: { clientTime: number; serverTime: number }) => {
      const now = Date.now();
      const rtt = now - data.clientTime;
      const offset = data.serverTime - (data.clientTime + rtt / 2);
      samples.push({ rtt, offset });
      if (samples.length >= 5) {
        samples.sort((a, b) => a.rtt - b.rtt);
        clockOffsetRef.current = samples[0].offset;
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
      setLiveTimeshift(EMPTY_LIVE_TIMESHIFT);
    }
    setDanmakuDelayMs((previous) => ({ ...previous, [slot]: null }));

    const clearMedia = () => {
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
      (!isPrimary || !localLivePausedRef.current);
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
    const cleanup = () => {
      active = false;
      monitor?.dispose();
      el.removeEventListener('error', onError);
      clearMedia();
      delete stopSource.current[slot];
    };

    async function connect() {
      const version = ++generation;
      const isCurrent = () => active && generation === version;
      clearMedia();
      try {
        const requestReferer = referer || unwrapProxyUrl(url).referer || undefined;
        const playbackUrl = nativeDelay
          ? window.syncstageDesktop!.buildTimeshiftUrl!(resolvedUrl, nativeDelay, requestReferer)
          : resolvedUrl;
        if (requestReferer && !nativeDelay) {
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
            lowLatencyMode: isLive,
            enableWorker: true,
            backBufferLength: isLive ? (isPrimary ? 180 : 60) : 30,
            maxBufferLength: isLive ? (isPrimary ? 20 : 15) : 30,
            maxMaxBufferLength: isLive ? 180 : 60,
            liveSyncDurationCount: 3,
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
    if (transport !== 'native') {
      monitor = monitorStream({ video: el, reconnect: () => void connect(), exhausted, shouldPlay, nativeDelay });
    }
    void connect();
  }, [serverUrl, authToken]);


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
      const sep = resolvedUrl.includes('?') ? '&' : '?';
      resolvedUrl = `${serverUrl}${resolvedUrl}${
        resolvedUrl.includes('token=') ? '' : `${sep}token=${encodeURIComponent(authToken)}`
      }`;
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

  // 4. Auto-Ducking 语音自动闪避（覆盖主画面、DASH 主音轨与副路解说）
  useEffect(() => {
    const factor = autoDucking && isSomeoneSpeaking ? 0.35 : 1.0;
    const primaryVol = Math.max(0, Math.min(1, primaryVolume * factor));
    if (videoRef.current) {
      videoRef.current.volume = primaryVol;
    }
    if (primaryAudioRef.current) {
      primaryAudioRef.current.volume = primaryVol;
    }
    if (secondaryAudioRef.current) {
      secondaryAudioRef.current.volume = Math.max(0, Math.min(1, secondaryVolume * factor));
    }
  }, [
    videoRef,
    primaryAudioRef,
    secondaryAudioRef,
    primaryVolume,
    secondaryVolume,
    autoDucking,
    isSomeoneSpeaking,
  identities,
  onStreamExhausted,
  ]);

  // 5. 定时平滑同步（兼容 VOD 直链、NAS 原盘/实时转码管道、以及 Live 直播）
  const syncNow = useCallback(
    (forceHardSeek = false) => {
      const video = videoRef.current;
      if (!video || !roomState || roomState.sourceMode === 'webrtc_screenshare') {
        setDriftMs(0);
        return;
      }
      if (roomState.sourceMode === 'direct_stream' && !roomState.streamUrl) return;
      if (roomState.sourceMode === 'nas_movie' && !roomState.nasMovie) return;

      const isLiveMode = roomState.sourceMode === 'direct_stream' && roomState.mode === 'live';

      // 直播本地回播模式下，尊重用户本机的播放/暂停与回播位置，不被定时同步强行打断
      if (!isLiveMode || !localLiveTimeshiftRef.current) {
        if (roomState.isPlaying && video.paused) {
          video.play().catch(() => {});
        } else if (!roomState.isPlaying && !video.paused) {
          video.pause();
        }
      }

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

        if (forceHardSeek || Math.abs(drift) > 2.2) {
          if (isPipedNas) {
            if (forceHardSeek || Date.now() - lastPipeReloadAtRef.current > 3500) {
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

        let currentLatency: number | null = null;
        if (hlsRef.current && typeof hlsRef.current.latency === 'number') {
          currentLatency = hlsRef.current.latency;
        } else if (winEnd > 0) {
          currentLatency = winEnd - video.currentTime;
        } else if (video.seekable && video.seekable.length > 0) {
          const liveEdge = video.seekable.end(video.seekable.length - 1);
          if (Number.isFinite(liveEdge) && liveEdge > 0) {
            currentLatency = liveEdge - video.currentTime;
          }
        }

        if (currentLatency !== null) {
          // 保护短滑动窗口直播源（如 B 站 fMP4 HLS 窗口仅 4~6 秒）：
          // 目标延迟绝不超过当前可用 seekable 窗口的 65%，避免人为减速掉出播放列表尾部造成反复卡顿
          let seekableSpan = 0;
          if (video.seekable && video.seekable.length > 0) {
            seekableSpan =
              video.seekable.end(video.seekable.length - 1) - video.seekable.start(0);
          }
          const targetPrimary = (roomState.targetLiveLatencySec || 8) + primaryDelay - primaryNativeDelay;
          const safeTargetLat =
            seekableSpan > 2
              ? Math.min(targetPrimary, Math.max(2.5, seekableSpan * 0.65))
              : Math.min(targetPrimary, 4);

          const drift = safeTargetLat - currentLatency;
          setDriftMs(Math.round(drift * 1000));

          if (forceHardSeek && winEnd > winStart) {
            const targetEdge = Math.max(winStart, winEnd - Math.min(safeTargetLat, 2.0));
            video.currentTime = targetEdge;
            video.playbackRate = 1.0;
          } else if (Math.abs(drift) > 0.6) {
            // 仅在有足够前向缓冲时才微减速，防止缓冲耗尽卡顿
            let forwardBuf = 0;
            if (video.buffered && video.buffered.length > 0) {
              forwardBuf = video.buffered.end(video.buffered.length - 1) - video.currentTime;
            }
            const rawAdjust = Math.max(-0.04, Math.min(0.12, -drift * 0.06));
            const adjust = rawAdjust < 0 && forwardBuf < 2.5 ? 0 : rawAdjust;
            video.playbackRate = Number((1.0 + adjust).toFixed(3));
          } else {
            video.playbackRate = 1.0;
          }

          // 若直播流也存在独立伴随音轨则同步锁步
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

          // 同步副路解说直播流（按房主设定的 offsetSec 实时对齐主画面，支持 ±0.5s/±5s 与视觉自动对齐）
          const secEl = secondaryAudioRef.current;
          if (secEl && roomState.secondaryStream) {
            if (roomState.isPlaying && secEl.paused) secEl.play().catch(() => {});
            if (!roomState.isPlaying && !secEl.paused) secEl.pause();
            const { start: secStart, end: secEnd } = getLiveWindow(secEl, Boolean(secFlvRef.current));
            const secSpan = secEnd - secStart;
            if (secSpan > 0) {
              const secLatency = secHlsRef.current?.latency || secEnd - secEl.currentTime;
              const desiredSecLat = safeTargetLat + primaryNativeDelay + liveOffset - secondaryNativeDelay;
              const safeSecLat =
                secSpan > 2
                  ? Math.max(1.5, Math.min(desiredSecLat, Math.max(2.0, secSpan * 0.85)))
                  : Math.max(1.5, Math.min(desiredSecLat, 15));
              const secDrift = safeSecLat - secLatency;
              if (secSpan > 1.2 && (forceHardSeek || Math.abs(secDrift) > 2.2)) {
                secEl.currentTime = Math.max(secStart + 0.2, Math.min(secEnd - 0.8, secEnd - safeSecLat));
                secEl.playbackRate = 1.0;
              } else if (Math.abs(secDrift) > 0.35) {
                let secFwd = 0;
                if (secEl.buffered && secEl.buffered.length > 0) {
                  secFwd = secEl.buffered.end(secEl.buffered.length - 1) - secEl.currentTime;
                }
                const rawSecAdj = Math.max(-0.08, Math.min(0.14, -secDrift * 0.08));
                const secAdj = rawSecAdj < 0 && secFwd < 2.0 ? 0 : rawSecAdj;
                secEl.playbackRate = Number((1.0 + secAdj).toFixed(3));
              } else {
                secEl.playbackRate = 1.0;
              }
            }
          }
        }
      }
    },
    [videoRef, primaryAudioRef, secondaryAudioRef, roomState, clientIsLan, loadNasMovieAt, getLiveWindow, liveOffset, primaryDelay, primaryNativeDelay, secondaryNativeDelay]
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
    [videoRef, primaryAudioRef, getLiveWindow, primaryNativeDelay]
  );

  // 本地直播暂停/继续（暂停时自动进入回播状态，方便慢看精彩瞬间）
  const toggleLocalLivePause = useCallback(() => {
    const video = videoRef.current;
    const curState = roomStateRef.current;
    if (!video || !curState || curState.sourceMode !== 'direct_stream' || curState.mode !== 'live') {
      return;
    }
    const { start, end } = getLiveWindow(video);
    if (!video.paused) {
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
  }, [videoRef, primaryAudioRef, getLiveWindow, primaryNativeDelay]);

  // 立即跳至最新实时直播前沿（同时用于「仅自己回实时」和服务端广播的「全员刷新至最新」）
  const jumpToLiveEdge = useCallback(
    (allowReload = true) => {
      const video = videoRef.current;
      const curState = roomStateRef.current;
      if (!video || !curState) return;

      localLiveTimeshiftRef.current = false;
      localLivePausedRef.current = false;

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

      // 副路解说也同步拉齐至最新实时前沿
      const secEl = secondaryAudioRef.current;
      if (secEl && curState.secondaryStream && secEl.seekable && secEl.seekable.length > 0) {
        const secStart = secEl.seekable.start(0);
        const secEnd = secEl.seekable.end(secEl.seekable.length - 1);
        const offset = primaryNativeDelay + liveOffset - secondaryNativeDelay;
        const secTarget = Math.max(secStart + 0.2, Math.min(secEnd - 0.8, secEnd - Math.max(1.5, 1.5 + offset)));
        secEl.currentTime = secTarget;
        secEl.playbackRate = 1.0;
        secEl.play().catch(() => {});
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
    [videoRef, primaryAudioRef, secondaryAudioRef, getLiveWindow, syncNow, primaryError, recoverStream, liveOffset, primaryNativeDelay, secondaryNativeDelay]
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
      // 150ms 高频更新点播进度条与直播回播窗口，让进度条滑动丝滑顺畅
    }, 150);
    return () => clearInterval(timer);
  }, [videoRef, clientIsLan, getLiveWindow, primaryNativeDelay]);

  // 当房主暂停/继续/拖拽进度/修改副路偏移时立即同步；若 baseMediaTime 显式变化则强制硬跳转（避免 ≤2.2s 微调不立即跳）
  const prevBaseMediaRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    const mediaTimeChanged =
      prevBaseMediaRef.current !== undefined &&
      roomState?.baseMediaTime !== undefined &&
      Math.abs(roomState.baseMediaTime - prevBaseMediaRef.current) > 0.05;
    prevBaseMediaRef.current = roomState?.baseMediaTime;
    syncNow(mediaTimeChanged);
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
    const timer = window.setInterval(update, 150);
    return () => window.clearInterval(timer);
  }, [getLiveWindow, videoRef, secondaryAudioRef, primaryDelay, secondaryDelay, primaryNativeDelay, secondaryNativeDelay]);

  return {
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
    nativeDelaySec: { primary: primaryNativeDelay, secondary: secondaryNativeDelay },
    danmakuDelayMs,
  };
}
