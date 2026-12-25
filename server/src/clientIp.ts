import { isIP, SocketAddress } from 'node:net';

export function canonicalIp(value: string) {
  if (!isIP(value)) return '';
  const ip = new SocketAddress({address:value, family:isIP(value)===6?'ipv6':'ipv4'}).address;
  return ip.replace(/^::ffff:/i,'');
}

// Configure exact last-hop addresses. Never infer proxy trust from LAN membership.
const trusted = new Set((process.env.SYNCSTAGE_TRUSTED_PROXIES || '').split(',')
  .map(address=>canonicalIp(address.trim())).filter(Boolean));
export function trustedProxy(peer: string | undefined) {
  return trusted.has(canonicalIp(peer || ''));
}
export function resolveSocketIp(peer: string | undefined, forwarded: unknown, proxies = trusted) {
  const ip = canonicalIp(peer || '');
  // An unconfigured local reverse proxy must not grant its LAN privileges
  // to remote viewers. Direct connections need no forwarding header.
  if (!proxies.has(ip)) return forwarded === undefined ? ip : '';
  return typeof forwarded==='string' ? canonicalIp(forwarded.split(',').at(-1)!.trim()) : '';
}
