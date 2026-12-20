import { Room, RoomEvent, type RemoteParticipant } from 'livekit-client';
import { ScreenGaps, patchTopic } from './screenRepair';
import { FrameQueue } from './screenPlayout';
import { pairMedia } from './pairMedia';
import { receipt, RECEIPT_TOPIC, ScreenRecovery } from './screenRecovery';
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
    private recover: () => void,
    private buffered=false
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
      // Hardware decoder creation can take >150ms when several viewers
      // start together. Keep the first GOP until the first output arrives.
      (this.decoder?.decodeQueueSize ?? 0) > (this.buffered && !this.surface.revision ? 20 : 8)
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
      this.decoder = new VideoDecoder({
        output: (picture) => {
          try {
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
          this.reset();
          this.recover();
        },
      });
      this.decoder.configure({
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
  active: () => boolean,
  reliableRelay = false,
  recipients?: string[],
) {
  // LiveKit treats an empty list as broadcast.
  if (recipients?.length === 0) return;
  const router=pairMedia(room);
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
  h.setFloat64(16, router?.playout?.stamp(stream) ?? frame.timestampUs);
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
  let batch:{packet:Uint8Array<ArrayBuffer>;destinations:string[]}[]|undefined;
  const leaves=key && router?.tree ? await router.tree.prepare(stream,frame.frameId,bytes) : undefined;
  const history = key && router?.repairAudience.size ? router.history : undefined;
  const retained = history ? [] as Uint8Array<ArrayBuffer>[] : undefined;
  if(router?.rate && active())router.observeRate(size+HEADER*count,leaves);
  for (let i = 0; i < count && active(); i++) {
    const chunk = bytes.subarray(i * FRAGMENT, (i + 1) * FRAGMENT);
    h.setUint16(8, i);
    const packet = new Uint8Array(HEADER + chunk.length);
    packet.set(header);
    packet.set(chunk, HEADER);
    retained?.push(packet);
    const destinations = router ? router.sendFrame(packet,leaves) : recipients;
    if (!destinations || destinations.length) {
      // The lossy SDK queue can silently drop the tail of a keyframe burst.
      // A slow relay gets its own bounded whole-frame queue in sync mode.
      if(router?.relayQueue && destinations){
        (batch??=[]).push({packet,destinations});
      } else {
        await room.localParticipant.publishData(packet, {
          reliable: !router || reliableRelay,
          topic: VIDEO_TOPIC,
          destinationIdentities: destinations,
        });
      }
    }
  }
  if (history && retained && retained.length===count && active()) {
    history.remember(stream,frame.frameId,size+count*HEADER,retained,router!.repairAudience);
  }
  if(batch && router?.relayQueue) {
    const packets=batch;
    router.relayQueue.enqueue(frame.keyframe,size,async()=>{
      for(const {packet,destinations} of packets){
        if(!active())return;
        await room.localParticipant.publishData(packet,{reliable:true,topic:VIDEO_TOPIC,destinationIdentities:destinations});
      }
    },()=>router.onRouteReady?.());
  }
}
export function endStream(room: Room, stream: number) {
  const router=pairMedia(room);
  router?.history?.clear(stream);
  router?.playout?.stop(stream);
  router?.relayQueue?.clear();
  router?.tree?.stop(stream);
  const data = new Uint8Array(4);
  new DataView(data.buffer).setUint32(0, stream);
  return room.localParticipant.publishData(data, { reliable: true, topic: END_TOPIC }).catch(() => {});
}

interface Assembly {
  forwarded:boolean;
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
  let queuedBytes = 0;
  let enabled = true;
  let tail = Promise.resolve();
  let lastCompleted = -1;
  let announced: string | null = null;
  const retired: number[] = [];
  const partial = new Map<number, Assembly>();
  const pair = pairMedia(room);
  const gaps = pair?.history && passphrase ? new ScreenGaps(
    bytes=>pair.askForRepair(owner,bytes),
    id=>{
      if (!enabled || id<=lastCompleted || owner!==expectedSender()) return;
      const frame=partial.get(id);
      if (!frame) return [];
      const count=new DataView(frame.header.buffer).getUint16(10);
      const missing:number[]=[];
      for (let i=0;i<count;i++) if (!frame.parts.has(i)) missing.push(i);
      return missing;
    },
  ) : undefined;
  const supported = new Set<ScreenCodec>();
  const retryAfter = new Map<ScreenCodec, number>();
  let authError = false;
  const request = () => {
    const now = performance.now();
    const destination = expectedSender();
    if (
      !enabled || !destination ||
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
  const decoder = new ScreenDecoder(present, request,!!pairMedia(room)?.playout);
  const frames=new FrameQueue();
  const recovery = new ScreenRecovery(request);
  let lastReceipt = -Infinity;
  let receivedId = -1;
  let reportedId = -1;
  function report() {
    const now = performance.now();
    if (reportedId >= receivedId || now - lastReceipt < 45 || !owner ||
        owner !== expectedSender() || room.state !== 'connected') return;
    lastReceipt = now;
    reportedId = receivedId;
    void room.localParticipant.publishData(receipt(stream, reportedId), {
      topic: RECEIPT_TOPIC, reliable: false, destinationIdentities: [owner],
    }).catch(() => {});
  }
  function reset() {
    generation++;
    recovery.reset();
    lastReceipt = -Infinity;
    receivedId = reportedId = -1;
    gaps?.reset();
    frames.reset();
    pair?.playout?.reset();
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
    if (!enabled) return;
    const sender = expectedSender();
    if (owner && owner !== sender) reset();
    if (sender !== announced && room.state === 'connected') {
      announced = sender;
      request();
    }
    report();
    for (const [id, frame] of partial) {
      if (performance.now() - frame.started > (pair ? 150 : 350)) {
        partial.delete(id);
        if (id > lastCompleted) request();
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
    const forwarded=_kind===treeSource;
    const patch=topic===patchTopic;
    if (!participant || participant.identity !== expectedSender()) return;
    if (topic===VIDEO_TOPIC && pair && !forwarded && _kind!==directSource && !pair.isRelay(participant) &&
        (packet.length<HEADER || !pair.tree?.acceptsServer(participant.sid,
          new DataView(packet.buffer,packet.byteOffset).getUint32(24)))) return;
    const h = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    if (topic === END_TOPIC && packet.length === 4) {
      pair?.tree?.stopInput(participant.sid);
      retire(h.getUint32(0));
      if (h.getUint32(0) === stream) reset();
      return;
    }
    if (
      !enabled || (!patch && topic !== VIDEO_TOPIC) ||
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
    if (patch && (owner!==participant.identity || stream!==incoming ||
        room.remoteParticipants.get(owner)!==participant || !gaps?.accepts(id,idx))) return;
    if (owner !== participant.identity || stream !== incoming) {
      if (stream >= 0) retire(stream);
      reset();
      owner = participant.identity;
      stream = incoming;
    }
    if (id <= lastCompleted) return;
    gaps?.seen(incoming,id,patch,_kind===directSource);
    const header = packet.slice(0, HEADER);
    new DataView(header.buffer).setUint16(8, 0);
    let frame = partial.get(id);
    if (!frame) {
      if (partial.size >= 6) {
        partial.delete(partial.keys().next().value!);
        request();
      }
      frame = { forwarded, header, parts: new Map(), started: performance.now() };
      partial.set(id, frame);
    } else {
      if (!patch && frame.forwarded!==forwarded) return;
      const canonical = frame.header;
      if (!header.every((byte, i) => byte === canonical[i])) return;
    }
    frame.parts.set(idx, packet.subarray(HEADER));
    if (frame.parts.size !== count) return;
    gaps?.done(id);
    partial.delete(id);
    const reserved = count * FRAGMENT;
    if (pair ? queued >= 6 : queued >= 20 || queuedBytes + reserved > 12 * 1024 * 1024) {
      request();
      return;
    }
    const assembled = new Uint8Array((count - 1) * FRAGMENT + frame.parts.get(count - 1)!.length);
    for (const [i, part] of frame.parts) assembled.set(part, i * FRAGMENT);
    const epoch = generation,
      codec = type === 1 ? 'h265' : 'av1';
    queued++;
    queuedBytes += reserved;
    tail = tail
      .then(async () => {
        if (epoch !== generation) return;
        if (frame.forwarded && (!passphrase || !await pair?.tree?.verify(participant.sid,incoming,id,assembled))) {
          request();
          return;
        }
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
          pair?.tree?.received(participant.sid,incoming);
          const frame={frameId:id,width,height,timestampUs,keyframe:Boolean(flags&1),bytes};
          const due=pair?.playout?.deadline(participant.identity,incoming,timestampUs);
          if (!pair) {
            receivedId = Math.max(receivedId, id);
            report();
            recovery.push(id, frame.keyframe, bytes.length, timestampUs, () => {
              if (epoch !== generation || owner !== expectedSender() || id <= lastCompleted) return;
              lastCompleted = id;
              try {
                decoder.push(codec, frame);
              } catch {
                decoder.reset();
                request();
              }
            });
          } else if(due===undefined){
            lastCompleted=id;
            decoder.push(codec,frame);
          }else frames.push(id,frame.keyframe,bytes.length,due,()=>{
            if(epoch!==generation||owner!==expectedSender())return;
            lastCompleted=id;
            gaps?.playing(incoming,id);
            try{decoder.push(codec,frame)}catch{decoder.reset();request()}
          },request);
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
        queuedBytes -= reserved;
      });
  }
  function retire(id: number) {
    retired.push(id);
    if (retired.length > 8) retired.shift();
  }
  function left(participant: RemoteParticipant) {
    pair?.tree?.stopInput(participant.sid);
    if (participant.identity === owner) reset();
  }
  const directSource=Symbol('direct'),treeSource=Symbol('tree');
  if (pair) pair.onFrame = (packet,peer,forwarded)=>receive(packet,peer,forwarded?treeSource:directSource,VIDEO_TOPIC);
  room
    .on(RoomEvent.DataReceived, receive)
    .on(RoomEvent.ParticipantDisconnected, left)
    .on(RoomEvent.Disconnected, reset)
    .on(RoomEvent.Reconnecting, reset);
  const dispose = () => {
    clearInterval(interval);
    if (pair) pair.onFrame = undefined;
    reset();
    room
      .off(RoomEvent.DataReceived, receive)
      .off(RoomEvent.ParticipantDisconnected, left)
      .off(RoomEvent.Disconnected, reset)
      .off(RoomEvent.Reconnecting, reset);
  };
  return Object.assign(dispose, {
    setWatching(next: boolean) {
      if (next === enabled) return;
      enabled = next;
      reset();
      if (enabled) expire();
    },
  });
}
