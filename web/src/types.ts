export type StreamMode = 'vod' | 'live';
export type StreamSlot = 'primary' | 'secondary';
export type PlatformKey = 'bilibili' | 'huya' | 'douyu' | 'douyin' | 'youtube' | 'twitch';
export type StageLayoutMode = 'theater_pip' | 'split_lr' | 'split_tb';
export type ScreenSourceMode = 'direct_stream' | 'webrtc_screenshare' | 'nas_movie';
export type NasWanProfile = 'original' | 'wan_8m' | 'wan_4m' | 'wan_2m';
export type TheaterCameraMode = 'seat' | 'cinema' | 'focus' | 'overview' | 'audience';
export type TheaterReactionType =
  | 'cheer'
  | 'oooh'
  | 'clap'
  | 'nooo'
  | 'fireworks'
  | 'throw_tomato'
  | 'throw_egg'
  | 'throw_rose'
  | 'throw_popcorn'
  | 'throw_slipper'
  | 'throw_confetti'
  | 'throw_house';

export const THEATER_REACTION_SHORTCUTS = [
  { key: '1', type: 'cheer', label: '欢呼' },
  { key: '2', type: 'oooh', label: '惊呼' },
  { key: '3', type: 'clap', label: '鼓掌' },
  { key: '4', type: 'nooo', label: '飞番茄' },
  { key: '5', type: 'fireworks', label: '烟花' },
] as const satisfies ReadonlyArray<{ key: string; type: TheaterReactionType; label: string }>;
export type SoundCategory = 'meme' | 'cheer' | 'boo' | 'custom' | 'bgm';
export type DenoiseMode = 'rnnoise' | 'browser' | 'off';
export type ScreenAspectMode = 'contain' | 'cover' | 'stretch' | '16:9' | '21:9' | '4:3';

export interface ScreenTransformConfig {
  aspectMode: ScreenAspectMode;
  cropTop: number;
  cropBottom: number;
  cropLeft: number;
  cropRight: number;
}

export const DEFAULT_SCREEN_TRANSFORM: ScreenTransformConfig = {
  aspectMode: 'contain',
  cropTop: 0,
  cropBottom: 0,
  cropLeft: 0,
  cropRight: 0,
};

export interface SecondaryPipConfig {
  enabled: boolean;
  corner: 'br' | 'bl' | 'tr' | 'tl';
  scale: number;
  cropTop: number;
  cropBottom: number;
  cropLeft: number;
  cropRight: number;
  freeX?: number;
  freeY?: number;
}

export const DEFAULT_PIP: SecondaryPipConfig = {
  enabled: false, corner: 'br', scale: 0.26,
  cropTop: 0, cropBottom: 0, cropLeft: 0, cropRight: 0,
};

export interface CaptureSourceItem {
  id: string;
  name: string;
  kind: 'screen' | 'window' | 'picked';
  process?: string;
  className?: string;
  extra?: boolean;
  displayId: string;
  thumbnailDataUrl: string;
  appIconDataUrl: string;
}

export type ScreenShareAudioMode = 'window' | 'system_no_self' | 'system' | 'none';
export type ScreenShareVideoCodec = 'auto' | 'h264' | 'h265' | 'av1' | 'vp9';

export interface ScreenSharePublishConfig {
  sourceId: string | null;
  audioWindowId?: string;
  sourceName: string;
  resolution: '720p' | '1080p' | '1440p';
  fps: 15 | 30 | 60;
  maxBitrateKbps: number;
  contentHint: 'motion' | 'detail';
  videoCodec: ScreenShareVideoCodec;
  h264Relay?: boolean;
  lowUplink?: boolean;
  audioMode: ScreenShareAudioMode;
  audioGain: number;
  audioMuted: boolean;
  transform: ScreenTransformConfig;
}

export interface ResolvedStreamOption {
  id: string;
  label: string;
  url: string;
  audioUrl?: string;
  protocol: 'hls' | 'flv' | 'mp4' | 'other';
  width?: number;
  height?: number;
  fps?: number;
  tbrKbps?: number;
  referer?: string;
  userAgent?: string;
  lineName?: string;
  qualityLabel?: string;
}

export interface ResolvedStreamResult {
  platform: string;
  platformKey?: PlatformKey | 'direct';
  roomId?: string | null;
  title: string;
  author?: string;
  isLive: boolean;
  originalUrl: string;
  referer?: string;
  options: ResolvedStreamOption[];
  warning?: string;
}

