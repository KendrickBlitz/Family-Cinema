import { Room, RoomEvent, type RemoteParticipant } from 'livekit-client';
import { deriveRoomCryptoKey } from './e2eeCrypto';

export type ScreenCodec = 'h265' | 'av1';
export interface AccessUnit {
  bytes: Uint8Array<ArrayBuffer>;
  frameId: number;
  timestampUs: number;
  keyframe: boolean;
  width: number;
  height: number;
}
export interface DecodedScreen {
  canvas: HTMLCanvasElement;
  revision: number;
}
export const VIDEO_TOPIC = 'syncstage-webcodecs-video';
export const PLI_TOPIC = 'syncstage-webcodecs-pli';
const END_TOPIC = 'syncstage-webcodecs-end';
const HEADER = 28;
const FRAGMENT = 12 * 1024 - HEADER;
const MAX_BYTES = 2 * 1024 * 1024 + 28;
const MAGIC = 0x5356;

function config(codec: ScreenCodec): VideoDecoderConfig {
  return {
    codec: codec === 'h265' ? 'hvc1.1.6.L120.90' : 'av01.0.08M.08',
    hardwareAcceleration: 'prefer-hardware',
    optimizeForLatency: true,
  };
}
export async function decoderSupported(codec: ScreenCodec) {
  try {
    return Boolean((await VideoDecoder.isConfigSupported(config(codec))).supported);
  } catch {
    return false;
  }
}

// Surface lifetime is independent of React renders. Only the texture revision changes per frame.
export class ScreenDecoder {
  readonly surface = { canvas: document.createElement('canvas'), revision: 0 };
  private decoder?: VideoDecoder;
  private lastId?: number;
  private codec?: ScreenCodec;
  private width = 0;
  private height = 0;
  constructor(
    private present: (surface: DecodedScreen) => void,
    private recover: () => void
  ) {}
  reset() {
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.decoder = undefined;
    this.lastId = undefined;
  }
  push(codec: ScreenCodec, frame: AccessUnit) {
    if (
      this.codec !== codec ||
      frame.width !== this.width ||
      frame.height !== this.height ||
      (this.lastId !== undefined && frame.frameId !== (this.lastId + 1) >>> 0) ||
      (this.decoder?.decodeQueueSize ?? 0) > 8
    )
      this.reset();
    if (!this.decoder) {
      if (!frame.keyframe) {
        this.recover();
        return;
      }
      this.codec = codec;
      this.width = frame.width;
      this.height = frame.height;
      const ctx = this.surface.canvas.getContext('2d', { alpha: false });
      if (!ctx) throw Error('Canvas context unavailable');
      const instance = new VideoDecoder({
        output: (picture) => {
          try {
            if (this.decoder !== instance) return;
            const c = this.surface.canvas;
            if (c.width !== picture.displayWidth || c.height !== picture.displayHeight) {
              c.width = picture.displayWidth;
              c.height = picture.displayHeight;
            }
            ctx.drawImage(picture, 0, 0);
            this.surface.revision++;
            this.present(this.surface);
          } finally {
            picture.close();
          }
        },
        error: () => {
          if (this.decoder !== instance) return;
          this.reset();
          this.recover();
        },
      });
      this.decoder = instance;
      instance.configure({
        ...config(codec),
        codedWidth: frame.width,
        codedHeight: frame.height,
        displayAspectWidth: frame.width,
        displayAspectHeight: frame.height,
      });
    }
    this.decoder.decode(
      new EncodedVideoChunk({
        type: frame.keyframe ? 'key' : 'delta',
        timestamp: frame.timestampUs,
        data: frame.bytes,
      })
    );
    this.lastId = frame.frameId;
  }
}

