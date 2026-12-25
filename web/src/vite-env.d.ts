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
  notice?: string;
  ok: true;
  available: boolean;
  currentVersion: string;
  latestVersion: string;
  minSupportedVersion: string;
  forceUpdate: boolean;
  automatic?: boolean;
  packageId?: string;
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
    seatMouse?: (action: 'start' | 'renew' | 'stop', session: string) => Promise<boolean>;
    onSeatMouse?: (callback: (event: {session:string;dx?:number;dy?:number;closed?:boolean}) => void) => () => void;
    configureVoiceKey?: (key: number | null) => Promise<void>;
    shareHotkey?: (enabled:boolean) => Promise<void>;
    onStopShare?: (callback:()=>void) => ()=>void;
    onVoiceKey?: (callback: (key: number, down: boolean) => void) => () => void;
    probeHevcEncoder?: () => Promise<string | null>;
    openDisplaySettings?: () => Promise<void>;
    openVideoExtension?: (codec:'av1'|'h265') => Promise<void>;
    videoExtensions?: () => Promise<Record<'av1'|'h265',boolean|null>>;
    videoIdle?: () => boolean;
    probeHardwareCodecs?: {
      (options:{hdr:true}): Promise<{gpu:string;av1:string|null;h265:string|null;av1Backend?:'NVENC'}>;
      (options?:{verify:true;sourceId:string;width:number;height:number;fps:number}): Promise<import('./utils/smartCodec').EncodeReport>;
    };
    ocrHudImage?: (imageBase64: string) => Promise<{ ok: true; text: string }>;
    getWindowCovered?: () => Promise<boolean>;
    viewerHdr?: (action:import('./utils/hdrManager').HdrAction) => Promise<import('./utils/hdrManager').ViewerHdrInfo>;
    viewerDisplay?: () => Promise<import('./utils/hdrOutput').DisplayInfo|null>;
    viewerGpu?: () => Promise<{load:number|null;nvidia:boolean}|null>;
    videoEngines?: () => Promise<import('./utils/receiverSR').VideoInventory>;
    onRtxInstall?: (cb:(e:{phase:'download'|'verify'|'probe';percent:number})=>void)=>()=>void;
    installRtx?: () => Promise<import('./utils/receiverSR').RtxPack>;
    removeRtx?: () => Promise<import('./utils/receiverSR').RtxPack>;
    decoderStatus?:()=>Promise<{installed:boolean;size:number;version:string}>;
    installDecoder?:NonNullable<Window['syncstageDesktop']>['decoderStatus'];
    openD3dDecoder?: (width:number,height:number,codec:'av1'|'h265',probe?:boolean,texture?:boolean)=>{
      ready:Promise<ArrayBuffer|null>; frame(level:number):Promise<VideoFrame|null>; close():void;
    };
    openHdrDecoder?: (width:number,height:number,codec:'av1'|'h265')=>{
      ready:Promise<ArrayBuffer|null>; frame(level:number):Promise<number>; close():void;
    };
    openRtxVideo?: (size: number[],engine?:'rtx'|'gaming',texture?:boolean) => {
      texture?: boolean;
      exchange?(frame:VideoFrame,level:number):Promise<VideoFrame>;
      ready: Promise<ArrayBuffer|null>;
      frame(level: number): Promise<number>;
      close(): void;
    };
    setVideoStandby?: (source: string | MediaStreamTrack, paused: boolean) => void;
    onWindowClosing?: (callback: () => void) => () => void;
    onWindowMinimized?: (callback: (minimized: boolean) => void) => () => void;
    startEncodedCapture?: (params: {sessionId: string; sourceId: string; codec: 'h265' | 'av1' | 'h264';
      width: number; height: number; fps: number; bitrate: number; lowUplink?:boolean; initialBps?:number; smartSwitch?:boolean; adaptiveVideo?:boolean; preferDetail?:boolean},
      onFrame: (frame: import('./utils/webcodecsScreen').AccessUnit) => void,
      onStats: (stats: import('./utils/nativeScreenShare').NativeStats) => void,
      onEnded: (reason: string) => void) => Promise<void>;
    hdrExperiment?:()=>Promise<boolean>;
    setCaptureHdr?:(sessionId:string,enabled:boolean)=>void;
    switchCaptureCodec?:(sessionId:string,codec:import('./utils/smartCodec').NativeCodec)=>void;
    setCaptureBitrate?: (sessionId: string, bps: number) => void;
    requestKeyframe?: (sessionId: string) => void;
    stopEncodedCapture?: (sessionId: string) => Promise<void>;
    setRefererRule: (payload: { url: string; referer: string }) => void;
    captureCatalog?:()=>Promise<{items:import('./types').CaptureSourceItem[];skipped:Record<string,number>}>;
    capturePreview?:(id:string)=>Promise<{thumbnailDataUrl:string;appIconDataUrl:string}|null>;
    pickCaptureSource?:()=>Promise<import('./types').CaptureSourceItem|null>;
    discardCaptureSource?:(id:string)=>Promise<void>;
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
    getPlatformLoginStatus?: (options?: {force?: boolean}) => Promise<import('./types').PlatformLoginStatus>;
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
    cinemaAccount?: (params:import('./hooks/useCinemaAccount').AccountRequest)=>Promise<import('./hooks/useCinemaAccount').AccountReply>;
    cinemaFriends?: (params:import('./hooks/useCinemaFriends').FriendRequest)=>Promise<import('./hooks/useCinemaFriends').FriendReply>;
    cinemaChat?: (params:import('./hooks/useCinemaChat').ChatRequest)=>Promise<import('./hooks/useCinemaChat').ChatReply>;
    roomDevice?: (params: {
      origin:string; action:'status'|'create'|'createAccountRoom'|'forget'; nickname?:string;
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
    recoveryMode?: boolean;
    profileUpgrade?: (action: 'migration' | 'read', values?: Record<string,string>) =>
      Promise<{values: Record<string,string>; version: string} | null>;
    checkForUpdate?: () => Promise<DesktopUpdateCheck>;
    downloadAndInstallUpdate?: () => Promise<{ ok: true }>;
    confirmStartup?: () => Promise<void | {updated:boolean}>;
    updateChannel?: "stable" | "pilot" | "preview";
    reportUpdate?: (version:string,result:"ok"|"failed")=>Promise<void>;
    prepareUpdate?: (version: string, packageId?: string, background?: boolean, fresh?: boolean) => Promise<{ ok: true; version: string; reused?: boolean; automatic?: boolean }>;
    installPreparedUpdate?: (version: string, reopen: boolean, automatic?: boolean, snapshot?: Record<string,string>) => Promise<{ ok: true }>;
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