export interface StreamIdentity {
  platformKey?: ResolvedStreamResult['platformKey'];
  roomId?: ResolvedStreamResult['roomId'];
  originalUrl: string;
  isLive: boolean;
  protocol: ResolvedStreamOption['protocol'];
}

export interface LiveDanmakuItem {
  id: string;
  platform: PlatformKey;
  author: string;
  text: string;
  color: string;
  kind: 'chat' | 'gift' | 'superchat';
  receivedAtMs: number;
}

export interface LiveDanmakuStatusEvent {
  kind: 'liveDanmakuStatus';
  slot: StreamSlot;
  platform?: PlatformKey;
  status: 'connecting' | 'connected' | 'disconnected' | 'error' | 'stopped' | 'unsupported';
  message?: string | null;
}

export type PlatformLoginStatus = Record<PlatformKey, {
  loggedIn: boolean;
  updatedAt: number | null;
  verification?: 'verified' | 'invalid' | 'unknown' | 'saved' | 'none';
  checkedAt?: number | null;
}>;
export type PlatformCookieInput = string | Array<{
  name: string;
  value: string;
  domain?: string;
  expirationDate?: number;
}>;
export interface PlatformLoginResult {
  ok: boolean;
  platform: PlatformKey;
  loggedIn: boolean;
  cookieCount?: number;
  saved?: boolean;
  verification?: PlatformLoginStatus[PlatformKey]['verification'];
}

// A missing trait keeps the nickname-derived style of older rooms.
export interface AvatarTraits {
  faceShape?: number;
  skinTone?: number;
  hairColor?: number;
  eyes?: number;
  brows?: number;
  mouth?: number;
  eyeSpacing?: number;
  eyeHeight?: number;
  irisColor?: number;
  beard?: number;
  eyeSize?: number;
  mouthHeight?: number;
  glassesSize?: number;
  faceWidth?: number;
  faceLength?: number;
  chin?: number;
  cheek?: number;
  eyeCut?: number;
  eyeAspect?: number;
  eyeTilt?: number;
  irisSize?: number;
  irisShade?: number;
  shine?: number;
  upperLash?: number;
  lowerLash?: number;
  lid?: number;
  lidOffset?: number;
  eyeShadow?: number;
  browWidth?: number;
  browWeight?: number;
  browTilt?: number;
  browHeight?: number;
  browCurve?: number;
  nose?: number;
  noseSize?: number;
  mouthWidth?: number;
  lipColor?: number;
  blush?: number;
  freckles?: number;
  beautyMark?: number;
  headForm?: number;
  faceCut?: number;
  art?: string;
  doodle?: string;
  eyewear?: 'none' | 'round' | 'square' | 'sun';
  headwear?: 'none' | 'band' | 'cap' | 'beanie';
}

export interface FanAvatar extends AvatarTraits {
  teamId?: string | null;
  jacketColor: string;
  hairStyle: number;
  accessory: 'none' | 'cap' | 'glasses' | 'headband';
  glowstickColor: string;
  badgeText: string;
}

// On the wire, omit a trait to keep it or send null to restore its default.
export type FanAvatarPatch = Partial<Omit<FanAvatar, keyof AvatarTraits>> & {
  [K in keyof AvatarTraits]: AvatarTraits[K] | null;
};

export interface AuthUser {
  userId: string;
  nickname: string;
  role: 'host' | 'viewer';
  canScreenShare: boolean;
  isLan?: boolean;
  avatar: FanAvatar;
}

export interface AuthSessionBundle {
  inviteStage?:string;
  roomCode?: string;
  preferDirect?: boolean;
  syncPlayout?: boolean;
  adaptiveRate?: boolean;
  treeBudget?: number;
  treeRole?: import('./utils/videoTree').TreeRole;
  serverUrl: string;
  token: string;
  user: AuthUser;
  livekitUrl: string;
  livekitToken: string;
  casualAvatar: FanAvatar;
  // 仅驻留本地内存、绝不发往服务器的零知识端到端密钥暗语
  e2eePassphrase: string;
}

export interface KnockRequestItem {
  invitedHandle?:string;
  joinKey?: string;
  knockId: string;
  lobbySocketId: string;
  nickname: string;
  note: string;
  avatar: FanAvatar;
  ipMasked: string;
  isLan: boolean;
  requestedAt: number;
}

export interface TheaterLook {
  yaw: number;
  pitch: number;
  updatedAt: number;
}

export interface TheaterMember {
  userId: string;
  nickname: string;
  role: 'host' | 'viewer';
  canScreenShare: boolean;
  isLan: boolean;
  seatId: number | null;
  driftMs: number;
  avatar: FanAvatar;
  look?: TheaterLook;
}

