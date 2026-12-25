import crypto from 'node:crypto';
import type {
  ActiveNasMovieState,
  ApprovedSession,
  FanAvatar,
  FanAvatarPatch,
  KnockRequestItem,
  NasWanProfile,
  RoomStateSnapshot,
  ScreenAspectMode,
  ScreenSourceMode,
  ScreenTransformConfig,
  SecondaryAudioStream,
  StreamMode,
  TheaterLook,
  TheaterMember,
} from './types.js';

export const DEFAULT_SCREEN_TRANSFORM: ScreenTransformConfig = {
  aspectMode: 'contain',
  cropTop: 0,
  cropBottom: 0,
  cropLeft: 0,
  cropRight: 0,
};

export const TOTAL_THEATER_SEATS = 21;

// The classic and coordinated rooms share one allowlist. Keep it in sync
// with the embedded Rust server's merge_avatar in room_store.rs.
export const detailRanges={
  headForm:[0,3], faceCut:[0,3],
  faceWidth:[-2,2], faceLength:[-2,2], chin:[-2,2], cheek:[-2,2],
  eyeAspect:[-2,2], eyeTilt:[-2,2], irisSize:[-2,2], irisShade:[0,2],
  shine:[0,3], upperLash:[0,3], lowerLash:[0,3], lid:[0,2],
  lidOffset:[-2,2], eyeShadow:[0,3], browWidth:[-2,2], browWeight:[-2,2],
  browTilt:[-2,2], browHeight:[-2,2], browCurve:[-2,2], nose:[0,3],
  noseSize:[-2,2], mouthWidth:[-2,2], lipColor:[0,3], blush:[0,3],
  eyeCut:[0,2], freckles:[0,2], beautyMark:[0,2],
} as const;
export const detailKeys=Object.keys(detailRanges) as (keyof typeof detailRanges)[];
const traitRanges = {
  ...detailRanges,
  faceShape: [0, 3], skinTone: [0, 5], hairColor: [0, 5],
  eyes: [0, 3], brows: [0, 3], mouth: [0, 3],
  irisColor: [0, 5], beard: [0, 3], eyeSize: [-2, 2], mouthHeight: [-2, 2], glassesSize: [-2, 2],
  eyeSpacing: [-2, 2], eyeHeight: [-2, 2],
} as const;
const traitKeys = Object.keys(traitRanges) as (keyof typeof traitRanges)[];

// Version 1: layer, fill, nib, opacity, RGB and pairs of byte coordinates.
export function validArt(value:unknown):value is string {
  if(typeof value!=='string'||value.length>6144||!value.startsWith('1:'))return false;
  const strokes=value.slice(2).split('.');
  return strokes.length<=64&&strokes.every(s=>/^[0-4][01][0-4][1-4][0-9a-f]{6}(?:[0-9a-f]{4})+$/.test(s)
    &&(s[1]==='0'||s.length>=22));
}
// Packed palette + nib + one or more byte-coordinate pairs, never SVG or image data.
export function validDoodle(value:unknown):value is string {
  if(typeof value!=='string'||!value.length||value.length>1024)return false;
  const strokes=value.split('.');
  return strokes.length<=24&&strokes.every(s=>/^[0-7][0-2](?:[0-9a-f]{4})+$/.test(s));
}

