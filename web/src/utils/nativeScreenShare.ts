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
  width: number;
  height: number;
  fps: number;
}
export interface NativeShare {
  ready: Promise<void>;
  close: () => Promise<void>;
}

export function publishNativeScreen(
  opts: {
    room: Room;
    sourceId: string;
    passphrase: string;
    suspendPreviewOnMinimize: boolean;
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
  const { room, passphrase, suspendPreviewOnMinimize, ...capture } = opts;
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
  function control(_data: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, topic?: string) {
    if (topic === PLI_TOPIC && participant) request();
  }
  const decoder = new ScreenDecoder(present, request);
  let previewPaused = false;
  const unsubscribe = bridge.onWindowMinimized?.(minimized => {
    const paused = suspendPreviewOnMinimize && minimized;
    if (paused === previewPaused) return;
    previewPaused = paused;
    if (paused) decoder.reset();
    else request();
  });
  room
    .on(RoomEvent.DataReceived, control)
    .on(RoomEvent.ParticipantConnected, request)
    .on(RoomEvent.Reconnected, request);
  async function close() {
    if (closed) return;
    closed = true;
    unsubscribe?.();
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
          if (closed) return;
          if (localDecode && !previewPaused) {
            try {
              decoder.push(capture.codec, frame);
            } catch {
              decoder.reset();
              request();
            }
          }
          if (queue >= 5) {
            request();
            return;
          }
          queue++;
          tail = tail
            .then(() => publishFrame(room, stream, capture.codec, frame, key, () => !closed))
            .catch(() => request())
            .finally(() => {
              queue--;
            });
        },
        onStats,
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
  return { ready, close };
}