export interface SecondaryAudioStream {
  streamUrl: string;
  streamTitle: string;
  referer?: string;
  offsetSec: number;
  pip?: SecondaryPipConfig;
}

export interface EncryptedMediaClearPayload {
  streamUrl: string;
  primaryAudioUrl?: string;
  streamTitle: string;
  referer?: string;
  secondaryStream: SecondaryAudioStream | null;
  identities?: Partial<Record<StreamSlot, StreamIdentity>>;
}

export interface ActiveNasMovieState {
  ticket: string;
  filename: string;
  durationSec: number;
  wanProfile: NasWanProfile;
  needsRemux: boolean;
  hasSubtitle: boolean;
  audioTrackIndex: number;
}

export interface NasEntryItem {
  name: string;
  relPath: string;
  isDir: boolean;
  sizeBytes: number;
  ext: string;
  hasExternalSub: boolean;
}

export interface ProbedMediaInfo {
  relPath: string;
  filename: string;
  sizeBytes: number;
  durationSec: number;
  videoCodec: string;
  audioTracks: Array<{ index: number; codec: string; language?: string; title?: string }>;
  embeddedSubCount: number;
  externalSubRelPath: string | null;
  needsAudioRemux: boolean;
}

export interface RoomStateSnapshot {
  deployMode: string;
  publicMode?: boolean;
  e2eeRequired: boolean;
  homeUploadLimitMbps: number;
  wanEgressMbps: number;
  activeWanStreams: number;
  sourceMode: ScreenSourceMode;
  screenSharerIdentity: string | null;
  screenSharerName: string | null;
  streamUrl: string;
  primaryAudioUrl?: string;
  streamTitle: string;
  mode: StreamMode;
  referer?: string;
  encryptedMediaEnvelope?: string | null;
  nasMovie: ActiveNasMovieState | null;
  secondaryStream: SecondaryAudioStream | null;
  identities?: EncryptedMediaClearPayload['identities'];
  screenTransform?: ScreenTransformConfig;
  isPlaying: boolean;
  baseMediaTime: number;
  baseServerTime: number;
  playbackRate: number;
  targetLiveLatencySec: number;
  curtainOpen: boolean;
  houseLightsOn?: boolean;
  propsMuted: boolean;
  bgmTrack: {
    soundId: string;
    name: string;
    url: string;
    encrypted?: boolean;
    encryptedMeta?: string;
    mimeType?: string;
    isPlaying: boolean;
    startedAt: number;
  } | null;
  serverNow: number;
  members: TheaterMember[];
}

export interface ChatMessageItem {
  id: string;
  userId: string;
  nickname: string;
  role: 'host' | 'viewer';
  text: string;
  encryptedChatEnvelope?: string;
  danmaku: boolean;
  color: string;
  timestamp: number;
}

export interface SoundItem {
  id: string;
  name: string;
  category: SoundCategory;
  emoji: string;
  url: string;
  builtin?: boolean;
  encrypted?: boolean;
  encryptedMeta?: string;
  mimeType?: string;
  uploadedBy?: string;
  uploadedByUserId?: string;
}

export interface SoundPlayEvent {
  soundId: string;
  name: string;
  url: string;
  emoji: string;
  encrypted?: boolean;
  encryptedMeta?: string;
  mimeType?: string;
  triggeredBy: string;
  seatId: number | null;
  serverStartTime: number;
}

export interface TheaterReactionEvent {
  id: string;
  userId: string;
  nickname: string;
  seatId: number | null;
  type: TheaterReactionType;
  timestamp: number;
}

export interface VoiceClipEvent {
  id: string;
  userId: string;
  nickname: string;
  badgeText: string;
  seatId: number | null;
  encryptedAudioB64?: string;
  plainAudioB64?: string;
  mimeType?: string;
  timestamp: number;
}

// All three terraces share one shallow arc in plan. The side aisles
// continue at the end of the arc with level, straight treads.
export const tierHalf = 5.1;
export const seatBend = .0265;
export function tierOffset(x:number) {
  return -seatBend * Math.min(x*x, tierHalf*tierHalf);
}

export function getSeatPosition3D(seatId: number): [number, number, number] {
  const clamped = Math.max(1, Math.min(21, seatId));
  const row = Math.floor((clamped - 1) / 7);
  const col = (clamped - 1) % 7;
  const x = (col - 3) * 1.35;
  const y = row * 0.58;
  const z = -1.8 + row * 2.15 + tierOffset(x);
  return [x, y, z];
}
