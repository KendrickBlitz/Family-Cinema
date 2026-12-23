
// Run cargo build --release --locked in desktop/ first.
// npm.cmd install --prefix desktop/target/phase3-deps --no-package-lock --no-save socket.io-client@4.8.1
// node desktop/tests/phase3-server.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFileSync, spawn } = require('node:child_process');
const { createCipheriv, randomBytes } = require('node:crypto');
const { once } = require('node:events');

const desktop = path.resolve(__dirname, '..');
const root = path.dirname(desktop);
const dependencies = path.join(desktop, 'target/phase3-deps/node_modules');
const socketPackage = path.join(dependencies, 'socket.io-client');
assert.equal(require(path.join(socketPackage, 'package.json')).version, '4.8.1');
const { io } = require(socketPackage);
const { RoomServiceClient } = require('../../server/node_modules/livekit-server-sdk');

const work = fs.mkdtempSync(path.join(desktop, 'target/syncstage-phase3-'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const capability = randomBytes(16).toString('hex');
const secret = randomBytes(32).toString('hex');
const hostPassword = randomBytes(16).toString('hex');
const ytDlp = process.env.YTDLP_PATH || path.join(root, 'data/desktop-release/bin/yt-dlp.exe');
const key = 'APIphase3';
const roomName = 'syncstage-theater-main';
const referer = 'https://media.example.test/show';
const sockets = new Set();
const children = new Set();
let fixture;
let command;

async function until(label, fn, timeout = 12000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await fn().catch(() => undefined);
    if (value) return value;
    await delay(125);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + label);
}

function listen(server) {
  server.listen(0, '127.0.0.1');
  return once(server, 'listening').then(() => server.address().port);
}

async function freePort() {
  const server = http.createServer();
  const port = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}

function launch(exe, args, options = {}) {
  const child = spawn(exe, args, { windowsHide: true, stdio: 'ignore', cwd: work, ...options });
  children.add(child);
  child.on('error', err => console.error(err.message));
  return child;
}

function ps(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true,
  }).trim();
}

function livekitPids() {
  return ps('Get-Process | Where-Object ProcessName -eq "livekit-server" | Select-Object -ExpandProperty Id')
    .split(/\s+/).filter(Boolean).map(Number);
}

function runFfmpeg(args) {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { windowsHide: true });
}

function stageDesktop() {
  const resources = path.join(work, 'resources');
  const assets = path.join(resources, 'assets/builtin-sounds');
  const web = path.join(resources, 'web-dist');
  const bin = path.join(resources, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(web, { recursive: true });
  fs.cpSync(path.join(root, 'electron/assets/builtin-sounds'), assets, { recursive: true });
  fs.linkSync(path.join(root, 'bin/livekit-server.exe'), path.join(bin, 'livekit-server.exe'));
  fs.copyFileSync(ytDlp, path.join(bin, 'yt-dlp.exe'));
  fs.copyFileSync(path.join(desktop, 'target/release/SyncStage3D.exe'), path.join(work, 'SyncStage3D.exe'));
  fs.copyFileSync(path.join(root, 'web/node_modules/livekit-client/dist/livekit-client.umd.js'), path.join(web, 'livekit.js'));
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><title>Phase 3</title><script src="/livekit.js" defer></script><script src="/rpc.js" defer></script>');
  return web;
}

function serveFixture(req, res) {
  const url = new URL(req.url, fixture);
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (url.pathname === '/' + capability) {
    if (req.method === 'POST') {
      let data = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { data += chunk; });
      req.on('end', () => {
        const { id, value, error } = JSON.parse(data);
        if (command?.id === id) {
          const pending = command;
          command = undefined;
          if (error) pending.reject(new Error(error));
          else pending.resolve(value);
        }
        res.end();
      });
    } else {
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(command && !command.sent
        ? (command.sent = true, { id: command.id, method: command.method, args: command.args })
        : null));
    }
  } else if (url.pathname === '/reject-redirect') {
    // Redirect to a route blocked by the recursion guard. It must never be fetched.
    res.writeHead(302, { Location: fixture + '/api/stream/proxy' }).end();
  } else if (url.pathname === '/api/stream/proxy') {
    res.writeHead(500).end('recursive target was fetched');
  } else if (url.pathname === '/watch') {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>Resolver fixture</title><video src="/clip.mp4"></video>');
  } else if (url.pathname === '/clip.mp4') {
    const clip = path.join(work, '影片/clip.mp4');
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': fs.statSync(clip).size });
    fs.createReadStream(clip).pipe(res);
  } else {
    assert.equal(req.headers.referer, referer);
    assert.equal(req.headers.origin, 'https://media.example.test');
    if (url.pathname === '/media/master.m3u8') {
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.end('#EXTM3U\r\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\r\n../part.ts\r\n');
    } else if (url.pathname === '/part.ts' && req.headers.range === 'bytes=0-3') {
      res.writeHead(206, { 'Content-Range': 'bytes 0-3/12', 'Content-Length': 4 });
      res.end('test');
    } else {
      res.writeHead(404).end();
    }
  }
}

