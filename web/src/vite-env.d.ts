/// <reference types="vite/client" />

interface UpnpMappingReport {
  supported: boolean;
  routerWanIp: string;
  isCgnatSuspected: boolean;
  mappedPorts: string[];
  failedPorts: string[];
  note: string;
}

interface LocalServerStatus {
  running: boolean;
  starting: boolean;
  external: boolean;
  port: number;
  localUrl: string;
  lanUrl: string;
  lanIp: string;
  lanIps: string[];
  publicMode?: boolean;
  publicIp?: string;
  customPublicHost?: string;
  publicUrl?: string;
  upnpReport?: UpnpMappingReport | null;
  hostPassword: string;
  moviesDir: string;
  deployMode: string;
  serverBundleAvailable: boolean;
  livekitAvailable: boolean;
  livekitRunning: boolean;
  livekitNote: string;
  lastError: string;
  recentLogs: string[];
}

interface DesktopUpdateInfo {
  ok: true;
  available: boolean;
  currentVersion: string;
  latestVersion: string;
  minSupportedVersion: string;
  forceUpdate: boolean;
  notes: string;
  publishedAt: string;
  packageKind: 'patch' | 'full';
  downloadSize: number;
  sourceUrl: string;
}

type DesktopUpdateCheck = DesktopUpdateInfo | { ok: false; currentVersion: string; error: string };

interface DesktopUpdateProgress {
  kind: 'updateProgress';
  phase: 'downloading' | 'verifying' | 'ready' | 'staging' | 'installing' | 'restarting';
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
}