// All integers are big endian. Authenticate the canonical header (fragment index zero)
// as AAD so metadata and compressed picture belong to the same encrypted frame.
export async function publishFrame(
  room: Room,
  stream: number,
  codec: ScreenCodec,
  frame: AccessUnit,
  key: CryptoKey | undefined,
  active: () => boolean
) {
  const size = frame.bytes.length + (key ? 28 : 0);
  const count = Math.ceil(size / FRAGMENT);
  const header = new Uint8Array(HEADER);
  const h = new DataView(header.buffer);
  h.setUint16(0, MAGIC);
  h.setUint8(2, codec === 'h265' ? 1 : 2);
  h.setUint8(3, Number(frame.keyframe) | (key ? 2 : 0));
  h.setUint32(4, frame.frameId);
  h.setUint16(10, count);
  h.setUint16(12, frame.width);
  h.setUint16(14, frame.height);
  h.setFloat64(16, frame.timestampUs);
  h.setUint32(24, stream);
  let bytes = frame.bytes;
  if (key) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: header },
      key,
      bytes
    );
    bytes = new Uint8Array(size);
    bytes.set(iv);
    bytes.set(new Uint8Array(cipher), 12);
  }
  for (let i = 0; i < count && active(); i++) {
    const chunk = bytes.subarray(i * FRAGMENT, (i + 1) * FRAGMENT);
    h.setUint16(8, i);
    const packet = new Uint8Array(HEADER + chunk.length);
    packet.set(header);
    packet.set(chunk, HEADER);
    await room.localParticipant.publishData(packet, { reliable: false, topic: VIDEO_TOPIC });
  }
}
export function endStream(room: Room, stream: number) {
  const data = new Uint8Array(4);
  new DataView(data.buffer).setUint32(0, stream);
  return room.localParticipant.publishData(data, { reliable: true, topic: END_TOPIC }).catch(() => {});
}

interface Assembly {
  header: Uint8Array<ArrayBuffer>;
  parts: Map<number, Uint8Array>;
  started: number;
}