export function applyAvatar(base: FanAvatar, patch?: FanAvatarPatch): FanAvatar {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
  const result = { ...base };
  for (const key of ['jacketColor', 'glowstickColor'] as const) {
    const color = patch[key];
    if (typeof color === 'string' && /^#[a-f0-9]{6}$/i.test(color.trim())) result[key] = color.trim();
  }
  if (patch.teamId === null) result.teamId = null;
  else if (typeof patch.teamId === 'string') result.teamId = patch.teamId.trim().slice(0, 40) || null;
  if (typeof patch.badgeText === 'string') result.badgeText = patch.badgeText.trim().slice(0, 8);
  if (patch.accessory && ['none', 'cap', 'glasses', 'headband'].includes(patch.accessory))
    result.accessory = patch.accessory;
  const hair = patch.hairStyle;
  if (hair !== undefined && Number.isInteger(hair) && hair >= 0 && hair <= 8) result.hairStyle = hair;
  for (const key of traitKeys) {
    const value = patch[key];
    const [min, max] = traitRanges[key];
    if (value === null) delete result[key];
    else if (value !== undefined && Number.isInteger(value) && value >= min && value <= max)
      result[key] = value;
  }
  if (patch.art === null) delete result.art;
  else if (validArt(patch.art)) result.art = patch.art;
  if (patch.doodle === null) delete result.doodle;
  else if (validDoodle(patch.doodle)) result.doodle = patch.doodle;
  if (patch.eyewear === null) delete result.eyewear;
  else if (patch.eyewear && ['none', 'round', 'square', 'sun'].includes(patch.eyewear))
    result.eyewear = patch.eyewear;
  if (patch.headwear === null) delete result.headwear;
  else if (patch.headwear && ['none', 'band', 'cap', 'beanie'].includes(patch.headwear))
    result.headwear = patch.headwear;
  return result;
}

export function createDefaultAvatar(nickname: string): FanAvatar {
  const palette = ['#ef4444', '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899'];
  const sticks = ['#22d3ee', '#a855f7', '#facc15', '#4ade80', '#fb7185'];
  const hash = Array.from(nickname).reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return {
    jacketColor: palette[hash % palette.length],
    hairStyle: hash % 4,
    accessory: 'none',
    glowstickColor: sticks[(hash >> 1) % sticks.length],
    badgeText: nickname.slice(0, 8),
  };
}

export class TheaterRoomStore {
  private graceMs: number;
  private deployMode: string;
  private e2eeRequired: boolean;
  private homeUploadLimitMbps: number;

  private knockQueue = new Map<string, KnockRequestItem>();
  private sessions = new Map<string, ApprovedSession>();
  private memberRuntime = new Map<string, { seatId: number | null; driftMs: number; look?: TheaterLook }>();
  private driftDirty = false;

  private state: Omit<
    RoomStateSnapshot,
    | 'serverNow'
    | 'members'
    | 'deployMode'
    | 'e2eeRequired'
    | 'homeUploadLimitMbps'
    | 'wanEgressMbps'
    | 'activeWanStreams'
  > = {
    sourceMode: 'direct_stream',
    screenSharerIdentity: null,
    screenSharerName: null,
    streamUrl: '',
    primaryAudioUrl: '',
    streamTitle: '等待房主选流、从 NAS 点片或开启 E2EE 投屏',
    mode: 'live',
    referer: '',
    encryptedMediaEnvelope: null,
    nasMovie: null,
    secondaryStream: null,
    screenTransform: { ...DEFAULT_SCREEN_TRANSFORM },
    isPlaying: false,
    baseMediaTime: 0,
    baseServerTime: Date.now(),
    playbackRate: 1.0,
    targetLiveLatencySec: 8,
    curtainOpen: true,
    houseLightsOn: false,
    propsMuted: false,
    bgmTrack: null,
  };

  constructor(
    opts: {
      reconnectGraceSec?: number;
      deployMode?: string;
      e2eeRequired?: boolean;
      homeUploadLimitMbps?: number;
    } = {}
  ) {
    this.graceMs = (opts.reconnectGraceSec ?? 60) * 1000;
    this.deployMode = opts.deployMode || 'home_hybrid';
    this.e2eeRequired = opts.e2eeRequired ?? this.deployMode === 'cloud';
    this.homeUploadLimitMbps = opts.homeUploadLimitMbps ?? 30;
  }

  hasOnlineHost(): boolean {
    for (const s of this.sessions.values()) {
      if (s.role === 'host' && s.activeSocketId !== null) return true;
    }
    return false;
  }

  finishIfUnhosted() {
    if (this.hasOnlineHost()) return;
    const sessions = [...this.sessions.values()];
    const knocks = this.listKnocks();
    this.knockQueue.clear();
    for (const session of sessions) this.revokeSession(session.sessionId);
    return { sessions, knocks };
  }

  enqueueKnock(params: {
    lobbySocketId: string;
    nickname: string;
    note: string;
    avatar?: Partial<FanAvatar>;
    ipMasked: string;
    isLan: boolean;
  }): KnockRequestItem {
    for (const [kid, item] of this.knockQueue.entries()) {
      if (item.lobbySocketId === params.lobbySocketId) this.knockQueue.delete(kid);
    }
    const knockId = `knk_${crypto.randomBytes(6).toString('hex')}`;
    const baseAvatar = createDefaultAvatar(params.nickname);
    const item: KnockRequestItem = {
      knockId,
      lobbySocketId: params.lobbySocketId,
      nickname: params.nickname,
      note: params.note,
      avatar: applyAvatar(baseAvatar, params.avatar),
      ipMasked: params.ipMasked,
      isLan: params.isLan,
      requestedAt: Date.now(),
    };
    this.knockQueue.set(knockId, item);
    return item;
  }

  removeKnockBySocket(lobbySocketId: string): boolean {
    let removed = false;
    for (const [kid, item] of this.knockQueue.entries()) {
      if (item.lobbySocketId === lobbySocketId) {
        this.knockQueue.delete(kid);
        removed = true;
      }
    }
    return removed;
  }

  popKnock(knockId: string): KnockRequestItem | null {
    const item = this.knockQueue.get(knockId) || null;
    if (item) this.knockQueue.delete(knockId);
    return item;
  }

  listKnocks(): KnockRequestItem[] {
    return Array.from(this.knockQueue.values()).sort((a, b) => a.requestedAt - b.requestedAt);
  }

  createApprovedSession(params: {
    nickname: string;
    role: 'host' | 'viewer';
    canScreenShare: boolean;
    isLan: boolean;
    avatar?: Partial<FanAvatar>;
  }): ApprovedSession {
    const sessionId = `ses_${crypto.randomBytes(10).toString('hex')}`;
    const userId = `u_${crypto.randomBytes(6).toString('hex')}`;
    const baseAvatar = createDefaultAvatar(params.nickname);
    const session: ApprovedSession = {
      sessionId,
      userId,
      nickname: params.nickname,
      role: params.role,
      canScreenShare: params.role === 'host' ? true : params.canScreenShare,
      isLan: params.isLan,
      avatar: applyAvatar(baseAvatar, params.avatar),
      activeSocketId: null,
      disconnectedAt: null,
    };
    this.sessions.set(sessionId, session);
    return session;
  }

  validateSession(sessionId: string): ApprovedSession | null {
    this.pruneExpiredSessions();
    return this.sessions.get(sessionId) || null;
  }

  revokeSessionByUserId(userId: string): ApprovedSession | null {
    for (const [sid, session] of this.sessions.entries()) {
      if (session.userId === userId) {
        this.sessions.delete(sid);
        this.memberRuntime.delete(userId);
        if (this.state.screenSharerIdentity === userId) {
          this.state.sourceMode = this.state.nasMovie ? 'nas_movie' : 'direct_stream';
          this.state.screenSharerIdentity = null;
          this.state.screenSharerName = null;
        }
        return session;
      }
    }
    return null;
  }

  revokeSession(sessionId: string) {
    const s = this.sessions.get(sessionId);
    if (s) {
      this.memberRuntime.delete(s.userId);
      if (this.state.screenSharerIdentity === s.userId) {
        this.state.sourceMode = this.state.nasMovie ? 'nas_movie' : 'direct_stream';
        this.state.screenSharerIdentity = null;
        this.state.screenSharerName = null;
      }
      this.sessions.delete(sessionId);
    }
  }

  pruneExpiredSessions() {
    const now = Date.now();
    const hostGraceMs = Math.max(this.graceMs, 5 * 60_000);
    for (const [sid, s] of this.sessions.entries()) {
      if (s.activeSocketId === null && s.disconnectedAt !== null) {
        const limit = s.role === 'host' ? hostGraceMs : this.graceMs;
        if (now - s.disconnectedAt > limit) {
          this.memberRuntime.delete(s.userId);
          this.sessions.delete(sid);
        }
      }
    }
  }

  private isSeatOccupiedByOther(seatId: number, excludeUserId: string): boolean {
    for (const other of this.sessions.values()) {
      if (other.activeSocketId !== null && other.userId !== excludeUserId) {
        const rt = this.memberRuntime.get(other.userId);
        if (rt?.seatId === seatId) return true;
      }
    }
    return false;
  }

  bindSocket(sessionId: string, socketId: string, isLan: boolean): ApprovedSession | null {
    const s = this.validateSession(sessionId);
    if (!s) return null;
    s.activeSocketId = socketId;
    s.isLan = isLan;
    s.disconnectedAt = null;
    const existing = this.memberRuntime.get(s.userId);
    if (!existing) {
      this.memberRuntime.set(s.userId, {
        seatId: this.findOptimalFreeSeat(),
        driftMs: 0,
      });
    } else if (existing.seatId === null || this.isSeatOccupiedByOther(existing.seatId, s.userId)) {
      existing.seatId = this.findOptimalFreeSeat();
    }
    return s;
  }

  unbindSocket(sessionId: string, socketId: string) {
    const s = this.sessions.get(sessionId);
    if (s && s.activeSocketId === socketId) {
      s.activeSocketId = null;
      s.disconnectedAt = Date.now();
      if (this.state.screenSharerIdentity === s.userId) {
        this.state.sourceMode = this.state.nasMovie ? 'nas_movie' : 'direct_stream';
        this.state.screenSharerIdentity = null;
        this.state.screenSharerName = null;
      }
    }
  }

  private findOptimalFreeSeat(): number | null {
    const taken = new Set<number>();
    for (const s of this.sessions.values()) {
      if (s.activeSocketId !== null) {
        const rt = this.memberRuntime.get(s.userId);
        if (rt?.seatId) taken.add(rt.seatId);
      }
    }
    const preferredOrder = [
      11, 10, 12, 9, 13, 8, 14,
      4, 3, 5, 2, 6, 1, 7,
      18, 17, 19, 16, 20, 15, 21,
    ];
    for (const seat of preferredOrder) {
      if (!taken.has(seat)) return seat;
    }
    return null;
  }

  pickSeat(userId: string, seatId: number): boolean {
    if (seatId < 1 || seatId > TOTAL_THEATER_SEATS) return false;
    for (const s of this.sessions.values()) {
      if (s.activeSocketId !== null && s.userId !== userId) {
        const rt = this.memberRuntime.get(s.userId);
        if (rt?.seatId === seatId) return false;
      }
    }
    const rt = this.memberRuntime.get(userId);
    if (!rt) return false;
    rt.seatId = seatId;
    return true;
  }

  updateLook(userId: string, yaw: number, pitch: number): TheaterLook | undefined {
    const runtime = this.memberRuntime.get(userId);
    const now = Date.now();
    if (!runtime?.seatId || !Number.isFinite(yaw) || !Number.isFinite(pitch) ||
        (runtime.look && now - runtime.look.updatedAt < 65)) return;
    const look = { yaw: Math.max(-1.3, Math.min(1.3, yaw)), pitch: Math.max(-0.55, Math.min(0.6, pitch)), updatedAt: now };
    runtime.look = look;
    return look;
  }

  updateAvatar(userId: string, patch: FanAvatarPatch): boolean {
    for (const s of this.sessions.values()) {
      if (s.userId === userId) {
        s.avatar = applyAvatar(s.avatar, patch);
        return true;
      }
    }
    return false;
  }

  setMemberScreenSharePerm(userId: string, canScreenShare: boolean): ApprovedSession | null {
    for (const s of this.sessions.values()) {
      if (s.userId === userId) {
        s.canScreenShare = s.role === 'host' ? true : canScreenShare;
        if (!s.canScreenShare && this.state.screenSharerIdentity === userId) {
          this.state.sourceMode = this.state.nasMovie ? 'nas_movie' : 'direct_stream';
          this.state.screenSharerIdentity = null;
          this.state.screenSharerName = null;
        }
        return s;
      }
    }
    return null;
  }

  reportDrift(userId: string, driftMs: number) {
    const rt = this.memberRuntime.get(userId);
    const next = Math.round(driftMs);
    if (rt && rt.driftMs !== next) {
      rt.driftMs = next;
      this.driftDirty = true;
    }
  }

  consumeDriftDirty(): boolean {
    if (!this.driftDirty) return false;
    this.driftDirty = false;
    return true;
  }

  /**
   * 支持明文直链与 E2EE 零知识加密信封：
   * 当携带 encryptedMediaEnvelope 时，服务端内存中 streamUrl / referer 均为空字符串，云服务商无法获知播放源
   */
  setDirectStream(payload: {
    streamUrl?: string;
    primaryAudioUrl?: string;
    streamTitle?: string;
    mode: StreamMode;
    referer?: string;
    targetLiveLatencySec?: number;
    encryptedMediaEnvelope?: string | null;
    identities?: RoomStateSnapshot['identities'];
  }) {
    const isEncrypted = Boolean(payload.encryptedMediaEnvelope);
    this.state = {
      ...this.state,
      sourceMode: 'direct_stream',
      screenSharerIdentity: null,
      screenSharerName: null,
      nasMovie: null,
      streamUrl: isEncrypted ? '' : (payload.streamUrl || '').trim(),
      primaryAudioUrl: isEncrypted ? '' : (payload.primaryAudioUrl || '').trim(),
      streamTitle: isEncrypted
        ? '🔒 E2EE 端到端加密信号'
        : payload.streamTitle?.trim() || '同步直链播放',
      mode: payload.mode,
      referer: isEncrypted ? '' : payload.referer?.trim() || '',
      encryptedMediaEnvelope: payload.encryptedMediaEnvelope || null,
      identities: isEncrypted ? undefined : payload.identities,
      isPlaying: true,
      baseMediaTime: 0,
      baseServerTime: Date.now(),
      playbackRate: 1.0,
      curtainOpen: true,
      targetLiveLatencySec: payload.targetLiveLatencySec ?? this.state.targetLiveLatencySec,
    };
  }

  setNasMovie(movie: ActiveNasMovieState) {
    this.state = {
      ...this.state,
      sourceMode: 'nas_movie',
      screenSharerIdentity: null,
      screenSharerName: null,
      nasMovie: movie,
      encryptedMediaEnvelope: null,
      identities: undefined,
      streamUrl: `/api/nas/stream/${movie.ticket}`,
      primaryAudioUrl: '',
      streamTitle: `🗄️ NAS: ${movie.filename}`,
      mode: 'vod',
      referer: '',
      secondaryStream: null,
      isPlaying: true,
      baseMediaTime: 0,
      baseServerTime: Date.now(),
      playbackRate: 1.0,
      curtainOpen: true,
    };
  }

  setNasWanProfile(wanProfile: NasWanProfile) {
    if (this.state.nasMovie) {
      this.state.nasMovie = { ...this.state.nasMovie, wanProfile };
    }
  }

  setSecondaryStream(payload: SecondaryAudioStream | null) {
    this.state.secondaryStream = payload
      ? {
          streamUrl: payload.streamUrl.trim(),
          streamTitle: payload.streamTitle?.trim() || '副路解说音轨',
          referer: payload.referer?.trim() || '',
          offsetSec: Math.max(-90, Math.min(90, Number((payload.offsetSec || 0).toFixed(2)))),
          pip: payload.pip
            ? {
                enabled: Boolean(payload.pip.enabled),
                corner: payload.pip.corner || 'br',
                scale: Math.max(0.15, Math.min(0.5, Number(payload.pip.scale || 0.26))),
                cropTop: Math.max(0, Math.min(0.85, Number(payload.pip.cropTop || 0))),
                cropBottom: Math.max(0, Math.min(0.85, Number(payload.pip.cropBottom || 0))),
                cropLeft: Math.max(0, Math.min(0.85, Number(payload.pip.cropLeft || 0))),
                cropRight: Math.max(0, Math.min(0.85, Number(payload.pip.cropRight || 0))),
              }
            : undefined,
        }
      : null;
  }

  replaceEncryptedEnvelope(value:string|null){
    this.state.encryptedMediaEnvelope=value;
  }

  setScreenTransform(patch: Partial<ScreenTransformConfig>) {
    const allowedModes: ScreenAspectMode[] = ['contain', 'cover', 'stretch', '16:9', '21:9', '4:3'];
    const cur = this.state.screenTransform;
    const nextMode =
      patch.aspectMode && allowedModes.includes(patch.aspectMode) ? patch.aspectMode : cur.aspectMode;
    const clampCrop = (v: unknown, fallback: number) =>
      typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(0.45, Number(v.toFixed(3)))) : fallback;
    this.state.screenTransform = {
      aspectMode: nextMode,
      cropTop: clampCrop(patch.cropTop, cur.cropTop),
      cropBottom: clampCrop(patch.cropBottom, cur.cropBottom),
      cropLeft: clampCrop(patch.cropLeft, cur.cropLeft),
      cropRight: clampCrop(patch.cropRight, cur.cropRight),
    };
  }

  adjustSecondaryOffset(offsetSec: number) {
    if (this.state.secondaryStream) {
      this.state.secondaryStream.offsetSec = Math.max(
        -90,
        Math.min(90, Number(offsetSec.toFixed(2)))
      );
    }
  }

  setScreenShareState(params: { active: boolean; sharerIdentity: string; sharerName: string }) {
    if (params.active) {
      this.state.sourceMode = 'webrtc_screenshare';
      this.state.screenSharerIdentity = params.sharerIdentity;
      this.state.screenSharerName = params.sharerName;
      this.state.curtainOpen = true;
    } else if (this.state.screenSharerIdentity === params.sharerIdentity) {
      this.state.sourceMode = this.state.nasMovie ? 'nas_movie' : 'direct_stream';
      this.state.screenSharerIdentity = null;
      this.state.screenSharerName = null;
    }
  }

  applyPlaybackControl(payload: {
    isPlaying?: boolean;
    mediaTime?: number;
    playbackRate?: number;
    targetLiveLatencySec?: number;
    curtainOpen?: boolean;
    sourceMode?: ScreenSourceMode;
  }) {
    const now = Date.now();
    const currentEstimated = this.state.isPlaying
      ? this.state.baseMediaTime + ((now - this.state.baseServerTime) / 1000) * this.state.playbackRate
      : this.state.baseMediaTime;

    this.state = {
      ...this.state,
      sourceMode: payload.sourceMode ?? this.state.sourceMode,
      isPlaying: payload.isPlaying ?? this.state.isPlaying,
      baseMediaTime: payload.mediaTime ?? currentEstimated,
      baseServerTime: now,
      playbackRate: payload.playbackRate ?? this.state.playbackRate,
      targetLiveLatencySec: payload.targetLiveLatencySec ?? this.state.targetLiveLatencySec,
      curtainOpen: payload.curtainOpen ?? this.state.curtainOpen,
    };
  }

  setHouseLights(on: boolean): boolean {
    if (this.state.houseLightsOn === on) return false;
    this.state.houseLightsOn = on;
    return true;
  }

  setPropsMuted(muted: boolean) {
    this.state.propsMuted = muted;
  }

  setBgm(bgm: RoomStateSnapshot['bgmTrack']) {
    this.state.bgmTrack = bgm;
  }

  getSnapshot(egressStats = { wanEgressMbps: 0, activeWanStreams: 0 }): RoomStateSnapshot {
    this.pruneExpiredSessions();
    const members: TheaterMember[] = [];
    for (const s of this.sessions.values()) {
      if (s.activeSocketId !== null) {
        const rt = this.memberRuntime.get(s.userId);
        members.push({
          userId: s.userId,
          nickname: s.nickname,
          role: s.role,
          canScreenShare: s.canScreenShare,
          isLan: s.isLan,
          seatId: rt?.seatId ?? null,
          driftMs: rt?.driftMs ?? 0,
          avatar: s.avatar,
          look: rt?.look,
        });
      }
    }
    return {
      ...this.state,
      deployMode: this.deployMode,
      e2eeRequired: this.e2eeRequired,
      homeUploadLimitMbps: this.homeUploadLimitMbps,
      wanEgressMbps: egressStats.wanEgressMbps,
      activeWanStreams: egressStats.activeWanStreams,
      serverNow: Date.now(),
      members,
    };
  }
}
