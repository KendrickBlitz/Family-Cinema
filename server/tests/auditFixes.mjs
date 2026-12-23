import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import Fastify from 'fastify';
import { TheaterRoomStore } from '../dist/roomStore.js';
import { NasLibraryManager, resolveSocketIp } from '../dist/nasLibrary.js';
import { resolveStreamUrl } from '../dist/streamResolver.js';
import { SoundboardStore } from '../dist/soundboard.js';
import { createCoordinator } from '../dist/coordinator.js';
import { DeviceAccess } from '../dist/deviceAccess.js';
import { Passkeys } from '../dist/passkeys.js';
import { validateProxyUrl } from '../dist/proxyGuard.js';
import { minimumClient } from '../dist/clientVersion.js';
import { DatabaseSync } from 'node:sqlite';
import { encryptJsonPayload, generateRandomPassphrase } from '../../web/src/utils/e2eeCrypto.ts';
import jwt from 'jsonwebtoken';

// Minimal zero-dependency Socket.IO v4 WebSocket client so server tests do not require web/node_modules.
function createSioClient(baseUrl, auth, ns = '') {
  const wsUrl = baseUrl.replace(/^http/, 'ws') + '/socket.io/?EIO=4&transport=websocket';
  const ws = new WebSocket(wsUrl);
  const listeners = new Map();
  const nsPrefix = ns ? `${ns},` : '';
  const emitLocal = (name, data) => {
    const arr = listeners.get(name);
    if (!arr) return;
    for (const fn of [...arr]) fn(data);
  };
  const sock = {
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
      return sock;
    },
    off(name, fn) {
      const arr = listeners.get(name);
      if (arr) listeners.set(name, arr.filter((f) => f !== fn));
      return sock;
    },
    emit(name, data) {
      if (ws.readyState === WebSocket.OPEN) {
        const body = data === undefined ? JSON.stringify([name]) : JSON.stringify([name, data]);
        ws.send(`42${nsPrefix}${body}`);
      }
    },
    disconnect() {
      try { ws.close(); } catch {}
    },
  };
  ws.addEventListener('message', (ev) => {
    const msg = String(ev.data);
    if (msg === '2') { ws.send('3'); return; }
    if (msg.startsWith('0')) {
      ws.send(`40${nsPrefix}${JSON.stringify(auth)}`);
      return;
    }
    if (msg.startsWith('44')) {
      const rest = ns && msg.startsWith(`44${ns},`) ? msg.slice(2 + ns.length + 1) : msg.slice(2);
      try { emitLocal('connect_error', JSON.parse(rest)); } catch { emitLocal('connect_error', { message: rest }); }
      return;
    }
    if (msg.startsWith('42')) {
      const rest = ns && msg.startsWith(`42${ns},`) ? msg.slice(2 + ns.length + 1) : msg.slice(2);
      try {
        const [name, payload] = JSON.parse(rest);
        emitLocal(name, payload);
      } catch {}
    }
  });
  return sock;
}

const event = (socket, name, timeoutMs = 3000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    socket.off(name, handler);
    reject(new Error(`timeout waiting for ${name}`));
  }, timeoutMs);
  const handler = (val) => {
    clearTimeout(timer);
    socket.off(name, handler);
    resolve(val);
  };
  socket.on(name, handler);
});
const randHex = () => randomBytes(32).toString('hex');

test('PR#1: roomStore publicMode and nas_movie restoration on setMemberScreenSharePerm', () => {
  const store = new TheaterRoomStore({ deployMode: 'home_hybrid', publicMode: true });
  assert.equal(store.getSnapshot().publicMode, true);

  const viewer = store.createApprovedSession({
    nickname: 'Guest',
    role: 'viewer',
    canScreenShare: true,
    isLan: true,
  });
  store.bindSocket(viewer.sessionId, 'sock1', true);
  store.setNasMovie({
    ticket: 'nas_abc',
    filename: 'movie.mp4',
    durationSec: 120,
    wanProfile: 'original',
    needsRemux: false,
    hasSubtitle: false,
    audioTrackIndex: 0,
  });
  store.setScreenShareState({ active: true, sharerIdentity: viewer.userId, sharerName: 'Guest' });
  assert.equal(store.getSnapshot().sourceMode, 'webrtc_screenshare');

  store.setMemberScreenSharePerm(viewer.userId, false);
  assert.equal(store.getSnapshot().sourceMode, 'nas_movie');
  assert.equal(store.getSnapshot().screenSharerIdentity, null);
});

