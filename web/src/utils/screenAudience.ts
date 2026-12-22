import { RoomEvent, type RemoteParticipant, type Room } from 'livekit-client';

export type WatchMode = 'video' | 'audio' | 'off';
export const WATCH_TOPIC = 'syncstage-screen-interest-v1';
const PROBE = 2;
const AUDIO_ONLY = 3;
const IDLE_MS = 5000;

// Keep intent separate from temporary background policy. Never resume a manual opt-out.
export function effectiveMode(mode: WatchMode, hidden: boolean, keepSound: boolean): WatchMode {
  if (!hidden || mode !== 'video') return mode;
  return keepSound ? 'audio' : 'off';
}

export type AudienceState = { count: number; standby: boolean };
export class ScreenAudience {
  private room: Room;
  private update: (state: AudienceState) => void;
  private disabled = new Set<string>();
  private owner = '';
  private watching = true;
  private listening = true;
  onInterest?: (peer: RemoteParticipant, video: boolean, audio: boolean) => void;
  private sharing = false;
  private canSleep = true;
  private timer?: ReturnType<typeof setTimeout>;
  private lastCount = -1;
  standby = false;
  private direct = new Map<string,boolean>();
  setDirect(viewers:Map<string,boolean>){
    this.direct=viewers;
    this.refresh();
  }
  viewers = new Map<string, Pick<RemoteParticipant,'identity'>>();
  destinations: string[] = [];

  constructor(room: Room, update: (state: AudienceState) => void) {
    this.room = room;
    this.update = update;
    room.on(RoomEvent.DataReceived, this.control)
      .on(RoomEvent.ParticipantConnected, this.joined)
      .on(RoomEvent.ParticipantDisconnected, this.left)
      .on(RoomEvent.Reconnected, this.reconnect)
      .on(RoomEvent.Connected, this.reconnect);
    this.refresh();
  }

  private send(value: number, ids: string[]) {
    if (!ids.length || this.room.state !== 'connected') return;
    void this.room.localParticipant.publishData(new Uint8Array([value]), {
      reliable: true, topic: WATCH_TOPIC, destinationIdentities: ids,
    }).catch(() => {});
  }

  private report() {
    if (this.owner && this.room.remoteParticipants.has(this.owner)) {
      this.send(this.onInterest && !this.watching && this.listening ? AUDIO_ONLY : Number(this.watching), [this.owner]);
    }
  }

  watch(owner: string, watching: boolean, listening = watching) {
    if (this.owner === owner && this.watching === watching && this.listening === listening) return;
    this.listening = listening;
    this.owner = owner;
    this.watching = watching;
    this.report();
  }

  publish(sharing: boolean, canSleep: boolean) {
    const starting = sharing && !this.sharing;
    this.sharing = sharing;
    this.canSleep = canSleep;
    this.refresh();
    if (starting) this.send(PROBE, [...this.room.remoteParticipants.keys()]);
  }

  private control = (packet: Uint8Array, peer?: RemoteParticipant, _kind?: unknown, topic?: string) => {
    if (topic !== WATCH_TOPIC || !peer || packet.length !== 1 ||
        this.room.remoteParticipants.get(peer.identity) !== peer) return;
    if (packet[0] === PROBE) {
      if (peer.identity === this.owner) this.report();
      return;
    }
    if (!this.sharing || (packet[0] > 1 && (!this.onInterest || packet[0] !== AUDIO_ONLY))) return;
    this.onInterest?.(peer, packet[0] === 1, packet[0] !== 0);
    if (packet[0] === 1) this.disabled.delete(peer.sid);
    else this.disabled.add(peer.sid);
    this.refresh();
  };

  private joined = (peer: RemoteParticipant) => {
    if (this.owner === peer.identity) this.report();
    this.refresh();
    if (this.sharing) this.send(PROBE, [peer.identity]);
  };
  private left = (peer: RemoteParticipant) => {
    this.disabled.delete(peer.sid);
    this.refresh();
  };
  private reconnect = () => {
    this.refresh();
    this.report();
    if (this.sharing) this.send(PROBE, [...this.room.remoteParticipants.keys()]);
  };

  private refresh() {
    // A legacy viewer has no opt-out protocol. Include them until explicitly disabled.
    const peers = this.room.remoteParticipants;
    this.viewers = new Map([...peers].filter(([, p]) => !this.disabled.has(p.sid)));
    // A direct viewer can be active while the SFU is entirely unreachable.
    for(const [id,watching] of this.direct){
      if(watching)this.viewers.set(id,{identity:id});
      else this.viewers.delete(id);
    }
    this.destinations = [...this.viewers.keys()];
    if (!this.sharing || !this.canSleep || this.viewers.size) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.standby = false;
    } else if (this.timer === undefined && !this.standby) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.standby = true;
        this.refresh();
      }, IDLE_MS);
    }
    const count = this.sharing ? this.viewers.size : 0;
    if (this.lastCount === count && this.lastStandby === this.standby) return;
    this.lastCount = count;
    this.lastStandby = this.standby;
    this.update({count, standby: this.standby});
  }
  private lastStandby = false;

  dispose() {
    clearTimeout(this.timer);
    this.room.off(RoomEvent.DataReceived, this.control)
      .off(RoomEvent.ParticipantConnected, this.joined)
      .off(RoomEvent.ParticipantDisconnected, this.left)
      .off(RoomEvent.Reconnected, this.reconnect)
      .off(RoomEvent.Connected, this.reconnect);
  }
}
