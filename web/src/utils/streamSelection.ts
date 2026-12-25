import type { PlatformKey, ResolvedStreamOption, ResolvedStreamResult, StreamIdentity } from '../types';

export const PLATFORM_LABELS: Record<PlatformKey, string> = {
  bilibili: 'B站', huya: '虎牙', douyu: '斗鱼', douyin: '抖音', youtube: 'YouTube', twitch: 'Twitch',
};

const ROOM_BASE: Record<PlatformKey, string> = {
  bilibili: 'https://live.bilibili.com/',
  huya: 'https://www.huya.com/',
  douyu: 'https://www.douyu.com/',
  douyin: 'https://live.douyin.com/',
  youtube: 'https://www.youtube.com/watch?v=',
  twitch: 'https://www.twitch.tv/',
};

// Native resolvers cannot always be aborted. Only the most recent draft
// for each independent input can commit a result (or an error).
export class SelectionRequests {
  private sequence = {primary: 0, secondary: 0, nas: 0};
  begin(slot: 'primary' | 'secondary' | 'nas') {
    const id = ++this.sequence[slot];
    return () => this.sequence[slot] === id;
  }
  reset() {
    this.sequence.primary++;
    this.sequence.secondary++;
    this.sequence.nas++;
  }
}

export function formatRoomInput(raw: string, platform: PlatformKey | '', desktop: boolean) {
  const input = raw.trim();
  if (!platform || !/^[A-Za-z0-9_-]+$/.test(input)) return input;
  if (!desktop || platform === 'youtube') return ROOM_BASE[platform] + input;
  return (platform === 'bilibili' ? 'bili' : platform) + ':' + input;
}

export function unwrapProxyUrl(raw: string) {
  const url = raw.trim();
  try {
    const parsed = new URL(url, 'http://localhost');
    const source = parsed.searchParams.get('url');
    if (parsed.pathname === '/api/stream/proxy' && source) {
      return { url: source, referer: parsed.searchParams.get('referer') || '', proxied: true };
    }
  } catch {
    // Preserve the original input for the resolver or player to validate.
  }
  return { url, referer: '', proxied: false };
}

export function wrapProxyUrl(raw: string, referer: string, proxied: boolean) {
  const url = raw.trim();
  if (!url || !proxied || unwrapProxyUrl(url).proxied) return url;
  const query = new URLSearchParams({ url });
  if (referer.trim()) query.set('referer', referer.trim());
  return '/api/stream/proxy?' + query.toString();
}

export function currentStreamOption(result: ResolvedStreamResult | null | undefined, url: string, audioUrl?: string) {
  const source = unwrapProxyUrl(url).url;
  const audio = unwrapProxyUrl(audioUrl || '').url;
  return result?.options.find((option) =>
    option.url === source && (audioUrl === undefined || (option.audioUrl || '') === audio));
}

export function streamIdentity(result: ResolvedStreamResult, option: ResolvedStreamOption): StreamIdentity {
  const roomHost = platformFromRoomUrl(result.originalUrl);
  return {
    platformKey: result.platformKey || roomHost,
    roomId: result.roomId,
    originalUrl: result.originalUrl,
    isLive: result.isLive,
    protocol: option.protocol,
  };
}

const PLATFORM_HOSTS: Record<PlatformKey, string[]> = {
  bilibili: ['live.bilibili.com', 'b23.tv'],
  huya: ['www.huya.com', 'huya.com', 'm.huya.com'],
  douyu: ['www.douyu.com', 'douyu.com', 'm.douyu.com'],
  douyin: ['live.douyin.com', 'www.douyin.com', 'douyin.com'],
  youtube: ['www.youtube.com', 'youtube.com', 'm.youtube.com', 'youtu.be'],
  twitch: ['www.twitch.tv', 'twitch.tv', 'm.twitch.tv'],
};

export function platformFromRoomUrl(raw: string): PlatformKey | undefined {
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol)) return undefined;
    const host = url.hostname.toLowerCase();
    if (['www.bilibili.com', 'm.bilibili.com', 'bilibili.com'].includes(host) &&
        /^\/video\/(BV[a-zA-Z0-9]+|av[0-9]+)(?:\/|$)/.test(url.pathname)) return 'bilibili';
    return (Object.keys(PLATFORM_HOSTS) as PlatformKey[]).find((platform) =>
      PLATFORM_HOSTS[platform].includes(host));
  } catch {
    return undefined;
  }
}

export function roomFromUrl(raw: string) {
  const platformKey = platformFromRoomUrl(raw);
  if (!platformKey) return undefined;
  const url = new URL(raw);
  const parts = url.pathname.split('/').filter(Boolean);
  const roomId = platformKey === 'youtube' && url.pathname === '/watch'
    ? url.searchParams.get('v')
    : parts[0] === 'topic' ? (url.searchParams.get('rid')?.trim() || parts.at(-1)) : parts[0];
  if (!roomId || !/^[A-Za-z0-9_-]{1,100}$/.test(roomId)) return undefined;
  if ((platformKey === 'bilibili' || platformKey === 'douyu') && !/^\d+$/.test(roomId)) return undefined;
  return { platformKey, roomId, originalUrl: raw };
}

export function streamTransport(url: string, protocol?: StreamIdentity['protocol']) {
  const source = unwrapProxyUrl(url).url.split(/[?#]/, 1)[0].toLowerCase();
  if (protocol === 'flv' || protocol === 'hls') return protocol;
  if (/(?:\.|%2e)flv$/.test(source)) return 'flv';
  if (/(?:\.|%2e)m3u8$/.test(source)) return 'hls';
  if (/\.ts$/.test(source)) return 'ts';
  return 'native';
}
