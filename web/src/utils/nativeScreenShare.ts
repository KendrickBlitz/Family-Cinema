import type { ScreenAudience } from './screenAudience';
import { ScreenFlow, RECEIPT_TOPIC } from './screenRecovery';
import { ScreenRate } from './screenRate';
import { pairMedia } from './pairMedia';
import { Room, RoomEvent, type RemoteParticipant } from 'livekit-client';
import { deriveRoomCryptoKey } from './e2eeCrypto';
import {
  decoderSupported,
  endStream,
  PLI_TOPIC,
  publishFrame,
  ScreenDecoder,
  type DecodedScreen,
  type ScreenCodec,
} from './webcodecsScreen';

export interface NativeStats {
  codec: 'H265' | 'AV1';
  encoder: string;
  encodeMs: number;
  targetBps?: number;
  encodedBps?: number;
  rateRejected?: boolean;
  width: number;
  height: number;
  fps: number;
}
export interface NativeShare {
  ready: Promise<void>;
  setPolicy: (previewPaused: boolean, standby: boolean) => void;
  close: () => Promise<void>;
}

export function publishNativeScreen(
  opts: {
    room: Room;
    reliableRelay: boolean;
    adaptiveRate?:boolean;
    sourceId: string;
    passphrase: string;
    audience?: ScreenAudience;
    codec: ScreenCodec;
    width: number;
    height: number;
    fps: number;
    bitrate: number;
  },
  present: (surface: DecodedScreen | null) => void,
  onStats: (stats: NativeStats) => void,
  onEnded: (reason: Error) => void,
  notice: (message: string) => void
): NativeShare {
  const { room, adaptiveRate, passphrase, audience, reliableRelay, ...capture } = opts;
  const bridge = window.syncstageDesktop!;
  const sessionId = crypto.randomUUID();
  const stream = crypto.getRandomValues(new Uint32Array(1))[0];
  let closed = false,
    started = false,
    queue = 0,
    lastRequest = -Infinity;
  let tail = Promise.resolve();
  function request() {
    if (closed || performance.now() - lastRequest < 200) return;
    lastRequest = performance.now();
    bridge.requestKeyframe!(sessionId);
  }
  const router=pairMedia(room);
  const adaptive=!!(adaptiveRate && router?.playout && bridge.setCaptureBitrate);
  const rate=adaptive?new ScreenRate(capture.bitrate,bps=>{
    if(!closed)bridge.setCaptureBitrate!(sessionId,bps);
  }):undefined;
  if(router && rate)router.rate=rate;
  // A loss-triggered PLI just before handover must not consume the only
  // request for the new path. Coalesce concurrent moves into one keyframe.
  let keyTimer:number|undefined;
  function routeReady() {
    if (!router?.tree) return request();
    if (closed || keyTimer!==undefined) return;
    const since=performance.now();
    keyTimer=window.setTimeout(()=>{
      keyTimer=undefined;
      if (lastRequest<since) request();
    },Math.max(45,205-(since-lastRequest)));
  }
  if (router) router.onRouteReady=routeReady;
  const flow = !router && bridge.setCaptureBitrate
    ? new ScreenFlow(capture.bitrate, bps => bridge.setCaptureBitrate!(sessionId, bps))
    : undefined;
  function control(_data: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, topic?: string) {
    if (flow && topic === RECEIPT_TOPIC && participant &&
        room.remoteParticipants.get(participant.identity) === participant) {
      flow.acknowledge(participant.identity, stream, _data);
    }
    if (topic === PLI_TOPIC && participant) request();
  }
  const decoder = new ScreenDecoder(present, request);
  let previewPaused = false;
  let dormant = false;
  function setPolicy(paused: boolean, standby: boolean) {
    if (closed || (paused === previewPaused && dormant === standby)) return;
    const resume = previewPaused && !paused;
    previewPaused = paused;
    if (standby !== dormant) {
      dormant = standby;
      bridge.setVideoStandby?.(sessionId, dormant);
      flow?.interrupt();
    }
    if (paused || standby) {
      decoder.reset();
      present(null);
    } else if (resume) request();
  }
  room
    .on(RoomEvent.DataReceived, control)
    .on(RoomEvent.ParticipantConnected, request)
    .on(RoomEvent.Reconnected, request);
  async function close() {
    if (closed) return;
    closed = true;
    clearTimeout(keyTimer);
    if(router && router.rate===rate)router.rate=undefined;
    if (router?.onRouteReady===routeReady) router.onRouteReady=undefined;

    room
      .off(RoomEvent.DataReceived, control)
      .off(RoomEvent.ParticipantConnected, request)
      .off(RoomEvent.Reconnected, request);
    decoder.reset();
    present(null);
    await Promise.all([bridge.stopEncodedCapture!(sessionId), started && endStream(room, stream)]);
  }
  const ready = (async () => {
    const key = passphrase ? await deriveRoomCryptoKey(passphrase) : undefined;
    const localDecode = await decoderSupported(capture.codec);
    if (closed) throw Error('Capture cancelled');
    if (!localDecode) notice('本机无法预览 ' + capture.codec.toUpperCase() + '，可切换至 H.264。');
    const timer = window.setTimeout(() => {
      void close().catch(() => {});
    }, 12000);
    try {
      await bridge.startEncodedCapture!(
        { ...capture, sessionId },
        (frame) => {
          if (closed || dormant) return;
          if (localDecode && !previewPaused) {
            try {
              decoder.push(capture.codec, frame);
            } catch {
              decoder.reset();
              request();
            }
          }
          const destinations = audience?.destinations;
          if (!destinations?.length && audience) return;
          if (queue >= 5) {
            flow?.interrupt();
            request();
            return;
          }
          if (flow && !flow.allow(frame.frameId, frame.keyframe, audience?.viewers ?? room.remoteParticipants, request)) return;
          router?.tree?.start(stream,capture.bitrate);
          queue++;
          tail = tail
            .then(() => publishFrame(room, stream, capture.codec, frame, key, () => !closed && !dormant, reliableRelay, destinations))
            .catch(() => request())
            .finally(() => {
              queue--;
            });
        },
        stats=>{
          if(closed)return;
          if(rate && router?.rate===rate && stats.rateRejected){
            router.rate=undefined;
            notice('当前硬件不接受实时调整，已保持最后可用码率。');
          }
          if(adaptive)onStats(stats);
          else onStats({...stats,targetBps:undefined,encodedBps:undefined,rateRejected:undefined});
        },
        (reason) => {
          if (started && !closed) onEnded(Error(reason || 'Capture ended'));
        }
      );
      if (closed) throw Error('Capture cancelled');
      started = true;
    } finally {
      clearTimeout(timer);
    }
  })();
  return { ready, close, setPolicy };
}