function rpc(method, ...args) {
  assert.equal(command, undefined, 'RPC fixture accepts one call at a time');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      command = undefined;
      reject(new Error('WebView2 RPC timed out: ' + method));
    }, 25000);
    command = {
      id: randomBytes(12).toString('hex'), method, args, sent: false,
      resolve(value) { clearTimeout(timer); resolve(value); },
      reject(err) { clearTimeout(timer); reject(err); },
    };
  });
}

function installRpc(web) {
  fs.writeFileSync(path.join(web, 'rpc.js'), '(' + (async function (url) {
    if (!window.syncstageDesktop?.isDesktop) return;
    let livekit;
    while (true) {
      try {
        const call = await fetch(url, { cache: 'no-store' }).then(r => r.json());
        if (call) {
          let value, error;
          try {
            if (call.method === 'joinLiveKit') {
              livekit = new window.LivekitClient.Room();
              await livekit.connect(...call.args, { autoSubscribe: false });
              value = livekit.localParticipant.identity;
            } else if (call.method === 'disconnectLiveKit') {
              await livekit?.disconnect();
            } else {
              value = await window.syncstageDesktop[call.method](...call.args);
            }
          } catch (err) { error = String(err); }
          await fetch(url, { method: 'POST', body: JSON.stringify({ id: call.id, value, error }) });
        }
      } catch (err) { console.error(err); }
      await new Promise(resolve => setTimeout(resolve, 70));
    }
  }).toString() + ')(' + JSON.stringify(fixture + '/' + capability) + ');');
}

function openDesktop(suffix) {
  const profile = path.join(work, 'profile-' + suffix);
  return launch(path.join(work, 'SyncStage3D.exe'), [], { env: {
    ...process.env, APPDATA: work, LOCALAPPDATA: work, TEMP: work, TMP: work,
    CLOUD_FORCE_E2EE: '', BUILTIN_SOUNDS_DIR: '',
    WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--mute-audio',
  } });
}

async function closeDesktop(child, force = false) {
  const exit = once(child, 'exit');
  if (force) child.kill();
  else {
    await until('desktop window to accept WM_CLOSE', async () =>
      ps(`Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PhaseThreeWindow {
  [DllImport("user32", CharSet=CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string caption);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32")] static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wparam, IntPtr lparam);
  public static bool Close(uint expected) {
    IntPtr hwnd = FindWindow("SyncStage3D.WebView2", null);
    uint pid;
    return hwnd != IntPtr.Zero && GetWindowThreadProcessId(hwnd, out pid) != 0 && pid == expected
      && PostMessage(hwnd, 0x0010, IntPtr.Zero, IntPtr.Zero);
  }
}
'@
[PhaseThreeWindow]::Close(${child.pid})`) === 'True');
  }
  const timer = AbortSignal.timeout(15000);
  const [code] = await Promise.race([exit, once(timer, 'abort').then(() => { throw Error('Desktop did not exit'); })]);
  if (!force) assert.equal(code, 0);
  await until('zero LiveKit processes', async () => livekitPids().length === 0);
}

const json = value => ({ headers: { 'Content-Type': 'application/json', 'X-SyncStage-Version': '5.3.0' }, body: JSON.stringify(value) });
function api(origin, token) {
  return async (route, { method = 'GET', status = 200, headers, body } = {}) => {
    const response = await fetch(origin + route, { method, body, headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers,
    }, signal: AbortSignal.timeout(12000) });
    assert.equal(response.status, status, method + ' ' + route + ': ' + (response.status === status ? '' : await response.text()));
    return response;
  };
}

function event(socket, name, fn = () => true, ms = 7000) {
  let listener;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(name, listener);
      reject(Error('Socket event timed out: ' + name));
    }, ms);
    listener = data => {
      if (!fn(data)) return;
      clearTimeout(timer);
      socket.off(name, listener);
      resolve(data);
    };
    socket.on(name, listener);
  });
}

function send(from, inbound, payload, to, outbound, check) {
  const received = event(to, outbound, check);
  if (payload === undefined) from.emit(inbound);
  else from.emit(inbound, payload);
  return received;
}

function socket(origin, namespace, token, options = {}) {
  const s = io(origin + namespace, {
    autoConnect: false, reconnection: false, forceNew: true,
    auth: { clientVersion: '5.3.0', token: token || undefined }, ...options,
  });
  sockets.add(s);
  return s;
}

async function connectRoom(origin, token, opts) {
  const s = socket(origin, '/', token, opts);
  const connection = event(s, 'connect');
  const state = event(s, 'room:state');
  s.connect();
  return { socket: s, state: await state, connected: await connection };
}

function claims(jwt) {
  return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url'));
}

function seal(bytes) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), iv);
  const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([iv, encrypted, cipher.getAuthTag()]).toString('base64');
}

