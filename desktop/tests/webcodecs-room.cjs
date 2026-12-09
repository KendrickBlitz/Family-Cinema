// Run after the release host build. Each peer has a separate WebView2 profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { AccessToken } = require('../../server/node_modules/livekit-server-sdk');
const root = path.resolve(__dirname, '../..');
const work = fs.mkdtempSync(path.join(root, 'desktop/target/webcodecs-'));
const web = path.join(root, 'web/node_modules');
const children = [],
  sockets = [];
const secret = randomBytes(32).toString('hex');
const url = 'ws://127.0.0.1:17980';
function launch(exe, args = [], env = {}) {
  const proc = spawn(exe, args, {
    cwd: work,
    windowsHide: !['game.exe', 'SyncStage3D.exe', 'msedge.exe', 'chrome.exe'].includes(
      path.basename(exe)
    ),
    stdio: 'ignore',
    env: { ...process.env, ...env },
  });
  children.push(proc);
  return proc;
}
async function until(label, test, ms = 15000) {
  const end = Date.now() + ms;
  do {
    const value = await test();
    if (value) return value;
    await delay(100);
  } while (Date.now() < end);
  throw Error('Timed out waiting for ' + label);
}
async function connect(port) {
  const page = await until('debug target', async () => {
    const list = await fetch('http://127.0.0.1:' + port + '/json/list').then(
      (r) => r.json(),
      () => []
    );
    return list.find((p) => p.type === 'page' && p.url.startsWith('http://127.0.0.1:'));
  });
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  sockets.push(ws);
  await once(ws, 'open');
  let id = 0;
  const pending = new Map();
  const mediaProperties = {};
  ws.onmessage = (e) => {
    const r = JSON.parse(e.data),
      call = pending.get(r.id);
    if (r.method === 'Media.playerPropertiesChanged') {
      for (const { name, value } of r.params.properties)
        if (/videoDecoder/i.test(name)) mediaProperties[name] = value;
    }
    if (!call) return;
    pending.delete(r.id);
    const error = r.result?.exceptionDetails || r.error;
    if (error) call.reject(Error(error.exception?.description || error.text || error.message));
    else call.resolve(r.result.result?.value ?? r.result);
  };
  const send = async (method, params) => {
    const n = ++id,
      call = Promise.withResolvers();
    pending.set(n, call);
    ws.send(JSON.stringify({ id: n, method, params }));
    const timer = setTimeout(() => call.reject(Error('CDP timed out: ' + method)), 20000);
    try {
      return await call.promise;
    } finally {
      clearTimeout(timer);
      pending.delete(n);
    }
  };
  const run = (expression) =>
    send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  run.send = send;
  run.media = mediaProperties;
  await send('Media.enable', {});
  return run;
}
function windowState(pid, action = '') {
  const script = `
import ctypes as c, ctypes.wintypes as w, json
u = c.windll.user32
u.SetThreadDpiAwarenessContext(c.c_void_p(-4))
handles = []
@c.WINFUNCTYPE(w.BOOL,w.HWND,w.LPARAM)
def visit(hwnd, unused):
    p=w.DWORD(); u.GetWindowThreadProcessId(hwnd,c.byref(p))
    if p.value == ${pid} and u.IsWindowVisible(hwnd): handles.append(hwnd)
    return True
u.EnumWindows(visit,0)
def area(h):
    r=w.RECT(); u.GetWindowRect(h,c.byref(r)); return (r.right-r.left)*(r.bottom-r.top)
h=max(handles,key=area)
${action}
r=w.RECT(); u.GetWindowRect(h,c.byref(r))
print(json.dumps([u.GetWindowLongW(h,-16),r.left,r.top,r.right,r.bottom]))
`;
  return JSON.parse(execFileSync('python', ['-c', script], { encoding: 'utf8' }));
}
async function token(identity) {
  const t = new AccessToken('fixture', secret, { identity });
  t.addGrant({
    room: 'webcodecs-test',
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  });
  return t.toJwt();
}
async function main() {
  const vite = await import(pathToFileURL(path.join(web, 'vite/dist/node/index.js')));
  fs.writeFileSync(
    path.join(work, 'index.html'),
    '<meta charset=utf-8><style>*{box-sizing:border-box}body{margin:0}main{width:100vw;height:100vh}main>div{width:100%;height:100%}video{position:absolute;width:64px;height:36px;opacity:.002}</style><div id="root"></div><script type="module" src="/entry.jsx"></script>'
  );
  await vite.build({
    root: work,
    configFile: false,
    base: './',
    logLevel: 'error',
    resolve: {
      alias: {
        '/entry.jsx': path.join(__dirname, 'webcodecs-room.jsx'),
        react: path.join(web, 'react'),
        'react-dom': path.join(web, 'react-dom'),
        'livekit-client/e2ee-worker': path.join(
          web,
          'livekit-client/dist/livekit-client.e2ee.worker.mjs'
        ),
        'livekit-client': path.join(web, 'livekit-client'),
      },
    },
    build: { outDir: path.join(work, 'resources/web-dist') },
  });
  const cfg = path.join(work, 'livekit.yaml');
  fs.writeFileSync(
    cfg,
    'port: 17980\nbind_addresses: ["127.0.0.1"]\nrtc:\n  node_ip: 127.0.0.1\n  enable_loopback_candidate: true\n  ips:\n    includes: ["127.0.0.1/32"]\n  tcp_port: 17981\n  udp_port: 17982\nkeys:\n  fixture: ' +
      secret +
      '\n'
  );
  const sf = launch(path.join(root, 'bin/livekit-server.exe'), ['--config', cfg]);
  await until('test SFU', () =>
    fetch(url.replace('ws:', 'http:')).then(
      (r) => r.ok,
      () => false
    )
  );
  assert.equal(sf.exitCode, null);
  const exe = path.join(work, 'SyncStage3D.exe');
  fs.copyFileSync(
    process.env.SYNCSTAGE_FIXTURE_EXE || path.join(root, 'desktop/target/release/SyncStage3D.exe'),
    exe
  );
  const peers = [];
  for (const port of [19271, 19272]) {
    const profile = path.join(work, String(port));
    fs.mkdirSync(profile);
    const browser = port === 19272 && process.env.SYNCSTAGE_BROWSER_EXE;
    const proc = browser
      ? launch(browser, [
          '--user-data-dir=' + path.join(profile, 'profile'),
          '--no-first-run',
          '--use-fake-device-for-media-stream',
          '--use-fake-ui-for-media-stream',
          '--autoplay-policy=no-user-gesture-required',
          '--disable-backgrounding-occluded-windows',
          '--remote-debugging-port=' + port,
          '--new-window',
          await peers[0].run('location.origin'),
        ])
      : launch(exe, [], {
          APPDATA: profile,
          LOCALAPPDATA: profile,
          WEBVIEW2_USER_DATA_FOLDER: path.join(profile, 'profile'),
          WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
            '--mute-audio --use-fake-device-for-media-stream --use-fake-ui-for-media-stream --remote-debugging-port=' +
            port,
        });
    const run = await connect(port);
    await until('fixture page', () => run('!!window.bench'));
    peers.push({ run, proc });
  }
  const game = launch(path.join(root, 'data/game-share-bench/game.exe'));
  const [sender, viewer] = peers.map((p) => p.run);
  const probes = [];
  for (let i = 0; i < 3; i++) probes.push(await sender('syncstageDesktop.probeHardwareCodecs()'));
  console.log('Hardware probes', probes);
  assert(probes[0].hevc);
  assert(probes.every((p) => p.hevc === probes[0].hevc && p.av1 === probes[0].av1));
  const caps = await sender('bench.caps()');
  console.log('Capabilities', caps.h265, caps.av1);
  assert.equal(caps.h265.badge, '支持高能效编码');
  if (probes[0].av1) assert.equal(caps.av1.badge, '支持高能效编码');
  for (const codec of probes[0].av1 && caps.av1.webcodecsDecode ? ['h265', 'av1'] : ['h265']) {
    for (const encrypted of [false, true]) {
      const passphrase = encrypted ? randomBytes(18).toString('hex') : '';
      for (const [i, peer] of peers.entries()) {
        const opts = {
          url,
          passphrase,
          sender: i === 0,
          token: await token(i === 0 ? 'sender' : 'viewer'),
        };
        await peer.run('bench.join(' + JSON.stringify(opts) + ')');
        await until('connected', () => peer.run('bench.ready()'));
      }
      await Promise.all(peers.map((p) => p.run('bench.mic()')));
      const result = await sender('bench.start(' + JSON.stringify(codec) + ')');
      console.log('Capture', result, await sender('bench.errors()'));
      assert(result.ok && !result.notice);
      try {
        await until(
          'first decoded remote pictures',
          async () => (await viewer('bench.snapshot()')).revision > 10
        );
      } catch (e) {
        console.log(
          'Sender/receiver',
          await sender('bench.snapshot()'),
          await viewer('bench.snapshot()')
        );
        throw e;
      }
      if (!process.env.SYNCSTAGE_BROWSER_EXE && codec === 'h265' && encrypted) {
        windowState(peers[1].proc.pid, 'u.ShowWindow(h,3)');
        await delay(250);
      }
      const before = windowState(peers[1].proc.pid);
      windowState(peers[1].proc.pid, 'u.SetForegroundWindow(h)');
      await viewer.send('Page.bringToFront', {});
      await viewer(
        "document.addEventListener('click',()=>document.querySelector('main').requestFullscreen(),{once:true})"
      );
      for (const type of ['mousePressed', 'mouseReleased']) {
        await viewer.send('Input.dispatchMouseEvent', {
          type,
          x: 10,
          y: 10,
          button: 'left',
          clickCount: 1,
        });
      }
      await until('native borderless', () => !(windowState(peers[1].proc.pid)[0] & 0x00c00000));
      const covered = await sender('bench.snapshot()');
      await delay(350);
      const coveredNow = await sender('bench.snapshot()');
      assert(
        coveredNow.revision > covered.revision &&
          coveredNow.glFrames > covered.glFrames &&
          !coveredNow.paused,
        'Local preview stopped while covered'
      );
      const coveredPixel = await sender('bench.stagePixel()');
      assert(Math.max(...coveredPixel.slice(0,3)) > 20, 'Covered sender rendered a black theater screen');
      const fsInfo = await viewer(
        '[document.fullscreenElement.contains(document.querySelector("video")),innerWidth,innerHeight,screen.width,screen.height]'
      );
      assert(fsInfo[0]);
      if (process.env.SYNCSTAGE_BROWSER_EXE) {
        // A standalone browser can reserve part of its fullscreen client area for its own UI.
        const [, x, y, right, bottom] = windowState(peers[1].proc.pid);
        const [, sx, sy, sr, sb] = windowState(peers[0].proc.pid);
        assert(
          x <= sx && y <= sy && right >= sr && bottom >= sb,
          'Fullscreen browser does not cover sender: ' +
            JSON.stringify({ x, y, right, bottom, sx, sy, sr, sb })
        );
      } else {
        assert.deepEqual(fsInfo.slice(1, 3), fsInfo.slice(3));
      }
      const pixel = await viewer('bench.stagePixel()');
      assert(Math.max(...pixel.slice(0, 3)) > 20, JSON.stringify(pixel));
      await viewer('document.exitFullscreen()');
      await until(
        'restored placement',
        () => JSON.stringify(windowState(peers[1].proc.pid)) === JSON.stringify(before)
      );
      const prevPli = (await sender('bench.snapshot()')).pli;
      await viewer('bench.drop()');
      await until('loss recovery request', async () => (await sender('bench.snapshot()')).pli > prevPli);
      await delay(1000);
      const initialAudio = await viewer('bench.audio()');
      const a = await viewer('bench.snapshot()');
      await delay(5000);
      const b = await viewer('bench.snapshot()'),
        local = await sender('bench.snapshot()');
      const fps = (1000 * (b.revision - a.revision)) / (b.time - a.time);
      const audio = await viewer('bench.audio()');
      assert(
        audio.microphone > initialAudio.microphone &&
          audio.screen_share_audio > initialAudio.screen_share_audio,
        JSON.stringify(audio)
      );
      assert((await sender('bench.audio()')).microphone > 0);
      console.log(
        JSON.stringify(
          {
            codec,
            encrypted,
            decoder: viewer.media,
            audio,
            width: b.width,
            height: b.height,
            decodedFps: +fps.toFixed(2),
            encoder: local.stats,
            centerPixel: pixel,
          coveredSenderPixel: coveredPixel,
            localFrames: local.revision,
            recovered: b.dropped,
          },
          null,
          2
        )
      );
      assert.equal(local.stats.codec, codec.toUpperCase());
      assert(local.stats.encodeMs > 0);
      assert.equal(b.width, 1920);
      assert.equal(b.height, 1080);
      assert(fps >= 55, 'Decoded FPS ' + fps);
      assert(local.revision > 100 && b.pixels.some((v, i) => v > 20 && Math.abs(v - a.pixels[i]) > 10));
      assert(
        (encrypted ? b.encryptedPackets - a.encryptedPackets : b.clearPackets - a.clearPackets) > 0
      );
      assert.equal(
        encrypted ? b.clearPackets - a.clearPackets : b.encryptedPackets - a.encryptedPackets,
        0
      );
      if (codec === 'h265' && !encrypted) {
        windowState(peers[0].proc.pid, 'u.ShowWindow(h,6)');
        await until('WM_SIZE minimize', async () => (await sender('bench.snapshot()')).paused);
        windowState(peers[0].proc.pid, 'u.ShowWindow(h,9)');
        await until('WM_SIZE restore', async () => !(await sender('bench.snapshot()')).paused);
        for (const [width,height] of [[1024,768],[1920,1080]]) {
          windowState(game.pid,'u.SetWindowPos(h,0,0,0,'+width+','+height+',0x16)');
          await until('resized WebCodecs picture', async () => {
            const frame = await viewer('bench.snapshot()');
            return frame.width === width && frame.height === height;
          });
        }
      }
      if (codec === 'h265' && encrypted) {
        const opts = { url, passphrase, sender: false, token: await token('viewer') };
        await viewer('bench.join('+JSON.stringify(opts)+')');
        await until('late join keyframe',async()=>{
          const pic = await viewer('bench.snapshot()');
          return pic.revision > 10 && pic.width === 1920;
        });
      }
      await sender('bench.stop()');
      await until('remote decoder teardown', async () => !(await viewer('bench.snapshot()')).revision);
      assert(peers.every((p) => p.proc.exitCode === null));
    }
  }
  for (const codec of ['h264', 'vp9']) {
    const result = await sender('bench.start(' + JSON.stringify(codec) + ')');
    assert(result.ok && !result.notice, JSON.stringify(result));
    const actual = await until(codec + ' RTP playback', async () => {
      const v = await viewer('bench.video()');
      return (
        v.width === 1920 &&
        v.height === 1080 &&
        v.frames > 10 &&
        v.codec?.toLowerCase() === 'video/' + codec &&
        v
      );
    });
    console.log('WebRTC', codec, actual);
    await sender('bench.stop()');
  }
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const s of sockets) s.close();
    for (const p of children.reverse()) if (p.exitCode === null) p.kill();
    await delay(700);
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  });
