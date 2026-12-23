import { lookup as dnsLookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { isIP } from 'node:net';

export type HostLookupFn = (hostname: string) => Promise<LookupAddress[]>;

export function normalizeIpv4Mapped(host: string): string {
  const dotted = /^(?:::|(?:0{1,4}:){5})ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(host);
  if (dotted) return dotted[1];
  const hex = /^(?:::|(?:0{1,4}:){5})ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return host;
}

export function isBlockedProxyHost(hostname: string, port: string, allowPrivate: boolean): boolean {
  const rawHost = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
  if (!rawHost) return true;
  const host = normalizeIpv4Mapped(rawHost);

  const ipVer = isIP(host);
  if (ipVer === 4) {
    const parts = host.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    // Link-local / cloud metadata is always blocked, even for LAN callers.
    if (a === 169 && b === 254) return true;
    const isPrivateV4 =
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168);
    if (isPrivateV4 && port === '7880') return true;
    if (!allowPrivate && isPrivateV4) return true;
    return false;
  }

  if (ipVer === 6) {
    // IPv6 link-local (fe80::/10) is always blocked, even for LAN callers.
    if (/^fe[89ab][0-9a-f]?:/.test(host)) return true;
    const isLoopbackOrPrivateV6 =
      host === '::' ||
      host === '::1' ||
      host === '0:0:0:0:0:0:0:0' ||
      host === '0:0:0:0:0:0:0:1' ||
      /^f[cd][0-9a-f]{0,2}:/.test(host);
    if (isLoopbackOrPrivateV6 && port === '7880') return true;
    if (!allowPrivate && isLoopbackOrPrivateV6) return true;
    return false;
  }

  if (host === 'localhost' || host.endsWith('.localhost')) {
    if (port === '7880') return true;
    if (!allowPrivate) return true;
  }
  return false;
}

const defaultLookup: HostLookupFn = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

export async function validateProxyUrl(
  raw: string,
  allowPrivate: boolean,
  lookup: HostLookupFn = defaultLookup
): Promise<URL> {
  const parsed = new URL(raw);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅允许代理 HTTP(S) 地址');
  }
  if (parsed.username || parsed.password) {
    throw new Error('禁止代理含凭据的 URL');
  }
  if (parsed.pathname.startsWith('/api/stream/proxy')) {
    throw new Error('禁止代理递归地址');
  }
  if (isBlockedProxyHost(parsed.hostname, parsed.port, allowPrivate)) {
    throw new Error('禁止代理内网或元数据地址');
  }
  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
  if (isIP(normalizeIpv4Mapped(cleanHost)) === 0) {
    let entries: LookupAddress[];
    try {
      entries = await Promise.race([
        lookup(cleanHost),
        new Promise<never>((_, reject) => {
          const t = setTimeout(() => reject(new Error('DNS timeout')), 5_000);
          t.unref?.();
        }),
      ]);
    } catch {
      throw new Error('无法解析代理目标域名');
    }
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new Error('无法解析代理目标域名');
    }
    for (const entry of entries) {
      if (isBlockedProxyHost(entry.address, parsed.port, allowPrivate)) {
        throw new Error('禁止代理内网或元数据地址');
      }
    }
  }
  return parsed;
}