async function approve(origin, host, name, accepted, avatar = { accessory: 'cap' }) {
  const lobby = socket(origin, '/lobby', null, { transports: ['polling'] });
  const status = event(lobby, 'lobby:status');
  lobby.connect();
  assert.deepEqual(await status, { hostOnline: true });
  const err = await send(lobby, 'lobby:knock', { nickname: ' ' }, lobby, 'lobby:error');
  assert.deepEqual(err, { message: '请输入昵称后再敲门' });
  const knock = event(host, 'host:knock_list', p => p.knocks.some(k => k.nickname === name));
  const waiting = await send(lobby, 'lobby:knock', {
    nickname: ' ' + name + ' ', note: ' test ', avatar,
  }, lobby, 'lobby:waiting');
  const pending = (await knock).knocks.find(k => k.knockId === waiting.knockId);
  assert.equal(waiting.hostOnline, true);
  assert.equal(pending.ipMasked, '127.0.*.*');
  assert.equal(pending.isLan, true);
  assert.equal(pending.note, 'test');
  const payload = await send(host, 'host:decide_knock', {
    knockId: waiting.knockId, approved: accepted,
  }, lobby, accepted ? 'lobby:approved' : 'lobby:rejected');
  lobby.disconnect();
  return payload;
}

function directStreamContract(url) {
  return { platform: 'Direct Stream', title: 'a b.mp4', isLive: false, originalUrl: url,
    options: [{ id: 'direct_0', label: '直链原画 (MP4)', url, protocol: 'mp4' }] };
}

async function mediaContract(origin, hostAuth, viewerAuth, host, movies) {
  const get = api(origin, hostAuth.token);
  const viewer = api(origin, viewerAuth.token);
  const list = await (await get('/api/nas/browse')).json();
  assert.equal(list.currentPath, '');
  assert.deepEqual(list.items.map(({ name, relPath, isDir, ext, hasExternalSub }) =>
    ({ name, relPath, isDir, ext, hasExternalSub })), [
    { name: 'nested', relPath: 'nested', isDir: true, ext: '', hasExternalSub: false },
    { name: 'clip.mp4', relPath: 'clip.mp4', isDir: false, ext: '.mp4', hasExternalSub: true },
    { name: 'remux.mkv', relPath: 'remux.mkv', isDir: false, ext: '.mkv', hasExternalSub: true },
  ]);
  await get('/api/nas/browse?subpath=..%2F', { status: 400 });
  await viewer('/api/nas/browse', { status: 403 });
  const probe = await (await get('/api/nas/probe?relPath=clip.mp4')).json();
  assert.ok(probe.durationSec >= 5);
  assert.deepEqual(probe.audioTracks, [{ index: 0, codec: 'aac', language: 'und' }]);
  assert.equal(probe.videoCodec, 'h264');
  assert.equal(probe.externalSubRelPath, 'clip.vtt');
  const nasState = event(host, 'room:state', s => s.sourceMode === 'nas_movie');
  const selected = await (await get('/api/nas/select', { method: 'POST', ...json({
    relPath: 'clip.mp4', wanProfile: 'wan_4m', audioTrackIndex: 0,
  }) })).json();
  assert.deepEqual((await nasState).nasMovie, selected.movie);
  assert.equal(selected.movie.needsRemux, false);
  const stream = '/api/nas/stream/' + selected.movie.ticket;
  const range = await viewer(stream, { status: 206, headers: { Range: 'bytes=2-17' } });
  const clip = fs.readFileSync(path.join(movies, 'clip.mp4'));
  assert.equal(range.headers.get('content-range'), 'bytes 2-17/' + clip.length);
  assert.equal(range.headers.get('content-length'), '16');
  assert.equal(range.headers.get('accept-ranges'), 'bytes');
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), clip.subarray(2, 18));
  await viewer(stream, { status: 416, headers: { Range: 'bytes=999999999-' } });
  const sub = await viewer('/api/nas/subtitle/' + selected.movie.ticket);
  assert.match(sub.headers.get('content-type'), /text\/vtt/);
  assert.match(await sub.text(), /Phase Three/);
  assert.equal((await send(host, 'nas:set_wan_profile', { wanProfile: 'original' },
    host, 'room:state', s => s.nasMovie?.wanProfile === 'original')).nasMovie.wanProfile, 'original');
  const meter = event(host, 'network:egress_stats', p => p.wanEgressMbps > 0);
  await (await viewer(stream, { headers: { 'X-Forwarded-For': '203.0.113.1' } })).arrayBuffer();
  assert.equal((await meter).homeUploadLimitMbps, 30);

  const remux = (await (await get('/api/nas/select', { method: 'POST', ...json({ relPath: 'remux.mkv' }) })).json()).movie;
  assert.equal(remux.needsRemux, true);
  assert.equal(remux.hasSubtitle, true);
  await viewer(stream, { status: 404 });
  const remuxed = Buffer.from(await (await viewer('/api/nas/stream/' + remux.ticket)).arrayBuffer());
  assert.match(remuxed.toString('ascii', 0, 16), /ftyp/);
  const wan = await viewer('/api/nas/stream/' + remux.ticket + '?start=1', { headers: { 'X-Forwarded-For': '203.0.113.1' } });
  assert.match(Buffer.from(await wan.arrayBuffer()).toString('ascii', 0, 16), /ftyp/);
  assert.match(await (await viewer('/api/nas/subtitle/' + remux.ticket)).text(), /WEBVTT[\s\S]+Converted caption/);

  const url = fixture + '/media/a%20b.mp4';
  const direct = await (await get('/api/stream/resolve', { method: 'POST', ...json({ url }) })).json();
  const directReferer = new URL(url).origin + '/';
  const expected = directStreamContract(url);
  assert.deepEqual(direct, { ...expected, platformKey: 'direct', roomId: null, referer: directReferer,
    options: [{ ...expected.options[0], qualityLabel: 'Source', lineName: '主线', referer: directReferer }] });
  const generic = await (await get('/api/stream/resolve', { method: 'POST', ...json({ url: fixture + '/watch' }) })).json();
  assert.ok(generic.options.some(o => o.url === fixture + '/clip.mp4'));
  const proxy = target => '/api/stream/proxy?' + new URLSearchParams({ url: target, referer });
  const playlist = await (await viewer(proxy(fixture + '/media/master.m3u8'))).text();
  const [marker, line, segment] = playlist.trimEnd().split('\n');
  const parseProxy = line => new URL(line, origin);
  assert.equal(marker, '#EXTM3U');
  assert.equal(parseProxy(line.match(/URI="([^"]+)"/)[1]).searchParams.get('url'), fixture + '/media/key.bin');
  assert.equal(parseProxy(segment).searchParams.get('url'), fixture + '/part.ts');
  assert.equal(parseProxy(segment).searchParams.get('token'), viewerAuth.token);
  const segmentRes = await api(origin)(segment, { status: 206, headers: { Range: 'bytes=0-3' } });
  assert.equal(segmentRes.headers.get('content-range'), 'bytes 0-3/12');
  assert.equal(await segmentRes.text(), 'test');
  for (const target of ['http://169.254.169.254/', origin + '/api/stream/proxy']) {
    await viewer(proxy(target), { status: 400 });
  }
  await viewer(proxy(fixture + '/reject-redirect'), { status: 502 });
  return { list, probe, direct, generic };
}

