/// <reference types="vite/client" />

declare module '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url' {
  const src: string;
  export default src;
}

declare module '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url' {
  const src: string;
  export default src;
}

declare module '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url' {
  const src: string;
  export default src;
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

interface Window {
  syncstageDesktop?: {
    isDesktop?: boolean;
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
      audioMode: 'system' | 'none';
    }) => Promise<{ ok: boolean }>;
    resolveStreamLocal?: (payload: {
      url: string;
      cookie?: string;
    }) => Promise<{
      platform: string;
      title: string;
      author?: string;
      isLive: boolean;
      originalUrl: string;
      referer?: string;
      options: Array<{
        id: string;
        label: string;
        url: string;
        protocol: 'hls' | 'flv' | 'mp4' | 'other';
        width?: number;
        height?: number;
        fps?: number;
        tbrKbps?: number;
        referer?: string;
        userAgent?: string;
        lineName?: string;
      }>;
      warning?: string;
    }>;
    getLocalServerStatus?: () => Promise<LocalServerStatus>;
    startLocalServer?: (opts?: {
      port?: number;
      hostPassword?: string;
      moviesDir?: string;
      deployMode?: string;
    }) => Promise<LocalServerStatus>;
    stopLocalServer?: () => Promise<LocalServerStatus>;
    pickMoviesFolder?: () => Promise<{
      canceled: boolean;
      moviesDir?: string;
      status: LocalServerStatus;
    }>;
    openExternalUrl?: (url: string) => Promise<void>;
  };
}
