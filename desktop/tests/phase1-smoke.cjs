// Run from any directory after building web, server, and the release host.
const fs = require('node:fs');
const path = require('node:path');
const fixtures = path.resolve(__dirname, '../target');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const { AccessToken } = require('../../server/node_modules/livekit-server-sdk');

const root = path.resolve(__dirname, '../..');
const temp = fs.mkdtempSync(path.join(fixtures, 'syncstage-phase1-'));
const children = [];
const secret = randomBytes(32).toString('hex');
const password = randomBytes(16).toString('hex');
const capability = randomBytes(16).toString('hex');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const server = http.createServer();
let fallback;
function launch(file, args, env = {}) {
  const child = spawn(file, args, {
    cwd: temp,
    windowsHide: path.basename(file) !== 'SyncStage3D.exe',
    stdio: 'ignore',
    env: { ...process.env, ...env },
  });
  children.push(child);
  return child;
}
async function ready(url, child) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null)
      throw Error('Fixture process exited with ' + child.exitCode);
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false
      )
    )
      return;
    await delay(100);
  }
  throw Error('Fixture startup timed out');
}
async function main() {
  let foregroundHelper;
  if (process.env.SYNCSTAGE_TEST_FOREGROUND) {
    foregroundHelper = path.join(temp, 'VoiceForeground.exe');
    const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
    const compilation = launch(compiler, ['/nologo', '/out:' + foregroundHelper, path.join(__dirname, 'VoiceForeground.cs')]);
    assert.equal((await once(compilation, 'exit'))[0], 0, 'Compile the foreground tester');
  }
  const exe = path.join(root, 'desktop/target/release/SyncStage3D.exe');
  const size = fs.statSync(exe).size;
  assert.ok(size <= 8 * 1024 * 1024);
  console.log('Release executable:', size, 'bytes');
  const dist = path.join(temp, 'resources/web-dist');
  fs.cpSync(path.join(root, 'web/dist'), dist, { recursive: true });
  fs.copyFileSync(exe, path.join(temp, 'SyncStage3D.exe'));

  // The production server advertises 7880. Isolate the fixture if a real room owns it.
  const lkPort = await fetch('http://127.0.0.1:7880').then(() => 17880, () => 7880);
  const cfg = path.join(temp, 'livekit.yaml');
  fs.writeFileSync(
    cfg,
    `port: ${lkPort}\nbind_addresses: ["127.0.0.1"]\nrtc:\n  node_ip: 127.0.0.1\n  enable_loopback_candidate: true\n  tcp_port: 17881\n  udp_port: 17882\nkeys:\n  test: "${secret}"\n`
  );
  const lk = launch(path.join(root, 'bin/livekit-server.exe'), [
    '--config',
    cfg,
  ]);
  await ready('http://127.0.0.1:' + lkPort, lk);

  // Bind the unmodified Node backend exclusively to loopback for this test.
  const bind = path.join(temp, 'bind.cjs');
  fs.writeFileSync(
    bind,
    `const net=require('node:net'), listen=net.Server.prototype.listen;
    net.Server.prototype.listen=function(options,...rest){
      if(options && options.host==='0.0.0.0') options={...options,host:'127.0.0.1'};
      return listen.call(this,options,...rest);
    };`
  );
  const roomPort = 17883;
  const room = 'http://127.0.0.1:' + roomPort;
  const settings = path.join(temp, 'SyncStage3D');
  fs.mkdirSync(settings);
  fs.writeFileSync(path.join(settings, 'local-server-config.json'), JSON.stringify({port: roomPort, hostPassword: password}));
  if (
    await fetch(room).then(
      () => true,
      () => false
    )
  )
    throw Error('Test room port in use');
  const backend = launch(
    process.execPath,
    ['--require', bind, path.join(root, 'server/dist/index.js')],
    {
      PORT: String(roomPort),
      DEPLOY_MODE: 'cloud',
      CLOUD_FORCE_E2EE: 'true',
      HOST_PASSWORD: password,
      JWT_SECRET: secret,
      LIVEKIT_INTERNAL_HOST: 'http://127.0.0.1:' + lkPort,
      LIVEKIT_API_KEY: 'test',
      LIVEKIT_API_SECRET: secret,
      DATA_DIR: path.join(temp, 'room'),
    }
  );
  await ready(room + '/api/health', backend);
  const token = new AccessToken('test', secret, {
    identity: 'phase1-synthetic-peer',
  });
  token.addGrant({
    roomJoin: true,
    room: 'syncstage-theater-main',
    canPublish: true,
    canSubscribe: true,
  });

  const debugListener = http.createServer().listen(0, '127.0.0.1');
  await once(debugListener, 'listening');
  const debugPort = debugListener.address().port;
  await new Promise(resolve => debugListener.close(resolve));
  const complete = Promise.withResolvers();
  const bytes = Buffer.from('synthetic-range-body');
  const upstreamReferer = 'https://media.example.test/watch';
  const clip = path.join(temp, 'clip.mp4');
  const ffmpeg = launch('ffmpeg', [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=duration=8:size=320x180:rate=24',
    '-c:v',
    'libx264',
    '-movflags',
    'faststart',
    clip,
  ]);
  assert.equal((await once(ffmpeg, 'exit'))[0], 0);
  // A noise filter can suppress a periodic test tone entirely. Use spoken
  // phrases to test voice preservation without accessing a microphone.
  const speech = launch('ffmpeg', [
    '-loglevel', 'error', '-f', 'lavfi', '-i',
    'flite=text=Family Cinema. One two three. The microphone is clear.:voice=slt',
    '-ar', '48000', '-ac', '1', path.join(dist, 'test-voice.wav'),
  ]);
  assert.equal((await once(speech, 'exit'))[0], 0, 'FFmpeg must support the flite speech fixture');
  const captureMode = process.env.SYNCSTAGE_TEST_CAPTURE;
  const fakeCapture = path.join(temp, 'capture-voice.wav');
  if (captureMode) {
    assert.ok(['before', 'after'].includes(captureMode), 'Choose a before or after capture probe');
    const quiet = launch('ffmpeg', ['-loglevel', 'error', '-i', path.join(dist, 'test-voice.wav'),
      '-af', 'volume=0.08', '-c:a', 'pcm_s16le', fakeCapture]);
    assert.equal((await once(quiet, 'exit'))[0], 0);
  }
  server.on('request', (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/watch') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<html><title>Fixture</title><video src="/clip.mp4"></video></html>');
      return;
    } else if (url.pathname === '/' + capability) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (url.searchParams.has('fullscreen')) {
        require('./phase1-fullscreen.cjs')(debugPort).then(() => res.end(), e => { complete.reject(e); res.end(); });
        return;
      }
      const line = url.searchParams.get('log');
      if (line) console.log(line);
      if (url.searchParams.has('foreground')) {
        const processName = process.env.SYNCSTAGE_TEST_FOREGROUND;
        if (!processName) { res.writeHead(409).end('Foreground test is disabled'); return; }
        const child = spawn(foregroundHelper, [processName], { windowsHide: true });
        children.push(child);
        let output = '';
        child.stdout.on('data', text => { output += text; });
        child.stderr.on('data', text => { output += text; });
        child.on('error', error => res.writeHead(500).end(error.message));
        child.on('close', code => {
          if (!res.writableEnded) res.writeHead(code ? 500 : 200).end(output.trim());
        });
        return;
      }
      if (url.searchParams.has('error'))
        complete.reject(Error(url.searchParams.get('error')));
      if (url.searchParams.has('done')) complete.resolve();
    } else if (
      req.headers.referer !== upstreamReferer ||
      req.headers.origin !== new URL(upstreamReferer).origin
    ) {
      res.statusCode = 403;
    } else if (url.pathname === '/master.m3u8') {
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.end('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\npart.ts\n');
      return;
    } else if (
      url.pathname === '/part.ts' &&
      req.headers.range === 'bytes=0-3'
    ) {
      res.writeHead(206, {
        'Content-Range': 'bytes 0-3/' + bytes.length,
        'Content-Length': 4,
        'Access-Control-Allow-Origin': 'https://wrong.test',
      });
      res.end(bytes.subarray(0, 4));
      return;
    } else if (url.pathname === '/clip.mp4') {
      const length = fs.statSync(clip).size;
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      const start = range ? Number(range[1]) : 0,
        end = range?.[2] ? Number(range[2]) : length - 1;
      res.writeHead(range ? 206 : 200, {
        'Content-Type': 'video/mp4',
        'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes',
        ...(range
          ? { 'Content-Range': `bytes ${start}-${end}/${length}` }
          : {}),
      });
      fs.createReadStream(clip, { start, end }).pipe(res);
      return;
    } else if (url.pathname === '/credential') {
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Origin', 'https://wrong.test');
    } else {
      res.statusCode = 404;
    }
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const fixture = 'http://127.0.0.1:' + server.address().port;
  const worker =
    './assets/' +
    fs
      .readdirSync(path.join(dist, 'assets'))
      .find((n) => n.startsWith('livekit-client.e2ee.worker'));
  const options = {
    lkPort, room,
    password,
    fixture,
    upstreamReferer,
    worker,
    report: fixture.replace('127.0.0.1', 'localhost') + '/' + capability,
    peerToken: await token.toJwt(),
    captureMode,
    foreground: Boolean(process.env.SYNCSTAGE_TEST_FOREGROUND),
    bili: process.env.SYNCSTAGE_TEST_BILI || '',
    live: process.env.SYNCSTAGE_TEST_BILI_LIVE || '',
  };
  fs.copyFileSync(
    path.join(
      root,
      'web/node_modules/livekit-client/dist/livekit-client.umd.js'
    ),
    path.join(dist, 'test-livekit.js')
  );
  fs.copyFileSync(
    path.join(__dirname, 'phase1-browser.js'),
    path.join(dist, 'test-room.js')
  );
  const index = path.join(dist, 'index.html');
  fs.writeFileSync(
    path.join(dist, 'test-settings.js'),
    'window.fixture=' + JSON.stringify(options) + ';'
  );
  fs.writeFileSync(
    index,
    fs
      .readFileSync(index, 'utf8')
      .replace(
        '<head>',
        '<head><script src="./test-livekit.js"></script><script src="./test-settings.js"></script><script src="./test-room.js"></script>'
      )
  );
  // Occupy the preferred port to exercise fallback and storage under that origin.
  fallback = http.createServer();
  fallback.on('error', () => {});
  fallback.listen(17321, '127.0.0.1');
  const host = launch(path.join(temp, 'SyncStage3D.exe'), [], {
    LOCALAPPDATA: temp,
    APPDATA: temp,
    TEMP: temp,
    TMP: temp,
    WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'profile'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--mute-audio --remote-debugging-port=' + debugPort +
      (captureMode ? ' --use-fake-device-for-media-stream --use-file-for-fake-audio-capture="' + fakeCapture + '"' : ''),
  });
  const timer = setTimeout(
    () => complete.reject(Error('WebView2 test timed out')),
    150000
  );
  try {
    await complete.promise;
    assert.notEqual(
      fs.readFileSync(path.join(temp, 'SyncStage3D/ui-origin.txt'), 'utf8'),
      'http://127.0.0.1:17321'
    );
    assert.equal(host.exitCode, null);
  } finally {
    clearTimeout(timer);
  }
}
main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const child of children.reverse()) {
      if (child.exitCode === null) child.kill();
    }
    server.close();
    fallback?.close();
    await delay(750);
    if (
      path.dirname(temp) === fixtures &&
      path.basename(temp).startsWith('syncstage-phase1-')
    ) {
      try {
        fs.rmSync(temp, {
          recursive: true,
          force: true,
          maxRetries: 4,
          retryDelay: 250,
        });
      } catch {
        console.warn('Test profile still in use:', temp);
      }
    }
  });