test('PR#1: resolveSocketIp only trusts X-Forwarded-For from LAN peers and valid IPs', () => {
  assert.equal(resolveSocketIp('203.0.113.5', '127.0.0.1'), '203.0.113.5');
  assert.equal(resolveSocketIp('127.0.0.1', '198.51.100.7, 10.0.0.1'), '198.51.100.7');
  assert.equal(resolveSocketIp('::ffff:127.0.0.1', '2001:db8::1'), '2001:db8::1');
  assert.equal(resolveSocketIp('127.0.0.1', 'not-an-ip'), '127.0.0.1');
  assert.equal(resolveSocketIp('10.0.0.2', undefined), '10.0.0.2');
});

test('PR#1: nasLibrary direct Range handles suffix, invalid, out-of-bounds, and 0-byte files', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nas-range-'));
  const app = Fastify();
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  writeFileSync(join(dir, 'sample.mp4'), '0123456789');
  writeFileSync(join(dir, 'empty.mp4'), '');
  const mgr = new NasLibraryManager(dir, 'test-secret');
  const sampleTicket = mgr.issueActiveMovieTicket({
    relPath: 'sample.mp4',
    filename: 'sample.mp4',
    sizeBytes: 10,
    durationSec: 10,
    videoCodec: 'h264',
    audioTracks: [{ index: 0, codec: 'aac' }],
    embeddedSubCount: 0,
    externalSubRelPath: null,
    needsAudioRemux: false,
  }, 0);

  app.get('/stream/:ticket', async (req, reply) => {
    return mgr.streamMovie({
      req,
      reply,
      ticket: req.params.ticket,
      wanProfile: 'original',
      startSec: 0,
      isLanClient: true,
    });
  });

  const rSuffix = await app.inject({ url: `/stream/${sampleTicket}`, headers: { range: 'bytes=-4' } });
  assert.equal(rSuffix.statusCode, 206);
  assert.equal(rSuffix.headers['content-range'], 'bytes 6-9/10');
  assert.equal(rSuffix.body, '6789');

  for (const bad of ['bytes=-', 'bytes=abc', 'bytes=0-abc', 'bytes=-0', 'bytes=10-12', 'bytes=5-2']) {
    const res = await app.inject({ url: `/stream/${sampleTicket}`, headers: { range: bad } });
    assert.equal(res.statusCode, 416, `expected 416 for ${bad}`);
    assert.equal(res.headers['content-range'], 'bytes */10');
  }

  const emptyTicket = mgr.issueActiveMovieTicket({
    relPath: 'empty.mp4',
    filename: 'empty.mp4',
    sizeBytes: 0,
    durationSec: 0,
    videoCodec: 'h264',
    audioTracks: [],
    embeddedSubCount: 0,
    externalSubRelPath: null,
    needsAudioRemux: false,
  }, 0);

  const rEmptyNoRange = await app.inject({ url: `/stream/${emptyTicket}` });
  assert.equal(rEmptyNoRange.statusCode, 200);
  assert.equal(rEmptyNoRange.headers['content-length'], '0');

  const rEmptyRange = await app.inject({ url: `/stream/${emptyTicket}`, headers: { range: 'bytes=0-0' } });
  assert.equal(rEmptyRange.statusCode, 416);
  assert.equal(rEmptyRange.headers['content-range'], 'bytes */0');
});

test('PR#1: streamResolver detects protocol by pathname suffix and sets metadata', async () => {
  const direct = await resolveStreamUrl('https://cdn.example.com/live/stream.m3u8?foo=bar');
  assert.equal(direct.platformKey, 'direct');
  assert.equal(direct.roomId, null);
  assert.equal(direct.options[0].protocol, 'hls');
  assert.equal(direct.options[0].qualityLabel, 'Source');

  // Query containing ".m3u8" must not misclassify a .mp4 path as HLS.
  const queryTrick = await resolveStreamUrl('https://cdn.example.com/video.mp4?next=foo.m3u8');
  assert.equal(queryTrick.options[0].protocol, 'mp4');
});

