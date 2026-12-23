import { useEffect, useMemo, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type {
  EncryptedMediaClearPayload, ResolvedStreamResult, RoomStateSnapshot, StreamIdentity, StreamMode, StreamSlot,
} from '../types';
import { encryptJsonPayload } from '../utils/e2eeCrypto';
import { useViewerStream } from './useViewerStream';
import {
  currentStreamOption, roomFromUrl, streamIdentity, streamTransport, unwrapProxyUrl, wrapProxyUrl,
} from '../utils/streamSelection';

export type ResolvedStreams = Partial<Record<StreamSlot, ResolvedStreamResult>>;
type StreamPatch = (current: EncryptedMediaClearPayload) => EncryptedMediaClearPayload | null;

export function sameStreamMedia(a: RoomStateSnapshot, b: RoomStateSnapshot) {
  return a.streamUrl === b.streamUrl &&
    (a.primaryAudioUrl || '') === (b.primaryAudioUrl || '') &&
    a.streamTitle === b.streamTitle &&
    a.referer === b.referer &&
    JSON.stringify(a.secondaryStream ?? null) === JSON.stringify(b.secondaryStream ?? null);
}

export function useRoomStreamSelection({ socket, roomState, host, passphrase, sessionId, notify }: {
  socket: Socket | null;
  roomState: RoomStateSnapshot | null;
  host: boolean;
  passphrase: string;
  sessionId?: string;
  notify: (message: string) => void;
}) {
  const [catalog, setCatalog] = useState<ResolvedStreams>({});
  const attempted = useRef<Record<StreamSlot, Set<string>>>({ primary: new Set(), secondary: new Set() });
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const stoppedUrl = useRef<string | null>(null);
  const pending = useRef<{
    snapshot: RoomStateSnapshot;
    clear: EncryptedMediaClearPayload;
    envelope: string | null;
  } | null>(null);
  const latest = useRef({ socket, roomState, sessionId });
  latest.current = { socket, roomState, sessionId };

  const resetFallback = (slot?: StreamSlot) => {
    if (slot !== 'secondary') attempted.current.primary.clear();
    if (slot !== 'primary') attempted.current.secondary.clear();
  };

  useEffect(() => {
    setCatalog({});
    pending.current = null;
    stoppedUrl.current = null;
    resetFallback();
  }, [sessionId]);

  const directRoom = roomState?.sourceMode === 'direct_stream' ? roomState : null;
  const directUrl = directRoom?.streamUrl;
  useEffect(() => {
    if (stoppedUrl.current !== directUrl) stoppedUrl.current = null;
  }, [directUrl]);
  const primary = currentStreamOption(catalog.primary, directRoom?.streamUrl || '', directRoom?.primaryAudioUrl || '');
  const secondary = currentStreamOption(catalog.secondary, directRoom?.secondaryStream?.streamUrl || '');
  const resolved: ResolvedStreams = {
    primary: primary ? catalog.primary : undefined,
    secondary: secondary ? catalog.secondary : undefined,
  };
  const identities: Partial<Record<StreamSlot, StreamIdentity>> = { ...directRoom?.identities };
  if (primary && resolved.primary) identities.primary = streamIdentity(resolved.primary, primary);
  if (secondary && resolved.secondary) identities.secondary = streamIdentity(resolved.secondary, secondary);
  if (directRoom?.mode === 'live') {
    const streams = {
      primary: { url: directRoom.streamUrl, referer: directRoom.referer },
      secondary: { url: directRoom.secondaryStream?.streamUrl, referer: directRoom.secondaryStream?.referer },
    };
    for (const slot of ['primary', 'secondary'] as const) {
      const identity = identities[slot];
      if (identity?.platformKey && identity.platformKey !== 'direct') continue;
      const { url, referer } = streams[slot];
      if (!url) continue;
      const source = unwrapProxyUrl(url);
      // Legacy plaintext rooms already share the resolver's room-specific Referer.
      const room = roomFromUrl(referer || source.referer) || roomFromUrl(source.url);
      if (!room) continue;
      const transport = streamTransport(source.url, identity?.protocol);
      identities[slot] = { ...room, isLive: identity?.isLive ?? true,
        protocol: identity?.protocol || (transport === 'hls' || transport === 'flv' ? transport : 'other') };
    }
  }

  const viewerPrimary = useViewerStream(!host && directRoom?.streamUrl ? identities.primary : undefined, sessionId);
  const viewerSecondary = useViewerStream(!host && directRoom?.secondaryStream?.streamUrl ? identities.secondary : undefined, sessionId);
  const viewPrimary = viewerPrimary.option;
  const viewSecondary = viewerSecondary.option;
  const primaryReferer = viewerPrimary.result?.referer;
  const secondaryReferer = viewerSecondary.result?.referer;
  const playbackRoom = useMemo(() => {
    if (!directRoom || (!viewPrimary && !viewSecondary)) return roomState;
    return {
      ...directRoom,
      ...(viewPrimary && {
        streamUrl: viewPrimary.url,
        primaryAudioUrl: viewPrimary.audioUrl || '',
        referer: viewPrimary.referer || primaryReferer || directRoom.referer,
      }),
      ...(viewSecondary && directRoom.secondaryStream && {
        secondaryStream: {
          ...directRoom.secondaryStream, streamUrl: viewSecondary.url,
          referer: viewSecondary.referer || secondaryReferer || directRoom.secondaryStream.referer,
        },
      }),
    };
  }, [roomState, directRoom, viewPrimary, viewSecondary, primaryReferer, secondaryReferer]);
  if (viewPrimary && viewerPrimary.result) identities.primary = streamIdentity(viewerPrimary.result, viewPrimary);
  if (viewSecondary && viewerSecondary.result) identities.secondary = streamIdentity(viewerSecondary.result, viewSecondary);

  const schedule = (work: (connection: Socket) => Promise<void>) => {
    const operation = queue.current.then(async () => {
      if (!(socket?.connected && host && socket === latest.current.socket && sessionId === latest.current.sessionId)) {
        throw new Error('房间连接已断开');
      }
      await work(socket);
    });
    const result = operation.then(() => true, () => { notify('片源更新失败，请重试'); return false; });
    queue.current = result;
    return result;
  };

  async function publish(
    connection: Socket, clear: EncryptedMediaClearPayload, mode: StreamMode,
    latency: number, snapshot?: RoomStateSnapshot, secondaryOnly = false, stopping = false,
  ) {
    if (!passphrase && snapshot?.encryptedMediaEnvelope) throw new Error('Missing stream key');
    const encryptedMediaEnvelope = passphrase ? await encryptJsonPayload(passphrase, clear) : null;
    if (!connection.connected || connection !== latest.current.socket || sessionId !== latest.current.sessionId ||
        (snapshot && latest.current.roomState?.sourceMode !== 'direct_stream') ||
        (stopping && latest.current.roomState?.sourceMode === 'webrtc_screenshare')) throw new Error('Room changed');
    if (snapshot) pending.current = { snapshot, clear, envelope: encryptedMediaEnvelope };
    else pending.current = null;

    if (!secondaryOnly || encryptedMediaEnvelope) {
      connection.emit('room:set_stream', {
        streamUrl: encryptedMediaEnvelope ? '' : clear.streamUrl,
        primaryAudioUrl: encryptedMediaEnvelope ? '' : clear.primaryAudioUrl || '',
        streamTitle: encryptedMediaEnvelope ? '' : clear.streamTitle,
        referer: encryptedMediaEnvelope ? '' : clear.referer,
        identities: encryptedMediaEnvelope ? undefined : clear.identities,
        mode, targetLiveLatencySec: latency, encryptedMediaEnvelope,
      });
      if (stopping) {
        connection.emit('player:control', { isPlaying: false, mediaTime: 0, curtainOpen: false });
      } else if (snapshot) {
        // Legacy room servers reset playback on room:set_stream.
        const room = latest.current.roomState || snapshot;
        const elapsed = room.isPlaying ? Math.max(0, Date.now() - room.baseServerTime) / 1000 : 0;
        connection.emit('player:control', {
          isPlaying: room.isPlaying, playbackRate: room.playbackRate, curtainOpen: room.curtainOpen,
          ...(mode === 'vod' ? { mediaTime: Math.max(0, room.baseMediaTime + elapsed * room.playbackRate) } : {}),
        });
      }
    }
    if (!snapshot || (secondaryOnly && !encryptedMediaEnvelope)) {
      connection.emit('room:set_secondary_stream', encryptedMediaEnvelope ? null : clear.secondaryStream);
    }
  }

  const apply = (clear: EncryptedMediaClearPayload, mode: StreamMode, latency: number, nextCatalog: ResolvedStreams) =>
    schedule(async (connection) => {
      await publish(connection, clear, mode, latency);
      stoppedUrl.current = null;
      resetFallback();
      setCatalog(nextCatalog);
    });

  const stop = () => schedule(async (connection) => {
    const room = latest.current.roomState;
    if (!room || room.sourceMode === 'webrtc_screenshare' || (room.encryptedMediaEnvelope && !passphrase)) {
      throw new Error('当前无法停止片源');
    }
    const clear: EncryptedMediaClearPayload = {
      streamUrl: '', primaryAudioUrl: '', streamTitle: '等待选流 / 投屏', referer: '', secondaryStream: null,
    };
    await publish(connection, clear, 'vod', room.targetLiveLatencySec, undefined, false, true);
    stoppedUrl.current = room.streamUrl;
    resetFallback();
    setCatalog({});
  });

  const patch = (update: StreamPatch, secondaryOnly: boolean) => schedule(async (connection) => {
    const snapshot = latest.current.roomState;
    if (snapshot?.sourceMode !== 'direct_stream' || !snapshot.streamUrl || snapshot.streamUrl === stoppedUrl.current) return;
    const prior = pending.current;
    const waitingForEcho = prior && (prior.envelope
      ? prior.snapshot.encryptedMediaEnvelope === snapshot.encryptedMediaEnvelope
      : sameStreamMedia(prior.snapshot, snapshot));
    const clear = update(waitingForEcho ? prior.clear : {
      streamUrl: snapshot.streamUrl, primaryAudioUrl: snapshot.primaryAudioUrl,
      streamTitle: snapshot.streamTitle, referer: snapshot.referer,
      secondaryStream: snapshot.secondaryStream, identities: snapshot.identities,
    });
    if (clear) await publish(connection, clear, snapshot.mode, snapshot.targetLiveLatencySec, snapshot, secondaryOnly);
  });

  const select = (slot: StreamSlot, id: string, automatic = false) => {
    if (!host) {
      (slot === 'primary' ? viewerPrimary : viewerSecondary).select(id);
      return Promise.resolve(true);
    }
    const result = resolved[slot];
    const option = result?.options.find((item) => item.id === id);
    if (!result || !option) return Promise.resolve(false);
    if (!automatic) resetFallback(slot);
    const referer = option.referer || result.referer;
    return patch((clear) => {
      const url = slot === 'primary' ? clear.streamUrl : clear.secondaryStream?.streamUrl || '';
      if (!currentStreamOption(result, url, slot === 'primary' ? clear.primaryAudioUrl || '' : undefined)) return null;
      const proxy = unwrapProxyUrl(url);
      const ref = referer || proxy.referer || (slot === 'primary' ? clear.referer : clear.secondaryStream?.referer) || '';
      const nextUrl = wrapProxyUrl(option.url, ref, proxy.proxied);
      const nextIdentities = { ...identities, ...clear.identities, [slot]: streamIdentity(result, option) };
      if (slot === 'primary') {
        return {
          ...clear, streamUrl: nextUrl, referer: ref, identities: nextIdentities,
          primaryAudioUrl: wrapProxyUrl(option.audioUrl || '', ref, proxy.proxied) || undefined,
        };
      }
      return clear.secondaryStream && {
        ...clear, identities: nextIdentities,
        secondaryStream: { ...clear.secondaryStream, streamUrl: nextUrl, referer: ref },
      };
    }, slot === 'secondary');
  };

  const tryFallback = (slot: StreamSlot, failedUrl: string) => {
    const url = slot === 'primary' ? directRoom?.streamUrl : directRoom?.secondaryStream?.streamUrl;
    if (!host) {
      return (slot === 'primary' ? viewerPrimary : viewerSecondary).tryFallback(failedUrl, url || '');
    }
    const result = resolved[slot];
    const failed = slot === 'primary' ? primary : secondary;
    if (!host || !socket?.connected || directUrl === stoppedUrl.current || failedUrl !== url || !result || !failed) return false;
    const tried = attempted.current[slot];
    tried.add(failed.id);
    const available = result.options.filter((item) => !tried.has(item.id) && item.url !== failed.url);
    const next = available.find((item) => item.qualityLabel === failed.qualityLabel && item.lineName !== failed.lineName)
      || available.find((item) => Boolean(item.lineName) && item.lineName !== failed.lineName)
      || available[0];
    if (!next) return false;
    tried.add(next.id);
    notify((slot === 'primary' ? '主路' : '副路') + '已尝试切换至 ' + next.label);
    void select(slot, next.id, true);
    return true;
  };

  const recover = () => {
    resetFallback();
    if (!host) {
      viewerPrimary.refresh();
      viewerSecondary.refresh();
    }
  };

  return {
    playbackRoom, resolved: host ? resolved : { primary: viewerPrimary.result, secondary: viewerSecondary.result },
    identities, apply, stop, patch, select, tryFallback, resetFallback: recover,
  };
}
