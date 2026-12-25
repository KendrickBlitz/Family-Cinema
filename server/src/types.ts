export type StreamMode = 'vod' | 'live';
export type ScreenSourceMode = 'direct_stream' | 'webrtc_screenshare' | 'nas_movie';
export type NasWanProfile = 'original' | 'wan_8m' | 'wan_4m' | 'wan_2m';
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
export type SoundCategory = 'meme' | 'cheer' | 'boo' | 'custom' | 'bgm';
export type ScreenAspectMode = 'contain' | 'cover' | 'stretch' | '16:9' | '21:9' | '4:3';

export interface ScreenTransformConfig {
  aspectMode: ScreenAspectMode;
  cropTop: number;
  cropBottom: number;
  cropLeft: number;
  cropRight: number;
}

export interface SecondaryPipConfig {
  enabled: boolean;
  corner: 'br' | 'bl' | 'tr' | 'tl';
  scale: number;
  cropTop: number;
  cropBottom: number;
  cropLeft: number;
  cropRight: number;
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

export interface KnockRequestItem {
  knockId: string;
  lobbySocketId: string;
  nickname: string;
  note: string;
  avatar: FanAvatar;
  ipMasked: string;
  isLan: boolean;
  requestedAt: number;
}

export interface ApprovedSession {
  sessionId: string;
  userId: string;
  nickname: string;
  role: 'host' | 'viewer';
  canScreenShare: boolean;
  isLan: boolean;
  avatar: FanAvatar;
  activeSocketId: string | null;
  disconnectedAt: number | null;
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

export interface ActiveNasMovieState {
  ticket: string;
  filename: string;
  durationSec: number;
  wanProfile: NasWanProfile;
  needsRemux: boolean;
  hasSubtitle: boolean;
  audioTrackIndex: number;
}

export interface RoomStateSnapshot {
  deployMode: string;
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
  // 零知识端到端加密信封：开启 E2EE 时 streamUrl/streamTitle/referer/secondaryStream 在服务端均为空或占位符，真实内容仅存于此 AES-256-GCM 密文中
  encryptedMediaEnvelope?: string | null;
  identities?: Partial<Record<'primary' | 'secondary', {
    originalUrl: string;
    platformKey?: string;
    roomId?: string | null;
    isLive: boolean;
    protocol: string;
  }>>;
  nasMovie: ActiveNasMovieState | null;
  secondaryStream: SecondaryAudioStream | null;
  screenTransform: ScreenTransformConfig;
  isPlaying: boolean;
  baseMediaTime: number;
  baseServerTime: number;
  playbackRate: number;
  targetLiveLatencySec: number;
  curtainOpen: boolean;
  houseLightsOn: boolean;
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
