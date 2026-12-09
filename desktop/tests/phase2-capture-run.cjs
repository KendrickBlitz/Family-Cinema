// Run with node after cargo build --release --locked. All generated files stay in desktop/target.
const fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { AccessToken } = require('../../server/node_modules/livekit-server-sdk');
const { WebSocketServer } = require('../../server/node_modules/ws');
const { interoperability, shippedWorker } = require('./hevc-e2ee-interop.cjs');
const desktop = path.resolve(__dirname, '..'),
  root = path.dirname(desktop),
  target = path.join(desktop, 'target');
const fixture = fs.mkdtempSync(path.join(target, 'phase2-')),
  dist = path.join(fixture, 'resources/web-dist');
const bench = path.join(root, 'data/game-share-bench'),
  web = path.join(root, 'web');
const secret = randomBytes(32).toString('hex'),
  passphrase = randomBytes(32).toString('hex'),
  cap = randomBytes(16).toString('hex');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const children = [],
  results = [],
  observations = [],
  server = http.createServer();
const failures = [];
const receiverRuntime = process.env.PHASE2_RECEIVER === 'webview2' ? 'WebView2' : 'Electron 36';
const baseline = JSON.parse(
  fs.readFileSync(path.join(bench, 'auto-results.json'), 'utf8'),
);
function launch(file, args, env = {}) {
  const sfLog = path.basename(file) === 'livekit-server.exe'
    ? fs.openSync(path.join(fixture, 'livekit.log'), 'w') : undefined;
  const child = spawn(file, args, {
    cwd: fixture,
    windowsHide: !['ffplay', 'game.exe', 'SyncStage3D.exe'].includes(path.basename(file)),
    stdio: ['ignore', sfLog ?? 'ignore', sfLog ?? (['ffplay', 'SyncStage3D.exe', 'phase2-viewer.exe'].includes(path.basename(file)) ? 'pipe' : 'ignore')],
    env: { ...process.env, ...env },
  });
  if (sfLog !== undefined) fs.closeSync(sfLog);
  child.stderr?.on('data', (chunk) => process.stderr.write(chunk));
  children.push(child);
  return child;
}
function summary(start, end) {
  const rows = fs
    .readFileSync(path.join(fixture, 'presents.csv'), 'utf8')
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.split(',').map(Number))
    .filter(([time, dt]) => time >= start && time < end && dt > 0)
    .map(([, dt]) => dt)
    .sort((a, b) => a - b);
  assert(rows.length > 30, 'Insufficient D3D11 presents');
  const pct = (q) => +rows[Math.floor(rows.length * q)].toFixed(3);
  return {
    frames: rows.length,
    fps: +((1000 * rows.length) / rows.reduce((a, b) => a + b, 0)).toFixed(1),
    p95ms: pct(0.95),
    p99ms: pct(0.99),
  };
}
async function token(identity) {
  const at = new AccessToken('fixture', secret, { identity });
  at.addGrant({
    roomJoin: true,
    room: 'phase2',
    canSubscribe: true,
    canPublish: true,
  });
  return at.toJwt();
}
async function main() {
  try {
    const rows = await interoperability();
    observations.push({ frameCryptorInterop: rows });
  } catch (e) {
    failures.push('E2EE interoperability: ' + e.message);
  }
  const vite = await import(
    pathToFileURL(path.join(web, 'node_modules/vite/dist/node/index.js'))
  );
  const entry = path.join(fixture, 'index.html');
  fs.writeFileSync(
    entry,
    '<!doctype html><meta charset=utf-8><script src="./settings.js"></script><div id="root"></div><script type="module" src="/entry.jsx"></script>',
  );
  const modulePath = (name) => path.join(web, 'node_modules', name);
  await vite.build({
    root: fixture,
    configFile: false,
    base: './',
    cacheDir: path.join(fixture, 'vite-cache'),
    logLevel: 'error',
    resolve: {
      alias: {
        '/entry.jsx': path.join(__dirname, 'phase2-browser.jsx'),
        react: modulePath('react'),
        '@livekit/protocol': modulePath('@livekit/protocol'),
        'react-dom': modulePath('react-dom'),
        'livekit-client/e2ee-worker': modulePath(
          'livekit-client/dist/livekit-client.e2ee.worker.mjs',
        ),
        'livekit-client': modulePath('livekit-client'),
        'phase2-legacy-client': path.join(target, 'interop/node_modules/livekit-client/dist/livekit-client.esm.mjs'),
      },
    },
    build: { outDir: dist, chunkSizeWarningLimit: 6000 },
  });
  const exe = path.join(fixture, 'SyncStage3D.exe');
  fs.copyFileSync(path.join(target, 'release/SyncStage3D.exe'), exe);
  const port = 17980,
    url = 'http://127.0.0.1:' + port;
  assert(
    !(await fetch(url).then(
      () => true,
      () => false,
    )),
    'Fixture LiveKit port occupied',
  );
  const cfg = path.join(fixture, 'livekit.yaml');
  fs.writeFileSync(
    cfg,
    fs
      .readFileSync(
        path.join(root, 'data/media-regression/livekit.yaml'),
        'utf8',
      )
      .replace(
        'devkey: secret-for-local-regression-test-only',
        'fixture: ' + secret,
      )
      // node_ip maps every interface to the same address. Bind the fixture's
      // media sockets to loopback too, so Windows cannot select a VPN/LAN mux.
      .replace('enable_loopback_candidate: true', 'enable_loopback_candidate: true\n  ips:\n    includes: ["127.0.0.1/32"]'),
  );
  const sf = launch(path.join(root, 'bin/livekit-server.exe'), [
    '--config',
    cfg,
  ]);
  for (
    let i = 0;
    !(await fetch(url).then(
      (r) => r.ok,
      () => false,
    ));
    i++
  ) {
    assert(i < 60 && sf.exitCode === null, 'LiveKit startup');
    await wait(100);
  }
  const game = launch(path.join(bench, 'game.exe'), []);
  for (let i = 0; !fs.existsSync(path.join(fixture, 'presents.csv')); i++) {
    assert(i < 100 && game.exitCode === null, 'Game startup');
    await wait(100);
  }
  await wait(700);
  const start = Date.now();
  await wait(1300);
  const end = Date.now();
  await wait(600);
  results.push({ mode: 'game alone', ...summary(start, end) });
  console.log(results[0]);
  if (Math.abs(results[0].fps - 280) >= 1)
    failures.push('Phase 0 requires 280 game FPS; measured ' + results[0].fps);
  const clip = path.join(fixture, 'tone.mkv');
  const fakeMic = path.join(fixture, 'microphone.wav');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i',
    'aevalsrc=0.3*sin(2*PI*(350*t+8*sin(7*t)))*(0.6+0.4*sin(13*t)):s=48000:d=4', fakeMic], { windowsHide: true });
  execFileSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=500:sample_rate=48000',
      '-t',
      '2',
      '-c:v',
      'mpeg4',
      '-c:a',
      'pcm_s16le',
      clip,
    ],
    { windowsHide: true },
  );
  const tone = launch('ffplay', [
    '-loglevel',
    'error',
    '-window_title',
    'Phase 2 loopback tone',
    '-volume',
    '8',
    '-loop',
    '0',
    clip,
  ]);
  await wait(1200);
  assert(tone.exitCode === null, 'ffplay exited ' + tone.exitCode);
  const complete = Promise.withResolvers();
  const peerReady = Promise.withResolvers();
  const peerServer = new WebSocketServer({ server, path: '/' + cap + '/rpc' });
  const replies = new Map();
  let nextCall = 0;
  peerServer.on('connection', peer => {
    peerReady.resolve(peer);
    peer.on('message', message => {
      const { id, error, result } = JSON.parse(message);
      const reply = replies.get(id);
      if (reply) {
        replies.delete(id);
        if (error) reply.reject(Error(error));
        else reply.resolve(result);
      }
    });
    peer.on('close', (code) => { for (const p of replies.values()) p.reject(Error('Receiver disconnected (' + code + ')')); replies.clear(); });
  });
  const receiverRoot = '/' + cap + '/viewer/';
  let receiverSettings;
  let host;
  server.on('request', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'GET' && req.url.startsWith(receiverRoot)) {
      const name = req.url.slice(receiverRoot.length).split('?')[0] || 'index.html';
      if (name === 'settings.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(receiverSettings); return; }
      if (name === 'worker.js' || name === 'legacy-worker.js') {
        const worker = name === 'worker.js' ? shippedWorker()
          : path.join(target, 'interop/node_modules/livekit-client/dist/livekit-client.e2ee.worker.js');
        res.setHeader('Content-Type', 'text/javascript');
        fs.createReadStream(worker).on('error', () => res.destroy()).pipe(res);
        return;
      }
      if (name !== 'index.html' && !/^assets\/[\w.-]+$/.test(name)) { res.writeHead(404).end(); return; }
      const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
      res.setHeader('Content-Type', mime[path.extname(name)] || 'application/octet-stream');
      fs.createReadStream(path.join(dist, name)).on('error', () => res.destroy()).pipe(res);
      return;
    }
    if (req.method !== 'POST' || req.url !== '/' + cap) {
      res.writeHead(404).end();
      return;
    }
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { event, value } = JSON.parse(body);
      if (event === 'receiver') {
        const peer = await peerReady.promise;
        const id = ++nextCall, reply = Promise.withResolvers();
        replies.set(id, reply);
        peer.send(JSON.stringify({ id, ...value }));
        const timer = setTimeout(() => reply.reject(Error('Receiver timed out: ' + value.method)), 12000);
        try { res.end(JSON.stringify(await reply.promise ?? null)); }
        finally { clearTimeout(timer); replies.delete(id); }
        return;
      }
      console.log(event, value ?? '');
      if (event === 'log') observations.push(value);
      if (event === 'closeTone') tone.kill();
      if (event === 'startAudioReference') launch('ffplay', [
        '-loglevel', 'error', '-nodisp', '-vn', '-volume', '8', '-loop', '0', clip,
      ]);
      if (event === 'background') {
        // Minimize only the isolated host. Its real blur event must suspend the cinema renderer.
        execFileSync(
          'powershell',
          [
            '-NoProfile',
            '-Command',
            `Add-Type -Name UI -Namespace Bench -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hwnd,int cmd); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);'
             [Bench.UI]::ShowWindowAsync((Get-Process -Id ${host.pid}).MainWindowHandle,6)
             [Bench.UI]::SetForegroundWindow((Get-Process -Id ${game.pid}).MainWindowHandle)`,
          ],
          { windowsHide: true },
        );
      }
      if (event === 'sample') {
        await wait(600);
        const row = { ...value, ...summary(value.start, value.end) };
        results.push(row);
        console.log(JSON.stringify(row));
      }
      if (event === 'error') complete.reject(Error(value));
      if (event === 'done') complete.resolve();
      res.end('ok');
    } catch (e) {
      res.writeHead(500).end(String(e));
      complete.reject(e);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  receiverSettings = 'window.fixture=' + JSON.stringify({ url: url.replace('http','ws'),
    receiver: await token('subscriber'), key: passphrase, rpc: origin.replace('http','ws') + '/' + cap + '/rpc' });
  const viewerUrl = origin + receiverRoot + '?receiver';
  const receiverHost = receiverRuntime === 'WebView2' ? launch(path.join(target, 'release/examples/phase2-viewer.exe'), [viewerUrl], {
    WEBVIEW2_USER_DATA_FOLDER: path.join(fixture, 'viewer-profile'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--use-fake-device-for-media-stream --use-fake-ui-for-media-stream --use-file-for-fake-audio-capture="' + fakeMic + '"',
  }) : launch(require('../../electron/node_modules/electron'), [
    '--user-data-dir=' + path.join(fixture, 'viewer-profile'),
    path.join(__dirname,'phase2-receiver.cjs'), viewerUrl,
  ], { PHASE2_MICROPHONE: fakeMic });
  receiverHost.once('exit', code => complete.reject(Error('Independent LiveKit receiver exited ' + code)));
  fs.writeFileSync(
    path.join(dist, 'settings.js'),
    'window.fixture=' +
      JSON.stringify({
        report: 'http://127.0.0.1:' + server.address().port + '/' + cap,
        url: url.replace('http', 'ws'),
        sender: await token('bench'),
        key: passphrase,
      }),
  );
  host = launch(exe, [], {
    LOCALAPPDATA: fixture,
    APPDATA: fixture,
    TEMP: fixture,
    TMP: fixture,
    WEBVIEW2_USER_DATA_FOLDER: path.join(fixture, 'profile'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      '--use-fake-device-for-media-stream --use-fake-ui-for-media-stream --use-file-for-fake-audio-capture="' + fakeMic + '"',
  });
  host.once('exit', (code) => complete.reject(Error('Host exited ' + code)));
  const timer = setTimeout(
    () => complete.reject(Error('WebView2 capture test timed out')),
    125000,
  );
  try {
    await complete.promise;
  } finally {
    clearTimeout(timer);
  }
}
function evaluate() {
  // Section 3.4 sets a two-ms additional jitter threshold. Preserve all other differences for review.
  if (results[1]) console.log('Phase 0 comparison', {
    sameCodec: results[1].codec === baseline[1].capture.codec,
    p99IncrementMs: results[1].p99ms - results[0].p99ms,
    phase0IncrementMs: baseline[1].p99ms - baseline[0].p99ms,
    encodeDeltaMs: results[1].encodeMs - baseline[1].capture.encodeMs,
  });
  for (const row of results.slice(1)) {
    if (!(row.width === (row.source === 'screen' ? 2560 : 1920) &&
        row.height === (row.source === 'screen' ? 1440 : 1080)))
      failures.push(row.source + ' receiver resolution');
    if (!(row.senderWidth === row.width && row.senderHeight === row.height && row.senderFPS > 0))
      failures.push(row.source + ' live capture statistics gate');
    // An 8.5-second stats interval includes integer frame-count and scheduling jitter.
    if (!(Math.abs(row.receivedFPS - 60) <= 1))
      failures.push(row.source + ' expected 60 decoded FPS, measured ' + row.receivedFPS);
    if (row.codec === 'H265' && !(row.hardwareHevcEncoder && row.encoder === row.hardwareHevcEncoder))
      failures.push(row.source + ' hardware HEVC encoder gate');
    if (!(Number.isFinite(row.encodeMs) && row.paused && !row.attached && row.glClears === 0))
      failures.push(row.source + ' preview or encode statistics gate');
    for (const [track, audio] of Object.entries(row.audio)) {
      if (!(audio.packets > 0 && audio.energy > 0)) failures.push(row.source + ' missing simultaneous ' + track);
    }
  }
  for (const mode of ['window', 'system_no_self']) {
    const audio = observations.find((o) => o.mode === mode);
    if (!audio || !Number.isFinite(audio.ownToneDbRelative) || audio.ownToneDbRelative > -60)
      failures.push(mode + ' failed the -60 dB renderer isolation gate');
  }
  if (results[1]?.codec === 'H265' && results[1].encodeMs > baseline[1].capture.encodeMs)
    failures.push('H.265 encode time exceeds Phase 0');
  for (const row of results.slice(1)) {
    if (row.codec !== 'H265' || row.receiverCodec?.toLowerCase() !== 'video/h265')
      failures.push(`${row.source} ${row.encrypted ? 'E2EE' : 'clear'} requires H.265. Sender ${row.codec}, receiver ${row.receiverCodec}`);
    if (row.dropped != null && row.dropped !== 0) failures.push(row.source + ' dropped received RTP frames');
    if (row.p99ms - results[0].p99ms > 2)
      failures.push(row.source + ' additional game P99 exceeded 2 ms');
  }
  if (results.length !== 4 && !process.exitCode) failures.push('Missing capture measurement');
}
main()
  .catch((e) => {
    if (!failures.includes(e.message) && e.message !== failures.join('\n')) failures.push(e.message);
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    evaluate();
    if (failures.length) process.exitCode = 1;
    for (const child of children.reverse())
      if (child.exitCode === null) child.kill();
    server.close();
    const report = JSON.stringify(
        {
          baseline,
          runs: results,
          observations,
          failures,
          passed: !process.exitCode,
          receiverRuntime,
          livekitClient: require(
            path.join(web, 'node_modules/livekit-client/package.json'),
          ).version,
        },
        null,
        2,
      );
    fs.writeFileSync(path.join(target, 'phase2-' + (receiverRuntime === 'WebView2' ? 'webview2' : 'electron') + '-results.json'), report);
    await wait(600);
    if (
      path.dirname(fixture) === target &&
      path.basename(fixture).startsWith('phase2-')
    ) {
      try {
        fs.rmSync(fixture, {
          recursive: true,
          force: true,
          maxRetries: 4,
          retryDelay: 250,
        });
      } catch {
        console.warn('Profile in use', fixture);
      }
    }
  });