export function receiveScreen(
  room: Room,
  passphrase: string,
  expectedSender: () => string | null,
  present: (surface: DecodedScreen | null) => void,
  notice: (message: string) => void
) {
  let owner = '',
    stream = -1,
    generation = 0,
    lastPli = -Infinity,
    queued = 0;
  let tail = Promise.resolve();
  let lastCompleted = -1;
  let announced: string | null = null;
  const retired: number[] = [];
  const partial = new Map<number, Assembly>();
  const supported = new Set<ScreenCodec>();
  const retryAfter = new Map<ScreenCodec, number>();
  let authError = false;
  const request = () => {
    const now = performance.now();
    const destination = expectedSender();
    if (
      !destination ||
      destination === room.localParticipant.identity ||
      room.state !== 'connected' ||
      now - lastPli < 250
    )
      return;
    lastPli = now;
    void room.localParticipant
      .publishData(new Uint8Array(0), {
        topic: PLI_TOPIC,
        reliable: true,
        destinationIdentities: [destination],
      })
      .catch(() => {});
  };
  const decoder = new ScreenDecoder(present, request);
  function reset() {
    generation++;
    partial.clear();
    decoder.reset();
    announced = null;
    authError = false;
    retryAfter.clear();
    if (owner) present(null);
    owner = '';
    stream = -1;
    lastCompleted = -1;
    lastPli = -Infinity;
  }
  function expire() {
    const sender = expectedSender();
    if (owner && owner !== sender) reset();
    if (sender !== announced && room.state === 'connected') {
      announced = sender;
      request();
    }
    for (const [id, frame] of partial) {
      if (performance.now() - frame.started > 150) {
        partial.delete(id);
        request();
      }
    }
  }
  const interval = window.setInterval(expire, 150);
  function receive(
    packet: Uint8Array,
    participant?: RemoteParticipant,
    _kind?: unknown,
    topic?: string
  ) {
    if (!participant || participant.identity !== expectedSender()) return;
    const h = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    if (topic === END_TOPIC && packet.length === 4) {
      retire(h.getUint32(0));
      if (h.getUint32(0) === stream) reset();
      return;
    }
    if (
      topic !== VIDEO_TOPIC ||
      packet.length <= HEADER ||
      packet.length > HEADER + FRAGMENT ||
      h.getUint16(0) !== MAGIC
    )
      return;
    const type = h.getUint8(2),
      flags = h.getUint8(3),
      id = h.getUint32(4);
    const idx = h.getUint16(8),
      count = h.getUint16(10);
    const width = h.getUint16(12),
      height = h.getUint16(14),
      timestampUs = h.getFloat64(16);
    if (
      (type !== 1 && type !== 2) ||
      flags > 3 ||
      Boolean(flags & 2) !== Boolean(passphrase) ||
      !width ||
      !height ||
      width > 3840 ||
      height > 3840 ||
      !Number.isSafeInteger(timestampUs) ||
      timestampUs < 0 ||
      idx >= count ||
      count > Math.ceil(MAX_BYTES / FRAGMENT) ||
      (idx + 1 !== count && packet.length !== HEADER + FRAGMENT)
    )
      return;
    const incoming = h.getUint32(24);
    if (retired.includes(incoming)) return;
    if (owner !== participant.identity || stream !== incoming) {
      if (stream >= 0) retire(stream);
      reset();
      owner = participant.identity;
      stream = incoming;
    }
    if (id <= lastCompleted) return;
    const header = packet.slice(0, HEADER);
    new DataView(header.buffer).setUint16(8, 0);
    let frame = partial.get(id);
    if (!frame) {
      if (partial.size >= 6) {
        partial.delete(partial.keys().next().value!);
        request();
      }
      frame = { header, parts: new Map(), started: performance.now() };
      partial.set(id, frame);
    } else {
      const canonical = frame.header;
      if (!header.every((byte, i) => byte === canonical[i])) return;
    }
    frame.parts.set(idx, packet.subarray(HEADER));
    if (frame.parts.size !== count) return;
    partial.delete(id);
    if (queued >= 6) {
      request();
      return;
    }
    const assembled = new Uint8Array((count - 1) * FRAGMENT + frame.parts.get(count - 1)!.length);
    for (const [i, part] of frame.parts) assembled.set(part, i * FRAGMENT);
    const epoch = generation,
      codec = type === 1 ? 'h265' : 'av1';
    queued++;
    tail = tail
      .then(async () => {
        if (epoch !== generation) return;
        if (!supported.has(codec)) {
          if ((retryAfter.get(codec) ?? 0) > performance.now()) return;
          if (!(await decoderSupported(codec))) {
            retryAfter.set(codec, performance.now() + 10_000);
            notice('此设备无法解码 ' + codec.toUpperCase() + '，请让分享者切换至 H.264。');
            return;
          }
          supported.add(codec);
        }
        let bytes = assembled;
        if (passphrase) {
          const key = await deriveRoomCryptoKey(passphrase);
          bytes = new Uint8Array(
            await crypto.subtle.decrypt(
              { name: 'AES-GCM', iv: assembled.subarray(0, 12), additionalData: header },
              key,
              assembled.subarray(12)
            )
          );
        }
        if (epoch === generation && owner === expectedSender() && id > lastCompleted) {
          lastCompleted = id;
          decoder.push(codec, {
            frameId: id,
            width,
            height,
            timestampUs,
            keyframe: Boolean(flags & 1),
            bytes,
          });
        }
      })
      .catch((error) => {
        if (epoch !== generation) return;
        if (passphrase && error?.name === 'OperationError' && !authError) {
          authError = true;
          notice('投屏帧认证失败，请确认双方的 E2EE 暗语一致。');
        }
        request();
      })
      .finally(() => {
        queued--;
      });
  }
  function retire(id: number) {
    retired.push(id);
    if (retired.length > 8) retired.shift();
  }
  function left(participant: RemoteParticipant) {
    if (participant.identity === owner) reset();
  }
  room
    .on(RoomEvent.DataReceived, receive)
    .on(RoomEvent.ParticipantDisconnected, left)
    .on(RoomEvent.Disconnected, reset)
    .on(RoomEvent.Reconnecting, reset);
  return () => {
    clearInterval(interval);
    reset();
    room
      .off(RoomEvent.DataReceived, receive)
      .off(RoomEvent.ParticipantDisconnected, left)
      .off(RoomEvent.Disconnected, reset)
      .off(RoomEvent.Reconnecting, reset);
  };
}