async function soundContract(origin, hostAuth, viewerAuth, host, guest, movies) {
  const get = api(origin, hostAuth.token);
  const viewer = api(origin, viewerAuth.token);
  await api(origin)('/api/sounds', { status: 401 });
  const catalog = (await (await get('/api/sounds')).json()).sounds;
  assert.equal(catalog.length, 12);
  const builtin = catalog.find(s => s.id === 'builtin_clap');
  assert.equal(builtin.builtin, true);
  assert.ok((await api(origin)(builtin.url)).headers.get('content-length') > 0);
  const enc = seal(Buffer.from('encrypted audio fixture'));
  const form = new FormData();
  form.append('file', new Blob([enc]), 'sound.enc');
  form.append('encrypted', 'true');
  form.append('encryptedMeta', seal(Buffer.from('sound name')));
  form.append('mimeType', 'audio/webm');
  form.append('category', 'bgm');
  const update = event(host, 'sound:catalog_updated', p => p.sounds.length === 13);
  const { sound } = await (await viewer('/api/sounds/upload', { method: 'POST', body: form })).json();
  assert.deepEqual((await update).sounds.at(-1), sound);
  assert.equal(sound.name, '[E2EE 加密音频]');
  assert.equal(sound.emoji, '🔒');
  assert.ok(sound.url.endsWith('.enc'));
  assert.equal(await (await api(origin)(sound.url)).text(), enc);
  const play = await send(guest, 'sound:trigger', { soundId: sound.id }, host, 'sound:play');
  assert.equal(play.soundId, sound.id);
  assert.equal(play.encryptedMeta, sound.encryptedMeta);
  assert.equal(play.encrypted, true);
  assert.equal(play.triggeredBy, viewerAuth.user.nickname);
  const bgm = await send(host, 'bgm:set', { soundId: sound.id }, guest, 'room:state', p => p.bgmTrack?.soundId === sound.id);
  assert.equal(bgm.bgmTrack.isPlaying, true);
  assert.equal(bgm.bgmTrack.mimeType, 'audio/webm');
  const removed = event(host, 'sound:catalog_updated', p => p.sounds.length === 12);
  assert.deepEqual(await (await viewer('/api/sounds/' + sound.id, { method: 'DELETE' })).json(), { ok: true, deletedId: sound.id });
  assert.deepEqual((await removed).sounds, catalog);
  await api(origin)(sound.url, { status: 404 });

  const plain = new FormData();
  plain.append('file', new Blob([fs.readFileSync(path.join(movies, 'tone.wav'))]), 'tone.wav');
  const mp3 = (await (await get('/api/sounds/upload', { method: 'POST', body: plain })).json()).sound;
  assert.equal(mp3.name, 'tone');
  assert.equal(mp3.encrypted, false);
  assert.match(mp3.url, /\.mp3$/);
  assert.match((await api(origin)(mp3.url)).headers.get('content-type'), /audio\/mpeg/);
  await get('/api/sounds/' + mp3.id, { method: 'DELETE' });

  const oversized = new FormData();
  oversized.append('file', new Blob([Buffer.alloc(15 * 1024 * 1024 + 1)]), 'large.enc');
  await get('/api/sounds/upload', { method: 'POST', body: oversized, status: 400 });
  return catalog;
}