interface Window {
  syncstageDesktop?: {
    isDesktop?: boolean;
    appVersion?: string;
    windowsDisplayCapture?: boolean;
    configureVoiceKey?: (key: number | null) => Promise<void>;
    onVoiceKey?: (callback: (key: number, down: boolean) => void) => () => void;
    probeHevcEncoder?: () => Promise<string | null>;
    probeHardwareCodecs?: () => Promise<{hevc: string | null; av1: string | null}>;
    ocrHudImage?: (imageBase64: string) => Promise<{ ok: true; text: string }>;
    getWindowCovered?: () => Promise<boolean>;
    openRtxVideo?: (size: number[]) => {
      ready: Promise<ArrayBuffer>;
      frame(level: number): Promise<number>;
      close(): void;
    };
    setVideoStandby?: (source: string | MediaStreamTrack, paused: boolean) => void;
    onWindowClosing?: (callback: () => void) => () => void;
    onWindowMinimized?: (callback: (minimized: boolean) => void) => () => void;
    startEncodedCapture?: (params: {sessionId: string; sourceId: string; codec: 'h265' | 'av1';
      width: number; height: number; fps: number; bitrate: number},
      onFrame: (frame: import('./utils/webcodecsScreen').AccessUnit) => void,
      onStats: (stats: import('./utils/nativeScreenShare').NativeStats) => void,
      onEnded: (reason: string) => void) => Promise<void>;
    setCaptureBitrate?: (sessionId: string, bps: number) => void;
    requestKeyframe?: (sessionId: string) => void;
    stopEncodedCapture?: (sessionId: string) => Promise<void>;
    setRefererRule: (payload: { url: string; referer: string }) => void;
    listCaptureSources?: () => Promise<
      Array<{
        id: string;
        name: string;
        kind: 'screen' | 'window';
        displayId: string;
        thumbnailDataUrl: string;
        appIconDataUrl: string;
      }>
    >;
    prepareCapture?: (opts: {
      sourceId: string | null;
      audioMode: 'window' | 'system_no_self' | 'system' | 'none';
    }) => Promise<{ ok: boolean; wasapiAvailable?: boolean }>;
    startWasapiCapture?: (opts: {
      mode: 'window' | 'system_no_self';
      sourceId?: string | null;
    }) => Promise<{ ok: boolean; mode?: string; error?: string }>;
    stopWasapiCapture?: () => Promise<{ ok: boolean }>;
    onWasapiPcm?: (cb: (buf: Uint8Array) => void) => () => void;
    discoverLive?: (source: string, query?: string) => Promise<unknown>;
    resolveStreamLocal?: (payload: {
      url: string;
      cookie?: string;
    }) => Promise<import('./types').ResolvedStreamResult>;
    openPlatformLogin?: (platform: import('./types').PlatformKey) => Promise<import('./types').PlatformLoginResult>;
    getPlatformLoginStatus?: () => Promise<import('./types').PlatformLoginStatus>;
    savePlatformCookie?: (platform: import('./types').PlatformKey, cookie: import('./types').PlatformCookieInput) => Promise<import('./types').PlatformLoginResult>;
    clearPlatformCookie?: (platform: import('./types').PlatformKey) => Promise<import('./types').PlatformLoginResult>;
    buildTimeshiftUrl?: (url: string, delaySec: number, referer?: string) => string;
    buildHlsDvrUrl?: (url: string, referer?: string) => string;
    getTimeshiftProxyUrl?: (params: { url: string; delaySec: number; referer?: string }) => Promise<string>;
    startLiveDanmaku?: (params: {
      slot: import('./types').StreamSlot;
      platform: import('./types').PlatformKey;
      roomId?: string;
      url?: string;
    }) => Promise<{ ok: boolean; slot: import('./types').StreamSlot; status: 'connecting' | 'unsupported' }>;
    stopLiveDanmaku?: (slot: import('./types').StreamSlot) => Promise<{
      ok: boolean; slot: import('./types').StreamSlot; status: 'stopped';
    }>;
    onLiveDanmaku?: (callback: (event: {
      kind: 'liveDanmaku';
      slot: import('./types').StreamSlot;
      item: import('./types').LiveDanmakuItem;
    }) => void) => () => void;
    onLiveDanmakuStatus?: (callback: (event: import('./types').LiveDanmakuStatusEvent) => void) => () => void;
    roomInvitation?: (action:'enable'|'disable'|'status'|'take'|'clipboard') =>
      Promise<{enabled?:boolean;invite?:string;code?:number}>;
    roomDevice?: (params: {
      origin:string; action:'status'|'create'|'forget'; nickname?:string;
      avatar?: import('./types').FanAvatar; keyCheck?:string; invitation?:string;
    }) => Promise<Partial<import('./types').AuthSessionBundle> & {ready?:boolean; pending?:boolean; error?:string; reason?:string}>;
    getLocalServerStatus?: () => Promise<LocalServerStatus>;
    startLocalServer?: (opts?: {
      port?: number;
      hostPassword?: string;
      moviesDir?: string;
      deployMode?: string;
      publicMode?: boolean;
      customPublicHost?: string;
    }) => Promise<LocalServerStatus>;
    stopLocalServer?: () => Promise<LocalServerStatus>;
    checkForUpdate?: () => Promise<DesktopUpdateCheck>;
    downloadAndInstallUpdate?: () => Promise<{ ok: true }>;
    confirmStartup?: () => Promise<void>;
    prepareUpdate?: (version: string) => Promise<{ ok: true; version: string }>;
    installPreparedUpdate?: (version: string, reopen: boolean) => Promise<{ ok: true }>;
    onUpdateProgress?: (callback: (event: DesktopUpdateProgress) => void) => () => void;
    networkProfile?: () => Promise<{lan:boolean;ipv6Route:boolean;gateway:boolean;publicWan:boolean|null}>;
    detectPublicIp?: () => Promise<{ ip: string }>;
    openFirewallPorts?: () => Promise<{ ok: boolean; error?: string }>;
    pickMoviesFolder?: () => Promise<{
      canceled: boolean;
      moviesDir?: string;
      status: LocalServerStatus;
    }>;
    openExternalUrl?: (url: string) => Promise<void>;
  };
}
