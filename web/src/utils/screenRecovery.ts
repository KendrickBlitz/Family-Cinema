// Complete authenticated access units only. A missing delta invalidates the rest
// of its GOP, so never feed a later delta to WebCodecs across a gap.
type Pending = {
  key: boolean;
  size: number;
  arrived: number;
  pts: number;
  deliver: () => void;
};
const GAP_MS = 90;
const MAX_DELAY_MS = 135;
const MAX_BYTES = 6 * 1024 * 1024;

export class ScreenRecovery {
  private pending = new Map<number, Pending>();
  private bytes = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private last = -1;
  private pts = 0;
  private due = 0;
  private waiting = false;
  private recover: () => void;

  constructor(recover: () => void) {
    this.recover = recover;
  }

  reset() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
    this.bytes = 0;
    this.last = -1;
    this.waiting = false;
  }

  push(id: number, key: boolean, size: number, timestampUs: number, deliver: () => void) {
    if (id <= this.last || this.pending.has(id)) return;
    if (this.pending.size >= 20 || this.bytes + size > MAX_BYTES) {
      this.reset();
      this.waiting = true;
    }
    if (this.waiting && !key) {
      this.recover();
      return;
    }
    this.waiting = false;
    this.pending.set(id, { key, size, arrived: performance.now(), pts: timestampUs / 1000, deliver });
    this.bytes += size;
    this.drain();
  }

  private schedule(ms: number) {
    this.timer = setTimeout(() => this.drain(), Math.ceil(ms));
  }

  private drain() {
    clearTimeout(this.timer);
    this.timer = undefined;
    while (this.pending.size) {
      const now = performance.now();
      let id = Infinity;
      let firstKey = Infinity;
      let oldest = now;
      for (const [n, frame] of this.pending) {
        id = Math.min(n, id);
        if (frame.key) firstKey = Math.min(n, firstKey);
        oldest = Math.min(oldest, frame.arrived);
      }
      const contiguous = this.last >= 0 && id === this.last + 1;
      if (!contiguous) {
        if (firstKey === Infinity) {
          const remaining = oldest + GAP_MS - now;
          if (remaining > 0) return this.schedule(remaining);
          this.reset();
          this.waiting = true;
          this.recover();
          return;
        }
        // An independent keyframe can resume playback without waiting for a lost GOP.
        for (const [n, frame] of this.pending) {
          if (n < firstKey) {
            this.pending.delete(n);
            this.bytes -= frame.size;
          }
        }
        id = firstKey;
      }
      const frame = this.pending.get(id)!;
      // A transport retry can release several pictures in one task. Pace that
      // burst by capture timestamps, draining the extra delay on a stable link.
      const delta = frame.pts - this.pts;
      const target = contiguous && delta > 0 && delta < 100
        ? Math.min(this.due + delta * 0.98, frame.arrived + MAX_DELAY_MS)
        : now;
      if (target - now > 2) return this.schedule(target - now);
      this.pending.delete(id);
      this.bytes -= frame.size;
      this.last = id;
      this.pts = frame.pts;
      this.due = Math.max(target, now - 2);
      frame.deliver();
    }
  }
}

// The SFU can acknowledge the publisher while the subscriber is seconds behind.
// Report only complete, authenticated frames. Rate control uses local send times,
// never timestamps or rate values supplied by another participant.
export const RECEIPT_TOPIC = 'syncstage-webcodecs-received-v1';

export function receipt(stream: number, id: number) {
  const data = new Uint8Array(8);
  const view = new DataView(data.buffer);
  view.setUint32(0, stream);
  view.setUint32(4, id);
  return data;
}

type Progress = { id: number; received: number; sent: number; minimum: number };

export class ScreenFlow {
  private times = new Map<number, number>();
  private progress = new Map<string, Progress>();
  private ceiling: number;
  private rate: number;
  private apply: (bps: number) => void;
  private changed = -Infinity;
  private stable = 0;
  private last = -1;
  private blocked?: number;
  private needKey = false;
  private nextCheck = 0;
  private pressure = 0;

  constructor(ceiling: number, apply: (bps: number) => void) {
    this.ceiling = this.rate = ceiling;
    this.apply = apply;
  }

  acknowledge(peer: string, stream: number, packet: Uint8Array) {
    if (packet.byteLength !== 8) return;
    const view = new DataView(packet.buffer, packet.byteOffset, 8);
    const id = view.getUint32(4);
    const sent = this.times.get(id);
    if (view.getUint32(0) !== stream || sent === undefined) return;
    const prev = this.progress.get(peer);
    if (prev && prev.id >= id) return;
    const received = performance.now();
    const minimum = Math.min(received - sent, prev?.minimum ?? Infinity);
    this.progress.set(peer, { id, received, sent, minimum });
  }

  private change(bps: number, now: number) {
    const next = Math.min(this.ceiling, Math.max(950_000, Math.round(bps / 50000) * 50000));
    if (next === this.rate) return;
    this.rate = next;
    this.changed = now;
    this.apply(next);
  }

  private check(now: number, peers: ReadonlyMap<string, unknown>) {
    for (const peer of this.progress.keys()) {
      if (!peers.has(peer)) this.progress.delete(peer);
    }
    let lag = Infinity;
    for (const peer of peers.keys()) {
      const p = this.progress.get(peer);
      // Never reduce quality for everyone on one viewer's report, or assume
      // older viewers that send no receipts are behind.
      if (!p || now - p.received > 1400) {
        lag = 0;
        break;
      }
      lag = Math.min(lag, p.id === this.last ? 0 :
        Math.max(p.received, now - 85) - p.sent - p.minimum);
    }
    if (!peers.size) lag = 0;
    if (this.blocked !== undefined) {
      if (lag > 0 && now - this.blocked < 1000) return;
      this.blocked = undefined;
      this.pressure = 0;
    }
    // Require sustained excess round-trip time, not one retransmission.
    // If the queue keeps growing, drain it once and restart at a keyframe.
    if (lag > 145) {
      this.stable = now;
      this.pressure++;
      if ((this.pressure >= 3 || lag > 225) && now - this.changed > 400) {
        this.change(this.rate * (lag >= 220 ? 0.36 : 0.72), now);
      }
      if (lag >= 285 && this.pressure >= 3) {
        this.blocked = now;
        this.needKey = true;
      }
    } else {
      this.pressure = 0;
      if (lag > 115) this.stable = now;
      if (this.rate < this.ceiling && now - this.stable > 1600 && now - this.changed > 1100) {
        this.change(Math.min(this.ceiling, this.rate * 1.27), now);
      }
    }
  }

  interrupt() {
    this.needKey = true;
  }

  allow(id: number, key: boolean, peers: ReadonlyMap<string, unknown>, request: () => void) {
    const now = performance.now();
    if (now >= this.nextCheck) {
      this.nextCheck = now + 35;
      this.check(now, peers);
    }
    if (this.blocked !== undefined) return false;
    if (this.needKey && !key) {
      request();
      return false;
    }
    this.needKey = false;
    this.last = id;
    this.times.set(id, now);
    if (this.times.size > 160) this.times.delete(this.times.keys().next().value!);
    return true;
  }
}