async function roomContract(origin, movies) {
  const open = api(origin);
  const health = await (await open('/api/health')).json();
  assert.deepEqual({ ...health, time: 0 }, {
    status: 'ok', service: 'SyncStage-3D', version: '5.0.0-e2ee', deployMode: 'home_hybrid',
    e2eeRequired: false, clientIsLan: true, approvalRequired: true, hostOnline: false, time: 0,
  });
  assert.match(await (await open('/')).text(), /Phase 3/);
  await open('/api/auth/host', { method: 'POST', status: 401, ...json({ nickname: 'Host', hostPassword: 'wrong' }) });
  for (const [token, expected] of [[undefined, 'UNAUTHORIZED_NO_TOKEN'], ['invalid', 'INVALID_TOKEN']]) {
    const unauthorized = socket(origin, '/', token);
    const failure = event(unauthorized, 'connect_error');
    unauthorized.connect();
    assert.equal((await failure).message, expected);
    unauthorized.disconnect();
  }
  const hostAuth = await (await open('/api/auth/host', { method: 'POST', ...json({ nickname: 'Host', hostPassword }) })).json();
  const token = claims(hostAuth.token);
  assert.equal(token.exp - token.iat, 12 * 3600);
  const grant = claims(hostAuth.livekitToken);
  assert.equal(grant.exp - grant.nbf, 8 * 3600);
  assert.deepEqual(grant.video, { room: roomName, roomJoin: true, canPublish: true, canSubscribe: true,
    canPublishData: true, canPublishSources: ['microphone', 'screen_share', 'screen_share_audio'] });
  const { socket: host, state: initial } = await connectRoom(origin, hostAuth.token);
  assert.equal(initial.members[0].seatId, 11);
  assert.equal(initial.members[0].isLan, true);
  assert.equal(initial.houseLightsOn, false);
  await send(host, 'theater:set_lights', { on: true }, host, 'room:state', state => state.houseLightsOn === true);

  const rejected = await approve(origin, host, 'Rejected', false);
  assert.deepEqual(rejected, { reason: '房主未批准本次入场申请' });
  const viewer = await approve(origin, host, 'Viewer', true, { teamId: 'tyloo', accessory: 'cap', jacketColor: '#9e252d', glowstickColor: '#f04136' });
  const jwt = claims(viewer.token);
  assert.equal(jwt.exp - jwt.iat, 6 * 3600);
  assert.deepEqual(claims(viewer.livekitToken).video.canPublishSources, ['microphone']);
  const { socket: guest, state: joined } = await connectRoom(origin, viewer.token, { transports: ['websocket'] });
  assert.equal(joined.members[1].seatId, 10);
  assert.equal(joined.members[1].avatar.accessory, 'cap');
  assert.equal(joined.members[1].avatar.teamId, 'tyloo');
  assert.equal(joined.members[1].avatar.jacketColor, '#9e252d');
  assert.equal(joined.members[1].avatar.glowstickColor, '#f04136');
  const { members: withGuest } = await send(host, 'player:control', { isPlaying: false }, host, 'room:state',
    state => state.members.some(m => m.userId === viewer.user.userId && m.avatar.teamId === 'tyloo'));
  assert.equal(withGuest.find(m => m.userId === viewer.user.userId).avatar.accessory, 'cap');
  const changedTeam = await send(guest, 'theater:update_avatar', {
    teamId: 'lynn-vision', jacketColor: '#453220', glowstickColor: '#e1a942', accessory: 'cap',
  }, host, 'room:members', members => members.some(m => m.userId === viewer.user.userId && m.avatar.teamId === 'lynn-vision'));
  assert.equal(changedTeam.find(m => m.userId === viewer.user.userId).avatar.glowstickColor, '#e1a942');
  assert.equal(joined.houseLightsOn, true);
  await send(guest, 'theater:set_lights', { on: false }, host, 'room:state', state => state.houseLightsOn === false);
  await send(host, 'theater:set_lights', { on: true }, guest, 'room:state', state => state.houseLightsOn === true);
  console.log('Room lights synchronized in both directions, including a guest who joined after lights were turned on');
  const member = s => s.find(u => u.userId === viewer.user.userId);
  const room = send(host, 'room:set_stream', { streamUrl: fixture + '/media/clip.mp4', mode: 'vod', streamTitle: 'Fixture' }, guest, 'room:state', p => p.streamTitle === 'Fixture');
  assert.equal((await room).isPlaying, true);
  const pause = await send(host, 'player:control', { isPlaying: false, mediaTime: 12.5, playbackRate: 1.5 }, guest, 'room:state', p => p.baseMediaTime === 12.5);
  assert.equal(pause.isPlaying, false);
  assert.equal(pause.playbackRate, 1.5);
  assert.equal((await send(guest, 'sync:ping', { clientTime: 123 }, guest, 'sync:pong')).clientTime, 123);
  assert.equal((await send(guest, 'player:sync_all_live', undefined, host, 'player:force_live_edge')).role, 'viewer');
  assert.equal((await send(host, 'room:set_secondary_stream', {
    streamUrl: ' secondary ', pip: { enabled: true, scale: 99 }, offsetSec: 1.2345,
  }, guest, 'room:state', s => s.secondaryStream?.streamUrl === 'secondary')).secondaryStream.pip.scale, 0.5);
  const offset = await send(host, 'sync:set_secondary_offset', { offsetSec: -99 },
    guest, 'room:state', s => s.secondaryStream?.offsetSec === -90);
  assert.equal(offset.secondaryStream.streamTitle, '副路解说音轨');
  assert.equal((await send(host, 'room:set_screen_transform', { cropTop: 0.9, aspectMode: 'cover' },
    guest, 'room:state', s => s.screenTransform.aspectMode === 'cover')).screenTransform.cropTop, 0.45);
  const seat = await send(guest, 'theater:pick_seat', { seatId: 7 }, host, 'room:members', s => member(s)?.seatId === 7);
  assert.equal(member(seat).role, 'viewer');
  const look = await send(guest, 'theater:look', { yaw: 4, pitch: -4 }, host, 'theater:look');
  assert.equal(look.userId, viewer.user.userId);
  assert.equal(look.yaw, 1.3);
  assert.equal(look.pitch, -0.55);
  const appearance = await send(guest, 'theater:update_avatar', { badgeText: 'GUEST' }, host, 'room:members', s => member(s)?.avatar.badgeText === 'GUEST');
  assert.deepEqual(member(appearance).look, { yaw: 1.3, pitch: -0.55, updatedAt: look.updatedAt });
  const drift = await send(guest, 'player:report', { driftMs: 17.6 }, host, 'room:members', s => member(s)?.driftMs === 18);
  assert.equal(member(drift).seatId, 7);
  const reaction = await send(guest, 'theater:react', { type: 'throw_popcorn' }, host, 'theater:reaction');
  assert.equal(reaction.seatId, 7);
  assert.equal(reaction.type, 'throw_popcorn');
  await delay(600);
  const house = await send(guest, 'theater:react', { type: 'throw_house' }, host, 'theater:reaction');
  assert.equal(house.seatId, 7);
  assert.equal(house.type, 'throw_house');
  const cipher = seal(Buffer.from('private chat'));
  const chat = await send(guest, 'chat:send', { text: 'never relay', color: 'red', encryptedChatEnvelope: cipher }, host, 'chat:message');
  assert.equal(chat.text, '');
  assert.equal(chat.color, '#ffffff');
  assert.equal(chat.encryptedChatEnvelope, cipher);
  assert.equal(chat.danmaku, true);
  const voiceB64 = seal(fs.readFileSync(path.join(movies, 'nested/voice.webm')));
  const voice = await send(guest, 'theater:voice_clip_relay', {
    encryptedAudioB64: voiceB64, mimeType: 'audio/webm;codecs=opus',
  }, host, 'theater:voice_clip');
  assert.equal(voice.badgeText, 'GUEST');
  assert.equal(voice.seatId, 7);
  assert.equal(voice.encryptedAudioB64, voiceB64);
  assert.equal(voice.mimeType, 'audio/webm;codecs=opus');
  assert.equal('plainAudioB64' in voice, false);
  await send(host, 'room:mute_props', { muted: true }, guest, 'room:state', p => p.propsMuted);
  await send(host, 'room:mute_props', { muted: false }, guest, 'room:state', p => !p.propsMuted);
  console.log('Socket.IO polling/WebSocket, lobby, sync, seating, reactions, E2EE chat and 5s voice passed');

  const assets = await soundContract(origin, hostAuth, viewer, host, guest, movies);
  const media = await mediaContract(origin, hostAuth, viewer, host, movies);
  console.log('Sound catalog, encrypted and normalized uploads, BGM, NAS streams, subtitles and proxy passed');

  const lk = new RoomServiceClient('http://127.0.0.1:7880', key, secret);
  const identity = viewer.user.userId;
  assert.equal(viewer.livekitUrl, origin.replace(/^http:/, 'ws:') + '/livekit');
  assert.equal(await rpc('joinLiveKit', viewer.livekitUrl, viewer.livekitToken), identity);
  assert.deepEqual((await lk.getParticipant(roomName, identity)).permission.canPublishSources, [2]);
  const refreshed = await send(host, 'host:set_screenshare_perm', { userId: identity, canScreenShare: true }, guest, 'auth:livekit_token_refreshed');
  assert.equal(refreshed.canScreenShare, true);
  assert.deepEqual((await lk.getParticipant(roomName, identity)).permission.canPublishSources, [2, 3, 4]);
  await send(guest, 'screenshare:announce', { active: true }, host, 'room:state', p => p.screenSharerIdentity === identity);
  const kicked = await send(host, 'host:kick_member', { userId: identity }, guest, 'room:kicked');
  assert.deepEqual(kicked, { reason: '你已被房主移出放映厅' });
  await assert.rejects(() => lk.getParticipant(roomName, identity), { status: 404 });
  const expired = socket(origin, '/', viewer.token);
  const expiredError = event(expired, 'connect_error');
  expired.connect();
  assert.equal((await expiredError).message, 'SESSION_EXPIRED_REKNOCK_REQUIRED');
  expired.disconnect();
  await rpc('disconnectLiveKit');
  const left = await send(host, 'room:leave_explicit', undefined, host, 'disconnect');
  assert.equal(left, 'io server disconnect');
  await api(origin, hostAuth.token)('/api/sounds', { status: 401 });
  console.log('Real LiveKit join, Twirp permission update and kick passed');
  return { health, hostAuth, initial, assets, ...media };
}


