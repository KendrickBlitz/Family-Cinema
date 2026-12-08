import { useEffect, useRef, useState, useCallback } from 'react';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import type { Socket } from 'socket.io-client';
import type { RoomStateSnapshot } from '../types';

interface UseSyncPlayerParams {
  serverUrl: string;
  authToken: string;
  clientIsLan: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  secondaryAudioRef: React.RefObject<HTMLVideoElement | null>;
  socket: Socket | null;
  roomState: RoomStateSnapshot | null;
  primaryVolume: number;
  secondaryVolume: number;
  autoDucking: boolean;
  isSomeoneSpeaking: boolean;
}

export function useSyncPlayer({
  serverUrl,
  authToken,
  clientIsLan,
  videoRef,
  secondaryAudioRef,
  socket,
  roomState,
  primaryVolume,
  secondaryVolume,
  autoDucking,
  isSomeoneSpeaking,
}: UseSyncPlayerParams) {
  const hlsRef = useRef<Hls | null>(null);
  const flvRef = useRef<mpegts.Player | null>(null);
  const secHlsRef = useRef<Hls | null>(null);
  const secFlvRef = useRef<mpegts.Player | null>(null);

  const clockOffsetRef = useRef<number>(0);
  // 当 NAS 走 FFmpeg 管道实时转封装/限流 (?start=X) 时，记录当前流起点偏移秒数
  const nasPipeBaseSecRef = useRef<number>(0);
  const lastPipeReloadAtRef = useRef<number>(0);

  const [driftMs, setDriftMs] = useState<number>(0);
  const [currentMediaTime, setCurrentMediaTime] = useState<number>(0);
  const [streamError, setStreamError] = useState<string | null>(null);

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

  const attachExternalSource = useCallback(
    (
      el: HTMLVideoElement,
      url: string,
      isLive: boolean,
      targetLatencySec: number,
      referer: string | undefined,
      slot: 'primary' | 'secondary'
    ) => {
      if (slot === 'primary') {
        hlsRef.current?.destroy();
        hlsRef.current = null;
        flvRef.current?.destroy();
        flvRef.current = null;
        nasPipeBaseSecRef.current = 0;
        setStreamError(null);
      } else {
        secHlsRef.current?.destroy();
        secHlsRef.current = null;
        secFlvRef.current?.destroy();
        secFlvRef.current = null;
      }

      // 清理旧字幕轨
      Array.from(el.querySelectorAll('track')).forEach((t) => t.remove());

      if (!url) {
        el.removeAttribute('src');
        el.load();
        return;
      }

      // 若是服务端相对代理路径 (/api/stream/proxy?...)，使用当前客户端自己的 serverUrl 与 authToken 拼接
      let resolvedUrl = url;
      if (resolvedUrl.startsWith('/api/stream/proxy')) {
        const sep = resolvedUrl.includes('?') ? '&' : '?';
        resolvedUrl = `${serverUrl}${resolvedUrl}${
          resolvedUrl.includes('token=') ? '' : `${sep}token=${encodeURIComponent(authToken)}`
        }`;
      }

      if (referer) {
        window.syncstageDesktop?.setRefererRule({ url: resolvedUrl, referer });
        window.postMessage({ type: 'SYNCSTAGE_SET_REFERER', url: resolvedUrl, referer }, '*');
      }

      el.crossOrigin = 'anonymous';
      const lower = resolvedUrl.toLowerCase();
      const isFlvOrTs = lower.includes('.flv') || (lower.endsWith('.ts') && !lower.includes('.m3u8'));
      const isHls = lower.includes('.m3u8') || lower.includes('%2em3u8');

      if (isFlvOrTs && mpegts.isSupported()) {
        const player = mpegts.createPlayer(
          {
            type: lower.includes('.flv') ? 'flv' : 'mse',
            isLive,
            url: resolvedUrl,
          },
          {
            enableWorker: true,
            liveBufferLatencyChasing: isLive,
            liveBufferLatencyMaxLatency: targetLatencySec + 3,
            liveBufferLatencyMinRemain: Math.max(1.5, targetLatencySec - 2),
          }
        );
        player.attachMediaElement(el);
        player.load();
        player.play()?.catch(() => {});
        player.on(mpegts.Events.ERROR, (_t, detail) => {
          if (slot === 'primary') {
            setStreamError(`FLV/TS 拉流失败 (${detail})，若源站有防盗链请勾选「经本机防盗链代理」或使用桌面端`);
          }
        });
        if (slot === 'primary') flvRef.current = player;
        else secFlvRef.current = player;
      } else if (isHls && Hls.isSupported()) {
        const hls = new Hls({
          lowLatencyMode: isLive,
          enableWorker: true,
          backBufferLength: 30,
          maxBufferLength: isLive ? 15 : 30,
          liveSyncDurationCount: 3,
          liveMaxLatencyDurationCount: 8,
        });
        hls.loadSource(resolvedUrl);
        hls.attachMedia(el);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          el.play().catch(() => {});
        });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            hls.startLoad();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
          } else if (slot === 'primary') {
            setStreamError(`HLS 拉流受阻 (${data.details})，请勾选「经本机防盗链代理」或切换线路`);
          }
        });
        if (slot === 'primary') hlsRef.current = hls;
        else secHlsRef.current = hls;
      } else {
        el.src = resolvedUrl;
        el.load();
        el.play().catch(() => {});
      }
    },
    [serverUrl, authToken]
  );

  // 挂载家庭 Linux NAS 影片（自动区分 HTTP 206 原盘直出与 FFmpeg 管道转封装/外网限流，并自动挂载 WebVTT 字幕）
  const loadNasMovieAt = useCallback(
    (startSec: number) => {
      const video = videoRef.current;
      const nas = roomState?.nasMovie;
      if (!video || !nas || !serverUrl || !authToken) return;

      hlsRef.current?.destroy();
      hlsRef.current = null;
      flvRef.current?.destroy();
      flvRef.current = null;
      setStreamError(null);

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
      if (roomState?.isPlaying) {
        video.play().catch(() => {});
      }
    },
    [videoRef, roomState?.nasMovie, roomState?.isPlaying, serverUrl, authToken, clientIsLan]
  );

  // 2. 主画面信号源切换（外部直链 vs NAS 电影 vs WebRTC 投屏）
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !roomState) return;

    if (roomState.sourceMode === 'webrtc_screenshare') {
      hlsRef.current?.destroy();
      hlsRef.current = null;
      flvRef.current?.destroy();
      flvRef.current = null;
      setStreamError(null);
      return;
    }

    if (roomState.sourceMode === 'nas_movie' && roomState.nasMovie) {
      const serverNow = Date.now() + clockOffsetRef.current;
      const elapsed = roomState.isPlaying ? (serverNow - roomState.baseServerTime) / 1000 : 0;
      const initialTarget = Math.max(0, roomState.baseMediaTime + elapsed * roomState.playbackRate);
      loadNasMovieAt(initialTarget);
      return;
    }

    attachExternalSource(
      video,
      roomState.streamUrl,
      roomState.mode === 'live',
      roomState.targetLiveLatencySec || 8,
      roomState.referer,
      'primary'
    );
  }, [
    videoRef,
    attachExternalSource,
    loadNasMovieAt,
    roomState?.sourceMode,
    roomState?.streamUrl,
    roomState?.mode,
    roomState?.referer,
    roomState?.targetLiveLatencySec,
    roomState?.nasMovie?.ticket,
    roomState?.nasMovie?.wanProfile,
  ]);

  // 3. 副流解说挂载
  useEffect(() => {
    const secEl = secondaryAudioRef.current;
    if (!secEl) return;
    const sec = roomState?.secondaryStream;
    if (!sec || roomState?.sourceMode !== 'direct_stream') {
      attachExternalSource(secEl, '', true, 8, undefined, 'secondary');
      return;
    }
    attachExternalSource(
      secEl,
      sec.streamUrl,
      roomState.mode === 'live',
      (roomState.targetLiveLatencySec || 8) + sec.offsetSec,
      sec.referer,
      'secondary'
    );
  }, [
    secondaryAudioRef,
    attachExternalSource,
    roomState?.sourceMode,
    roomState?.mode,
    roomState?.targetLiveLatencySec,
    roomState?.secondaryStream?.streamUrl,
    roomState?.secondaryStream?.referer,
  ]);

  // 4. Auto-Ducking 语音自动闪避
  useEffect(() => {
    const factor = autoDucking && isSomeoneSpeaking ? 0.35 : 1.0;
    if (videoRef.current) {
      videoRef.current.volume = Math.max(0, Math.min(1, primaryVolume * factor));
    }
    if (secondaryAudioRef.current) {
      secondaryAudioRef.current.volume = Math.max(0, Math.min(1, secondaryVolume * factor));
    }
  }, [videoRef, secondaryAudioRef, primaryVolume, secondaryVolume, autoDucking, isSomeoneSpeaking]);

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

      if (roomState.isPlaying && video.paused) {
        video.play().catch(() => {});
      } else if (!roomState.isPlaying && !video.paused) {
        video.pause();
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
        let currentLatency: number | null = null;
        if (hlsRef.current && typeof hlsRef.current.latency === 'number') {
          currentLatency = hlsRef.current.latency;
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
          const safeTargetLat =
            seekableSpan > 2
              ? Math.min(roomState.targetLiveLatencySec || 8, Math.max(2.5, seekableSpan * 0.65))
              : Math.min(roomState.targetLiveLatencySec || 8, 4);

          const drift = safeTargetLat - currentLatency;
          setDriftMs(Math.round(drift * 1000));

          if (forceHardSeek && video.seekable.length > 0) {
            const liveEdge = video.seekable.end(video.seekable.length - 1);
            video.currentTime = Math.max(0, liveEdge - safeTargetLat);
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
        }
      }
    },
    [videoRef, secondaryAudioRef, roomState, clientIsLan, loadNasMovieAt]
  );

  useEffect(() => {
    const timer = setInterval(() => syncNow(false), 2000);
    return () => clearInterval(timer);
  }, [syncNow]);

  useEffect(() => {
    if (!socket) return;
    const timer = setInterval(() => {
      socket.emit('player:report', { driftMs });
    }, 3000);
    return () => clearInterval(timer);
  }, [socket, driftMs]);

  return { driftMs, currentMediaTime, syncNow, streamError };
}