test('S-2: Limits LRU evicts old keys instead of throwing global 429 at 4096 entries', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'limits-lru-'));
  const dbPath = join(dir, 'grants.sqlite');
  const grants = new DeviceAccess(dbPath);
  const app = await createCoordinator({
    deviceDb: dbPath,
    access: randHex(),
    accountMode: 'closed',
    accountProxy: true,
  });
  t.after(async () => {
    await app.close();
    grants.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Send 4100 unique IPs to /api/account policy — none should trigger global 429.
  for (let i = 0; i < 4100; i++) {
    const ip = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
    const res = await app.inject({
      method: 'POST',
      url: '/api/account',
      headers: {
        'content-type': 'application/json',
        'x-syncstage-version': minimumClient,
        'x-syncstage-client': ip,
      },
      payload: { action: 'policy' },
    });
    assert.equal(res.statusCode, 200, `unexpected ${res.statusCode} at ip ${ip}`);
  }
});

test('S-3: Passkeys separates keyLogin pool from authenticated pool and caps per-IP', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'passkeys-pool-'));
  const dbPath = join(dir, 'grants.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE accounts(id TEXT PRIMARY KEY, handle TEXT, email TEXT, recovery TEXT) STRICT;
    CREATE TABLE account_sessions(owner TEXT) STRICT`);
  const userId = randHex();
  const handle = 'tester';
  db.prepare('INSERT INTO accounts VALUES(?,?,?,NULL)').run(userId, handle, 'a@example.com');
  const pk = new Passkeys(db, dbPath, 'http://localhost:3407');
  t.after(() => {
    pk.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Per-IP cap: 8 allowed, 9th rejected with 429.
  for (let i = 0; i < 8; i++) {
    await pk.begin({ purpose: 'keyLogin' }, undefined, '198.51.100.1');
  }
  await assert.rejects(
    () => pk.begin({ purpose: 'keyLogin' }, undefined, '198.51.100.1'),
    (err) => err.status === 429
  );

  // Fill remaining login pool (total 128) across distinct IPs.
  for (let i = 8; i < 128; i++) {
    await pk.begin({ purpose: 'keyLogin' }, undefined, `203.0.113.${i}`);
  }
  // 129th login flow rejected with 429.
  await assert.rejects(
    () => pk.begin({ purpose: 'keyLogin' }, undefined, '192.0.2.1'),
    (err) => err.status === 429
  );

  // Authenticated user flow still succeeds because pools are separated.
  const authFlow = await pk.begin(
    { purpose: 'keyAdd' },
    { id: userId, handle, sid: 's1', email: 'a@example.com' }
  );
  assert.ok(authFlow.id && authFlow.verifier);
});

test('S-4: coordinator enforces per-IP /lobby limit without blocking room sockets', async (t) => {
  const app = await createCoordinator();
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const sockets = [];
  t.after(async () => {
    for (const s of sockets) s.disconnect();
    await app.close();
  });

  const secret = generateRandomPassphrase();
  const created = await (await fetch(url + '/api/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-syncstage-version': minimumClient },
    body: JSON.stringify({ nickname: 'Host', keyCheck: await encryptJsonPayload(secret, { ok: 1 }) }),
  })).json();

  const dial = (auth, ns = '') => {
    const s = createSioClient(url, { clientVersion: minimumClient, ...auth }, ns);
    sockets.push(s);
    return s;
  };

  for (let i = 0; i < 8; i++) {
    const s = dial({ roomCode: created.roomCode }, '/lobby');
    await event(s, 'lobby:status');
  }
  // 9th lobby socket from same IP is rejected.
  const extra = dial({ roomCode: created.roomCode }, '/lobby');
  const err = await event(extra, 'connect_error');
  assert.match(err.message, /大厅/);

  // Host room socket still connects cleanly even when lobby per-IP cap is saturated.
  const host = dial({ roomCode: created.roomCode, token: created.token });
  const st = await event(host, 'room:state');
  assert.equal(st.members[0].nickname, 'Host');
});

test('S-6: SoundboardStore serializes concurrent mutations atomically', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sound-race-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new SoundboardStore(dir);
  await store.init();

  const uploads = Array.from({ length: 12 }, (_, i) => {
    const tmp = join(dir, `in_${i}.enc`);
    writeFileSync(tmp, `data-${i}`);
    return store.addUploadedAudio({
      tempFilePath: tmp,
      name: `s${i}`,
      category: 'custom',
      emoji: '🔊',
      uploadedBy: 'tester',
      encrypted: true,
    });
  });

  const added = await Promise.all(uploads);
  const removed = added.slice(0, 4);
  await Promise.all(removed.map((item) => store.remove(item.id)));

  const list = await store.list();
  const customIds = new Set(list.filter((s) => !s.builtin).map((s) => s.id));
  assert.equal(customIds.size, 8);
  for (const item of added.slice(4)) assert.ok(customIds.has(item.id));
  for (const item of removed) assert.ok(!customIds.has(item.id));
  assert.equal(readdirSync(dir).some((f) => f.endsWith('.tmp')), false);
});

test('S-7: labSounds allows host upload while a viewer holds an in-flight upload slot', async (t) => {
  const secret = generateRandomPassphrase();
  const app = await createCoordinator({
    media: {
      url: 'ws://127.0.0.1:7880',
      token: async () => 'tok',
      claims: async () => undefined,
      update: async () => {},
      remove: async () => {},
      close: async () => {},
    },
  });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const sockets = [];
  t.after(async () => {
    for (const s of sockets) s.disconnect();
    await app.close();
  });

  const dial = (auth, ns = '') => {
    const s = createSioClient(url, { clientVersion: minimumClient, ...auth }, ns);
    sockets.push(s);
    return s;
  };

  const created = await (await fetch(url + '/api/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-syncstage-version': minimumClient },
    body: JSON.stringify({ nickname: 'Host', keyCheck: await encryptJsonPayload(secret, { ok: 1 }) }),
  })).json();
  const host = dial({ roomCode: created.roomCode, token: created.token });
  await event(host, 'room:state');

  const lobby = dial({ roomCode: created.roomCode }, '/lobby');
  await event(lobby, 'lobby:status');
  const knockP = event(host, 'host:knock_list');
  lobby.emit('lobby:knock', { nickname: 'Viewer' });
  const { knocks } = await knockP;
  const approvedP = event(lobby, 'lobby:approved');
  host.emit('host:decide_knock', { knockId: knocks[0].knockId, approved: true, canScreenShare: true });
  const vTicket = await approvedP;
  const viewer = dial({ roomCode: created.roomCode, token: vTicket.token });
  await event(viewer, 'room:state');

  const meta = await encryptJsonPayload(secret, { name: 'clip' });
  const payload = Buffer.concat([Buffer.from('SS3DE2E1'), Buffer.alloc(64, 1)]);

  // Start a stalled viewer upload using raw http.request so we hold the body open.
  const http = await import('node:http');
  const port = Number(new URL(url).port);
  const viewerReq = http.request({
    host: '127.0.0.1',
    port,
    method: 'POST',
    path: '/api/sounds?category=custom',
    headers: {
      authorization: `Bearer ${vTicket.token}`,
      'content-type': 'application/octet-stream',
      'content-length': payload.length,
      'x-sound-meta': meta,
    },
  });
  viewerReq.on('error', () => {});
  viewerReq.write(payload.subarray(0, 8));
  await wait(80);

  // Same viewer cannot start a second concurrent upload.
  const vDup = await fetch(url + '/api/sounds?category=custom', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${vTicket.token}`,
      'content-type': 'application/octet-stream',
      'x-sound-meta': meta,
    },
    body: payload,
  });
  assert.equal(vDup.status, 429);

  // Host in the same room can still upload immediately.
  const hostRes = await fetch(url + '/api/sounds?category=custom', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${created.token}`,
      'content-type': 'application/octet-stream',
      'x-sound-meta': meta,
    },
    body: payload,
  });
  assert.equal(hostRes.status, 200);
  viewerReq.destroy();
});

test('S-8: coordinator blocks screenshare hijack and non-sharer screen transform edits', async (t) => {
  const secret = generateRandomPassphrase();
  const app = await createCoordinator({
    media: {
      url: 'ws://127.0.0.1:7880',
      token: async () => 'tok',
      claims: async () => undefined,
      update: async () => {},
      remove: async () => {},
      close: async () => {},
    },
  });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const sockets = [];
  t.after(async () => {
    for (const s of sockets) s.disconnect();
    await app.close();
  });

  const dial = (auth, ns = '') => {
    const s = createSioClient(url, { clientVersion: minimumClient, ...auth }, ns);
    sockets.push(s);
    return s;
  };

  const created = await (await fetch(url + '/api/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-syncstage-version': minimumClient },
    body: JSON.stringify({ nickname: 'Host', keyCheck: await encryptJsonPayload(secret, { ok: 1 }) }),
  })).json();
  const host = dial({ roomCode: created.roomCode, token: created.token });
  await event(host, 'room:state');

  const joinViewer = async (nickname) => {
    const l = dial({ roomCode: created.roomCode }, '/lobby');
    await event(l, 'lobby:status');
    const kp = event(host, 'host:knock_list');
    l.emit('lobby:knock', { nickname });
    const { knocks } = await kp;
    const ap = event(l, 'lobby:approved');
    host.emit('host:decide_knock', { knockId: knocks[0].knockId, approved: true, canScreenShare: true });
    const ticket = await ap;
    const s = dial({ roomCode: created.roomCode, token: ticket.token });
    await event(s, 'room:state');
    return { socket: s, user: ticket.user };
  };

  const vA = await joinViewer('Alice');
  const vB = await joinViewer('Bob');

  const shared = event(host, 'room:state');
  vA.socket.emit('screenshare:announce', { active: true });
  assert.equal((await shared).screenSharerIdentity, vA.user.userId);

  // Bob attempts to hijack screenshare and overwrite transform — both ignored.
  vB.socket.emit('screenshare:announce', { active: true });
  vB.socket.emit('room:set_screen_transform', { aspectMode: '21:9', cropTop: 0.2 });
  await wait(80);

  // Host changes transform and confirms Alice is still sharer and Bob's transform was ignored.
  const hostEdit = event(host, 'room:state');
  host.emit('room:set_screen_transform', { aspectMode: '16:9' });
  const snap = await hostEdit;
  assert.equal(snap.screenSharerIdentity, vA.user.userId);
  assert.equal(snap.screenTransform.aspectMode, '16:9');
  assert.equal(snap.screenTransform.cropTop, 0);
});

test('S-9, proxy SSRF & S-10: classic server health, SSRF blocks, and upload category validation', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'classic-srv-'));
  const port = 31000 + Math.floor(Math.random() * 5000);
  const jwtSecret = 'test_jwt_secret_123';
  const hostPwd = 'test_host_pwd_123';
  const serverDist = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  const serverDir = fileURLToPath(new URL('..', import.meta.url));
  const child = spawn(process.execPath, [serverDist], {
    cwd: serverDir,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dir,
      JWT_SECRET: jwtSecret,
      HOST_PASSWORD: hostPwd,
      DEPLOY_MODE: 'cloud',
      CLOUD_FORCE_E2EE: 'false',
      PUBLIC_MODE: 'true',
      LIVEKIT_API_KEY: 'devkey',
      LIVEKIT_API_SECRET: 'devsecret_123456789012345678901234',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = once(child, 'exit').catch(() => {});
      child.kill('SIGTERM');
      await exited;
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const base = `http://127.0.0.1:${port}`;
  let health = null;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) {
        health = await r.json();
        break;
      }
    } catch {}
    await wait(100);
  }
  assert.ok(health, 'classic server failed to start');
  assert.equal(health.version, minimumClient);
  assert.equal(health.minSupportedVersion, minimumClient);

  const authRes = await fetch(`${base}/api/auth/host`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-syncstage-version': minimumClient,
    },
    body: JSON.stringify({ nickname: 'Host', hostPassword: hostPwd }),
  });
  assert.equal(authRes.status, 200);
  const { token } = await authRes.json();

  // Invalid metadata / link-local / creds / port 7880 blocked even for LAN caller.
  for (const target of [
    'http://169.254.169.254/latest/meta-data',
    'http://[::ffff:169.254.169.254]/latest/meta-data',
    'http://[fe80::1]/secret',
    'http://127.0.0.1:7880/',
    'http://user:pass@example.com/a.m3u8',
    'http://example.com/api/stream/proxy?url=http://example.com',
  ]) {
    const r = await fetch(`${base}/api/stream/proxy?url=${encodeURIComponent(target)}&token=${encodeURIComponent(token)}`);
    assert.equal(r.status, 400, `expected 400 for ${target}, got ${r.status}`);
  }

  // WAN caller (via X-Forwarded-For trusted from 127.0.0.1) is also blocked from loopback/private/CGNAT/ULA.
  for (const target of [
    'http://127.0.0.1:8080/a.m3u8',
    'http://[::ffff:127.0.0.1]:8080/a.m3u8',
    'http://100.64.0.1/a.m3u8',
    'http://[fd00::1]/a.m3u8',
    'http://localhost/a.m3u8',
    'http://0.0.0.0/a.m3u8',
  ]) {
    const r = await fetch(`${base}/api/stream/proxy?url=${encodeURIComponent(target)}&token=${encodeURIComponent(token)}`, {
      headers: { 'x-forwarded-for': '203.0.113.42' },
    });
    assert.equal(r.status, 400, `expected WAN 400 for ${target}, got ${r.status}`);
  }

  // Invalid category rejected on POST /api/sounds/upload.
  const form = new FormData();
  form.append('category', 'not_allowed');
  form.append('file', new Blob([Buffer.from('abc')], { type: 'application/octet-stream' }), 'a.bin');
  const upRes = await fetch(`${base}/api/sounds/upload`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  assert.equal(upRes.status, 400);

  // Verify token is signed with expected secret.
  assert.equal(jwt.verify(token, jwtSecret).role, 'host');

  // Verify proxy manual redirect validation blocks redirect to metadata & preserves LAN test access.
  const redirSrv = createServer((req, res) => {
    if (req.url === '/to-meta') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data' });
      res.end();
      return;
    }
    if (req.url === '/loop') {
      res.writeHead(302, { Location: '/loop' });
      res.end();
      return;
    }
    if (req.url === '/big.m3u8') {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n' + 'A'.repeat(4 * 1024 * 1024 + 64));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  await new Promise((r) => redirSrv.listen(0, '127.0.0.1', r));
  t.after(() => redirSrv.close());
  const redirPort = redirSrv.address().port;

  const rOk = await fetch(`${base}/api/stream/proxy?url=${encodeURIComponent(`http://127.0.0.1:${redirPort}/ok`)}&token=${encodeURIComponent(token)}`);
  assert.equal(rOk.status, 200);
  assert.equal(await rOk.text(), 'ok');

  const rMetaHop = await fetch(`${base}/api/stream/proxy?url=${encodeURIComponent(`http://127.0.0.1:${redirPort}/to-meta`)}&token=${encodeURIComponent(token)}`);
  assert.equal(rMetaHop.status, 400);

  const rLoop = await fetch(`${base}/api/stream/proxy?url=${encodeURIComponent(`http://127.0.0.1:${redirPort}/loop`)}&token=${encodeURIComponent(token)}`);
  assert.equal(rLoop.status, 502);

  const rBig = await fetch(`${base}/api/stream/proxy?url=${encodeURIComponent(`http://127.0.0.1:${redirPort}/big.m3u8`)}&token=${encodeURIComponent(token)}`);
  assert.equal(rBig.status, 502);

  // Verify classic server E2EE sync_all_live and independent voice_clip_relay cap.
  const hostSock = createSioClient(base, { clientVersion: minimumClient, token });
  t.after(() => hostSock.disconnect());
  const initState = await event(hostSock, 'room:state');
  assert.equal(initState.publicMode, true);

  hostSock.emit('room:set_stream', {
    mode: 'live',
    encryptedMediaEnvelope: 'e2ee:v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB==',
  });
  await event(hostSock, 'room:state');

  const liveEdgeP = event(hostSock, 'player:force_live_edge');
  hostSock.emit('player:sync_all_live');
  assert.equal((await liveEdgeP).triggeredBy, 'Host');

  // Sending short encryptedAudioB64 must NOT bypass the 380k cap on plainAudioB64.
  let gotOversizedClip = false;
  hostSock.on('theater:voice_clip', () => { gotOversizedClip = true; });
  hostSock.emit('theater:voice_clip_relay', {
    encryptedAudioB64: 'AAAA',
    plainAudioB64: 'B'.repeat(380_001),
  });
  await wait(80);
  assert.equal(gotOversizedClip, false);

  const clipP = event(hostSock, 'theater:voice_clip');
  hostSock.emit('theater:voice_clip_relay', { encryptedAudioB64: 'AAAA' });
  assert.equal((await clipP).encryptedAudioB64, 'AAAA');
});

test('PR#1: validateProxyUrl resolves DNS and blocks private/metadata/7880 targets', async () => {
  const mkLookup = (addrs) => async () => addrs.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));

  // WAN callers blocked when hostname resolves to loopback, private, CGNAT, ULA, metadata, or link-local.
  for (const addr of ['127.0.0.1', '10.0.0.5', '192.168.1.1', '100.64.0.1', 'fd00::1', '169.254.169.254', 'fe80::1', '::ffff:a9fe:a9fe']) {
    await assert.rejects(() => validateProxyUrl('http://evil.example/live.m3u8', false, mkLookup([addr])));
  }
  // Mixed multi-record answer containing a blocked address must be rejected.
  await assert.rejects(() => validateProxyUrl('http://dual.example/live.m3u8', false, mkLookup(['93.184.216.34', '169.254.169.254'])));
  // LAN callers still blocked from metadata, link-local, and :7880 on resolved private/loopback IPs.
  await assert.rejects(() => validateProxyUrl('http://meta.example/', true, mkLookup(['169.254.169.254'])));
  await assert.rejects(() => validateProxyUrl('http://ll.example/', true, mkLookup(['fe80::1'])));
  await assert.rejects(() => validateProxyUrl('http://lk.example:7880/', true, mkLookup(['127.0.0.1'])));
  // LAN callers allowed for non-metadata non-7880 private/loopback resolution.
  const lanOk = await validateProxyUrl('http://nas.internal:8096/v.mp4', true, mkLookup(['192.168.1.10']));
  assert.equal(lanOk.hostname, 'nas.internal');
  // WAN callers allowed for public IP resolution.
  const wanOk = await validateProxyUrl('https://cdn.example/live.m3u8', false, mkLookup(['93.184.216.34']));
  assert.equal(wanOk.hostname, 'cdn.example');
  // Empty / failing DNS lookup rejected.
  await assert.rejects(() => validateProxyUrl('http://missing.example/', false, mkLookup([])));
  await assert.rejects(() => validateProxyUrl('http://err.example/', false, async () => { throw new Error('ENOTFOUND'); }));
});

test('S-11: media-watch.py atomic() uses unique temp files and ignores stale .new/.tmp files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'media-watch-'));
  try {
    writeFileSync(join(dir, '.media-watch.new'), 'stale');
    writeFileSync(join(dir, 'media.env.tmp'), 'stale');
    const script = [
      'import importlib.util, pathlib, sys',
      'sys.path.insert(0, str(pathlib.Path(sys.argv[1]).parent))',
      'spec = importlib.util.spec_from_file_location("mw", sys.argv[1])',
      'mw = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(mw)',
      'target = pathlib.Path(sys.argv[2]) / ".media-watch.json"',
      'mw.atomic(target, "{\\"ok\\":true}")',
      'print(target.read_text())',
    ].join('; ');
    const mediaWatchPath = fileURLToPath(new URL('../../deploy/room-lab/media-watch.py', import.meta.url));
    const out = execFileSync(
      'python',
      ['-c', script, mediaWatchPath, dir],
      { encoding: 'utf8' }
    ).trim();
    assert.equal(out, '{"ok":true}');
    assert.equal(readFileSync(join(dir, '.media-watch.json'), 'utf8'), '{"ok":true}');
    assert.equal(existsSync(join(dir, '.media-watch.new')), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