async function compareNode(results, movies) {
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const shim = path.join(work, 'bind-reference.cjs');
  fs.writeFileSync(shim, "const net=require('node:net'),listen=net.Server.prototype.listen;net.Server.prototype.listen=function(o,...a){return listen.call(this,o?.host==='0.0.0.0'?{...o,host:'127.0.0.1'}:o,...a)}");
  const reference = launch(process.execPath, ['--require', shim, path.join(root, 'server/dist/index.js')], {
    env: { ...process.env, PORT: String(port), DEPLOY_MODE: 'home_hybrid', CLOUD_FORCE_E2EE: 'false',
      HOST_PASSWORD: hostPassword, JWT_SECRET: secret, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret,
      DATA_DIR: path.join(work, 'node-data'), NAS_CONTAINER_DIR: movies,
      BUILTIN_SOUNDS_DIR: path.join(root, 'server/assets/builtin-sounds'), YTDLP_PATH: ytDlp },
  });
  try {
    const open = api(origin);
    await until('Node protocol reference', async () => (await fetch(origin + '/api/health')).ok);
    const health = await (await open('/api/health')).json();
    assert.deepEqual({ ...health, time: 0 }, { ...results.health, time: 0 });
    const nodeAuth = await (await open('/api/auth/host', { method: 'POST', ...json({ nickname: 'Host', hostPassword }) })).json();
    const { socket: host, state } = await connectRoom(origin, nodeAuth.token);
    assert.deepEqual({ ...nodeAuth.user, userId: '' }, { ...results.hostAuth.user, userId: '' });
    const grant = auth => ({ ...claims(auth.livekitToken), exp: 0, nbf: 0, sub: '' });
    assert.deepEqual(grant(nodeAuth), grant(results.hostAuth));
    // The optional desktop public-mode flag is absent on the local Node fixture.
    assert.equal(results.initial.publicMode, false);
    const normalize = s => ({ publicMode: false, ...s, baseServerTime: 0, serverNow: 0, members: s.members.map(m => ({ ...m, userId: '' })) });
    assert.deepEqual(normalize(state), normalize(results.initial));
    await send(host, 'theater:set_lights', { on: true }, host, 'room:state', state => state.houseLightsOn === true);
    const viewer = await approve(origin, host, 'Light viewer', true);
    const { socket: guest, state: joined } = await connectRoom(origin, viewer.token);
    assert.equal(joined.houseLightsOn, true);
    await send(guest, 'theater:set_lights', { on: false }, host, 'room:state', state => state.houseLightsOn === false);
    guest.disconnect();
    console.log('Node room lights synchronized with the host and the newly joined viewer');
    const authorized = api(origin, nodeAuth.token);
    assert.deepEqual(await (await authorized('/api/nas/browse')).json(), results.list);
    assert.deepEqual(await (await authorized('/api/nas/probe?relPath=clip.mp4')).json(), results.probe);
    assert.deepEqual((await (await authorized('/api/sounds')).json()).sounds, results.assets);
    assert.deepEqual(await (await authorized('/api/stream/resolve', { method: 'POST', ...json({
      url: results.direct.originalUrl,
    }) })).json(), directStreamContract(results.direct.originalUrl));
    const extracted = await (await authorized('/api/stream/resolve', { method: 'POST', ...json({
      url: results.generic.originalUrl,
    }) })).json();
    // The desktop adds catalog fields, and yt-dlp randomizes the browser version.
    const stableExtraction = ({ platformKey, roomId, options, ...result }) => ({ ...result, options: options.map(({ qualityLabel, lineName, ...option }) => ({
      ...option, userAgent: option.userAgent?.replace(/Chrome\/\d+\.\d+\.\d+\.\d+/, 'Chrome/<version>'),
    })) });
    assert.deepEqual(stableExtraction(extracted), stableExtraction(results.generic));
    host.disconnect();
    console.log('Node reference field parity passed for health, auth, initial state, NAS, resolver and sound catalog');
  } finally {
    reference.kill();
  }
}

