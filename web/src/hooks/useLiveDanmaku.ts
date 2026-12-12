import { useEffect, useRef, useState } from 'react';
import type { ChatMessageItem, LiveDanmakuItem, LiveDanmakuStatusEvent, StreamIdentity, StreamSlot } from '../types';
import { platformFromRoomUrl } from '../utils/streamSelection';
import { useBackgroundWindow, useLowLoad } from './usePlaybackBudget';

const MAX_PENDING = 4096;
const EMPTY: ChatMessageItem[] = [];

export function useLiveDanmaku(
  streams: Partial<Record<StreamSlot, StreamIdentity>>,
  delayMs: Record<StreamSlot, number | null>
) {
  const [enabled, setEnabled] = useState(false);
  const background = useBackgroundWindow();
  const lowLoad = useLowLoad();
  const [followSlot, setFollowSlot] = useState<StreamSlot>('primary');
  const [keywordFilter, setKeywordFilter] = useState('');
  const [showGifts, setShowGifts] = useState(false);
  const [status, setStatus] = useState<LiveDanmakuStatusEvent | null>(null);
  const [released, setReleased] = useState<ChatMessageItem[]>(EMPTY);
  const bridge = window.syncstageDesktop;
  const available = Boolean(
    bridge?.startLiveDanmaku && bridge.stopLiveDanmaku && bridge.onLiveDanmaku && bridge.onLiveDanmakuStatus
  );
  const source = streams[followSlot];
  const platform = source?.isLive && source.platformKey !== 'direct'
    ? source.platformKey || platformFromRoomUrl(source.originalUrl) : undefined;
  const roomId = source?.roomId || undefined;
  const roomUrl = source?.originalUrl;
  const effectiveDelayMs = delayMs[followSlot];
  const settings = useRef({ effectiveDelayMs, keywords: [] as string[], showGifts, background, lowLoad });
  settings.current.background = background;
  settings.current.lowLoad = lowLoad;
  settings.current.effectiveDelayMs = effectiveDelayMs;
  settings.current.showGifts = showGifts;
  useEffect(() => {
    settings.current.keywords = keywordFilter.toLowerCase().split(/[\s,，]+/).filter(Boolean);
  }, [keywordFilter]);

  useEffect(() => {
    setReleased(EMPTY);
    setStatus(null);
    if (!enabled || !available || !platform || (!roomId && !roomUrl)) return;

    let active = true;
    const queue: LiveDanmakuItem[] = [];
    const updateStatus = (next: LiveDanmakuStatusEvent['status'], message?: string) =>
      setStatus({ kind: 'liveDanmakuStatus', slot: followSlot, platform, status: next, message });

    const offItems = bridge!.onLiveDanmaku!(({ item, slot }) => {
      if (settings.current.background || slot !== followSlot || item.platform !== platform || !item.text) return;
      queue.push(item);
      if (queue.length > MAX_PENDING) queue.splice(0, 256);
    });
    const offStatus = bridge!.onLiveDanmakuStatus!((event) => {
      if (event.slot === followSlot && event.status !== 'stopped' &&
          (!event.platform || event.platform === platform)) setStatus(event);
    });
    updateStatus('connecting');
    bridge!.startLiveDanmaku!({ slot: followSlot, platform, roomId, url: roomUrl })
      .then((result) => { if (active && !result.ok && result.status === 'unsupported') {
        setStatus((previous) => previous?.status === 'unsupported' ? previous : {
          kind: 'liveDanmakuStatus', slot: followSlot, platform, status: result.status,
        });
      } })
      .catch((error: unknown) => {
        if (active) updateStatus('error', error instanceof Error ? error.message : '连接失败');
      });

    const timer = window.setInterval(() => {
      const { effectiveDelayMs: delay, keywords, showGifts: gifts } = settings.current;
      if (settings.current.background) { queue.length = 0; return; }
      if (!queue.length || delay === null) return;
      const cutoff = Date.now() - delay;
      const batch: ChatMessageItem[] = [];
      let count = 0;
      while (count < queue.length && queue[count].receivedAtMs <= cutoff) count++;
      if (!count) return;
      const cap = settings.current.lowLoad ? 8 : 24;
      for (let i = Math.max(0, count - cap); i < count; i++) {
        const item = queue[i];
        if (!gifts && item.kind !== 'chat') continue;
        const searchable = (item.author + ' ' + item.text).toLowerCase();
        if (keywords.some((keyword) => searchable.includes(keyword))) continue;
        const kind = item.kind === 'superchat' ? 'SC ' : item.kind === 'gift' ? '礼物 ' : '';
        batch.push({
          id: 'live:' + item.id, userId: 'live:' + item.platform,
          nickname: item.author, role: 'viewer', danmaku: true,
          text: kind + item.text, color: item.color, timestamp: Date.now(),
        });
      }
      queue.splice(0, count);
      if (batch.length) setReleased(batch);
    }, 100);

    return () => {
      active = false;
      window.clearInterval(timer);
      offItems();
      offStatus();
      void bridge!.stopLiveDanmaku!(followSlot).catch(() => {});
    };
  }, [bridge, available, enabled, followSlot, platform, roomId, roomUrl]);

  return {
    available, enabled, setEnabled, followSlot, setFollowSlot, keywordFilter, setKeywordFilter,
    showGifts, setShowGifts, status, hasSource: Boolean(platform && (roomId || roomUrl)),
    effectiveDelayMs, released: enabled && platform ? released : EMPTY,
  };
}

export type NativeDanmakuControls = Omit<ReturnType<typeof useLiveDanmaku>, 'released'>;
