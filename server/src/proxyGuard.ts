import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { request as http, type IncomingMessage } from 'node:http';
import { request as https } from 'node:https';

const blocked = new BlockList();
blocked.addSubnet('0.0.0.0', 8);
blocked.addSubnet('169.254.0.0', 16);
blocked.addSubnet('224.0.0.0', 3);
blocked.addAddress('::', 'ipv6');
blocked.addSubnet('fe80::', 10, 'ipv6');
blocked.addSubnet('ff00::', 8, 'ipv6');
const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8);
loopback.addAddress('::1', 'ipv6');
const internal = new BlockList();
internal.addSubnet('10.0.0.0', 8);
internal.addSubnet('100.64.0.0', 10);
internal.addSubnet('172.16.0.0', 12);
internal.addSubnet('192.168.0.0', 16);
internal.addSubnet('fc00::', 7, 'ipv6');

export type Scope = 'public' | 'lan' | 'local';
export function permits(ip: string, port: string, scope: Scope) {
  if (!isIP(ip)) return false;
  const family = isIP(ip) === 6 ? 'ipv6' : 'ipv4';
  if (blocked.check(ip, family)) return false;
  if (loopback.check(ip, family)) return scope === 'local' && port !== '7880';
  return !internal.check(ip, family) || (scope !== 'public' && port !== '7880');
}

export class TargetDenied extends Error {}
export async function resolveTarget(url: URL, scope: Scope,
  resolve = (host: string) => lookup(host, {all:true, verbatim:true})) {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname.startsWith('/api/stream/proxy')) throw new TargetDenied();
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  const addresses = family ? [{address:host, family}] : await resolve(host);
  if (!addresses.length || !addresses.every(a => permits(a.address, url.port, scope))) throw new TargetDenied();
  return addresses;
}

// Keep the original hostname for HTTP and TLS. Supply only the inspected
// answers to this socket, including after a redirect. Never reuse a socket
// from a different request or network scope.
export async function openUpstream(url: URL, scope: Scope, headers: Record<string,string>, signal: AbortSignal) {
  for (let hop = 0; hop <= 10; hop++) {
    signal.throwIfAborted();
    const addresses = await resolveTarget(url, scope);
    signal.throwIfAborted();
    const request = url.protocol === 'https:' ? https : http;
    const response = await new Promise<IncomingMessage>((resolve,reject) => {
      const req = request(url, {
        headers, signal, agent:false,
        lookup: (_host, options, done) => {
          if (options.all) done(null, addresses);
          else done(null, addresses[0].address, addresses[0].family);
        },
      }, resolve);
      req.on('error', reject);
      req.end();
    });
    const location = response.headers.location;
    if (!location || ![301,302,303,307,308].includes(response.statusCode!)) return {url, response};
    response.destroy();
    url = new URL(location, url);
  }
  throw new Error('Redirect limit');
}

export async function playlistText(stream: IncomingMessage) {
  const limit = 4 * 1024 * 1024;
  if (Number(stream.headers['content-length']) > limit) {
    stream.destroy();
    throw new Error('Playlist too large');
  }
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new Error('Playlist too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