async function cloudContract(origin) {
  const open = api(origin);
  assert.equal((await (await open('/api/health')).json()).e2eeRequired, true);
  const auth = await (await open('/api/auth/host', { method: 'POST', ...json({ nickname: 'Host', hostPassword }) })).json();
  const get = api(origin, auth.token);
  await get('/api/stream/resolve', { method: 'POST', status: 400, ...json({ url: fixture + '/clip.mp4' }) });
  await get('/api/stream/proxy?' + new URLSearchParams({ url: fixture + '/clip.mp4' }), { status: 403 });
  const form = new FormData();
  form.append('file', new Blob(['test']), 'plain.wav');
  await get('/api/sounds/upload', { method: 'POST', body: form, status: 400 });
  const { socket: host } = await connectRoom(origin, auth.token);
  const cipher = seal(Buffer.from('private movie URL'));
  host.emit('room:set_stream', { mode: 'vod', streamUrl: 'should be ignored' });
  const state = await send(host, 'room:set_stream', {
    mode: 'vod', streamUrl: 'should be masked', encryptedMediaEnvelope: cipher,
  }, host, 'room:state');
  assert.equal(state.encryptedMediaEnvelope, cipher);
  assert.equal(state.streamUrl, '');
  assert.equal(state.referer, '');
  host.emit('chat:send', { text: 'should be ignored' });
  const chat = await send(host, 'chat:send', { encryptedChatEnvelope: cipher }, host, 'chat:message');
  assert.equal(chat.encryptedChatEnvelope, cipher);
  console.log('Cloud E2EE gates passed');
}

async function main() {
  assert.deepEqual(livekitPids(), [], 'The contract needs no pre-existing LiveKit processes');
  const web = stageDesktop();
  const movies = path.join(work, '影片');
  fs.mkdirSync(path.join(movies, 'nested'), { recursive: true });
  const clip = path.join(movies, 'clip.mp4');
  runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24:duration=5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', '-c:v', 'libx264',
    '-c:a', 'aac', '-movflags', '+faststart', '-shortest', clip]);
  runFfmpeg(['-i', clip, '-c', 'copy', path.join(movies, 'remux.mkv')]);
  runFfmpeg(['-i', clip, '-vn', '-c:a', 'libopus', path.join(movies, 'nested/voice.webm')]);
  runFfmpeg(['-i', clip, '-t', '1', '-vn', path.join(movies, 'tone.wav')]);
  fs.writeFileSync(path.join(movies, 'clip.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nPhase Three\n');
  fs.writeFileSync(path.join(movies, 'remux.srt'), '1\n00:00:00,000 --> 00:00:01,000\nConverted caption\n');

  const port = await freePort();
  const config = path.join(work, 'SyncStage3D');
  fs.mkdirSync(config);
  fs.writeFileSync(path.join(config, 'local-server-config.json'), JSON.stringify({
    port, hostPassword, moviesDir: movies, deployMode: 'home_hybrid',
    jwtSecret: secret, livekitApiKey: key, livekitApiSecret: secret,
  }));
  fixtureServer = http.createServer(serveFixture);
  fixture = 'http://127.0.0.1:' + await listen(fixtureServer);
  installRpc(web);

  const child = openDesktop('normal');
  const stopped = await rpc('getLocalServerStatus');
  assert.equal(stopped.running, false);
  assert.equal(stopped.serverBundleAvailable, true);
  const started = await rpc('startLocalServer', { port, hostPassword, moviesDir: movies, publicMode: false });
  assert.equal(started.running && started.livekitRunning, true, JSON.stringify(started));
  assert.equal(started.external, false);
  assert.equal(started.moviesDir, movies);
  const pid = livekitPids();
  assert.equal(pid.length, 1);
  const results = await roomContract(started.localUrl, movies);
  await compareNode(results, movies);
  const nextMovies = path.join(work, 'next-movies');
  fs.mkdirSync(nextMovies);
  fs.copyFileSync(path.join(movies, 'clip.mp4'), path.join(nextMovies, 'other.mp4'));
  const moved = await rpc('startLocalServer', { moviesDir: nextMovies });
  assert.equal(moved.moviesDir, nextMovies);
  const otherAuth = await (await api(moved.localUrl)('/api/auth/host', { method: 'POST',
    ...json({ nickname: 'Host', hostPassword }) })).json();
  const movedLibrary = await (await api(moved.localUrl, otherAuth.token)('/api/nas/browse')).json();
  assert.deepEqual(movedLibrary.items.map(item => item.name), ['other.mp4']);

  const cloud = await rpc('startLocalServer', { deployMode: 'cloud' });
  assert.equal(cloud.deployMode, 'cloud');
  assert.deepEqual(livekitPids(), pid, 'Room-only configuration keeps LiveKit running');
  await cloudContract(cloud.localUrl);
  const stoppedAgain = await rpc('stopLocalServer');
  assert.equal(stoppedAgain.running || stoppedAgain.livekitRunning, false);
  await until('no LiveKit process after stop RPC', async () => livekitPids().length === 0);
  await assert.rejects(() => fetch(started.localUrl + '/api/health'));

  assert.equal((await rpc('startLocalServer')).livekitRunning, true);
  await closeDesktop(child);
  await assert.rejects(() => fetch(started.localUrl + '/api/health'));
  console.log('Stop RPC and WM_CLOSE shut down HTTP and LiveKit');

  const crash = openDesktop('crash');
  assert.equal((await rpc('startLocalServer')).livekitRunning, true);
  await closeDesktop(crash, true);
  await assert.rejects(() => fetch(started.localUrl + '/api/health'));
  console.log('Forced desktop termination left zero orphan LiveKit processes');
  console.log('Phase 3 contract passed');
}

let fixtureServer;
main().catch(err => {
  console.error(err);
  process.exitCode = 1;
}).finally(async () => {
  for (const socket of sockets) socket.disconnect();
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
  fixtureServer?.closeAllConnections();
  fixtureServer?.close();
  await delay(500);
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }); }
  catch { console.warn('Test profile still in use: ' + work); }
});
