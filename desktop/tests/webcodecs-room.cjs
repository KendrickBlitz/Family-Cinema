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
const power=process.argv.includes('--power');
const ui=process.argv.includes('--ui15');
const hotspot=process.argv.includes('--sec4');
const security=hotspot || process.argv.includes('--sec');
const qa=power || ui || security || process.argv.includes('--qa1');
if(qa)assert(process.env.SYNCSTAGE_FIXTURE_EXE,'Set SYNCSTAGE_FIXTURE_EXE to a packaged player');
const root = path.resolve(__dirname, '../..');
const work = fs.mkdtempSync(path.join(root, 'desktop/target/webcodecs-'));
const web = path.join(root, 'web/node_modules');
const children = [],
  sockets = [];
// An isolated listener for the receiving peer's signaling only. WebRTC media
// still goes directly to the local SFU and never leaves this machine.
let signal;
async function signalingLink(){
  const net=require('node:net');
  const connections=new Set();
  let blocked=false;
  const proxy=net.createServer(peer=>{
    if(blocked)return peer.destroy();
    const upstream=net.connect(17980,'127.0.0.1');
    for(const [a,b] of [[peer,upstream],[upstream,peer]]){
      connections.add(a);
      a.on('error',()=>a.destroy()).on('close',()=>{connections.delete(a);b.destroy()});
      a.pipe(b);
    }
  }).listen(0,'127.0.0.1');
  await once(proxy,'listening');
  const drop=()=>{blocked=true;for(const stream of connections)stream.destroy()};
  return {url:'ws://127.0.0.1:'+proxy.address().port,close(){drop();proxy.close()},
    async interrupt(){assert(connections.size>=2);drop();await delay(2000);blocked=false}};
}

const secret = randomBytes(32).toString('hex');
const url = 'ws://127.0.0.1:17980';
function launch(exe, args = [], env = {}) {
  const proc = spawn(exe, args, {
    cwd: work,
    windowsHide: qa || !['game.exe', 'SyncStage3D.exe', 'msedge.exe', 'chrome.exe'].includes(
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
    if p.value == ${pid}:
        name=c.create_unicode_buffer(128)
        u.GetClassNameW(hwnd,name,128)
        if u.IsWindowVisible(hwnd) or name.value == 'SyncStage3D.WebView2': handles.append(hwnd)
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
// Only the foreground-window coverage sensor is stubbed in this test. The
// minimize event, receiver, audience timer, encoder and renderer are real.
async function checkPower(peers) {
  const [sender,viewer]=peers.map(p=>p.run);
  const state=peer=>peer('bench.power()');
  const picture=async(peer,label)=>{
    const start=(await state(peer)).submitted;
    await until(label,async()=>(await state(peer)).submitted>start+3,5500);
  };
  const audio=async()=>{
    const a=await viewer('bench.audio()');
    await delay(700);
    const b=await viewer('bench.audio()');
    assert(b.microphone>a.microphone && b.screen_share_audio>a.screen_share_audio,'Background audio stalled');
  };
  const wake=async(label)=>{
    const start=Date.now();
    await until('viewer restored',async()=>!(await state(viewer)).background&&(await state(viewer)).mode==='video');
    await until('sender resumed',async()=>!(await state(sender)).standby);
    await picture(viewer,'remote picture after '+label);
    const elapsed=Date.now()-start;
    await audio();
    assert.deepEqual((await viewer('bench.output()')).map(x=>x.kind).sort(),['screen','voice']);
    console.log('Power restored',label,elapsed,'ms to resumed frame submissions');
  };
  try {
    await viewer('bench.covered=true');
    await delay(850);
    await viewer('bench.covered=false');
    await delay(1200);
    assert.equal((await state(viewer)).pauses,0);
    await sender('bench.covered=true');
    await until('sender preview asleep',async()=>(await state(sender)).preview);
    await picture(viewer,'capture while publisher covered');
    assert.equal((await state(sender)).standby,false);
    await sender('bench.covered=false');
    await until('sender preview restored',async()=>!(await state(sender)).preview);
    await picture(sender,'local preview after cover');
    console.log('Power sender preview restored, remote capture continued');
    await viewer('bench.covered=true');
    await until('audio only',async()=>(await state(viewer)).mode==='audio');
    const t=Date.now();
    await audio();
    assert.equal((await state(sender)).standby,false);
    await until('unwatched encoder standby',async()=>(await state(sender)).standby,8500);
    const elapsed=Date.now()-t;
    assert(elapsed>=4650);
    const before=await state(viewer);
    await audio();
    assert.equal((await state(viewer)).submitted,before.submitted);
    console.log('Power encoder standby',elapsed,'ms, audio alive');
    await viewer('bench.covered=false');
    await wake('cover');
    const id=peers[1].proc.pid;
    windowState(id,'u.SetWindowPos(h,0,-29000,-29000,0,0,0x15);u.ShowWindow(h,7);assert u.IsIconic(h)');
    await until('native minimize',async()=>(await state(viewer)).mode==='audio',6500);
    await audio();
    windowState(id,'u.ShowWindow(h,4);assert not u.IsIconic(h)');
    await wake('minimize');
    await viewer("bench.choose('audio');bench.covered=true");
    await until('manual audio background',async()=>(await state(viewer)).background);
    await viewer('bench.covered=false');
    await until('manual audio foreground',async()=>!(await state(viewer)).background);
    assert.equal((await state(viewer)).mode,'audio');
    await viewer("bench.choose('video')");
    await wake('manual opt-in');
    await viewer('bench.preferences({resume:false});bench.covered=true');
    await until('suspend with auto resume disabled',async()=>(await state(viewer)).mode==='audio');
    await delay(300);
    await viewer('bench.covered=false');
    await until('return without auto resume',async()=>!(await state(viewer)).background);
    assert.equal((await state(viewer)).mode,'audio');
    await viewer("bench.preferences({resume:true});bench.choose('video')");
    await wake('auto resume disabled, explicit restart');
    await viewer("bench.choose('off');bench.covered=true");
    await until('manual stop background',async()=>(await state(viewer)).background);
    await viewer('bench.covered=false');
    await until('manual stop foreground',async()=>!(await state(viewer)).background);
    assert.equal((await state(viewer)).mode,'off');
    console.log('Power manual stop preserved');
  } catch(e) {
    console.log('Power failure',JSON.stringify([await state(sender),await state(viewer)]));
    throw e;
  }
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
    esbuild:ui?{jsx:'automatic'}:undefined,
    define:{'import.meta.env.RECEIVER_LAB':JSON.stringify(ui)},
    plugins:qa?[{name:'qa-screen-submissions',enforce:'pre',transform(code,id){
      if(ui&&/\/(ScreenSharePanel|CaptureSourcePicker)\.tsx$/.test(id))
        return code.replaceAll('window.syncstageDesktop','window.fixtureCatalog');
      if(power && id.endsWith('/useScreenWatching.ts')){
        const sensor='await window.syncstageDesktop?.getWindowCovered?.().catch(() => false)';
        assert(code.includes(sensor)&&code.includes('document.hasFocus()'));
        return code.replace('document.hasFocus()', 'false').replace(sensor, 'window.bench.covered');
      }
      if(id.endsWith('/voiceOutput.ts'))return code.replace('element.srcObject = destination.stream;', "element.dataset.qaAudio='voice';element.srcObject = destination.stream;");
      if(id.endsWith('/cinemaAudioEngine.ts'))return code.replace('el.srcObject = dest.stream;', "el.dataset.qaAudio='screen';el.srcObject = dest.stream;");
      if(!id.endsWith('/Theater3DStage.tsx'))return;
      const end='    };\n\n    // Submit the other viewing directions';
      const source=code.replaceAll('\r','');
      assert(source.includes(end),'Review stage instrumentation after renderer changes');
      const direct="hdrTrace.room='直绘';";
      assert(source.includes(direct));
      const probe='if(litScreen&&surface)window.bench?.submitted(renderer.getContext(),surface.revision);';
      return source.replace(direct,probe+direct).replace(end,probe+end);
    }}]:[],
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
  if(ui){
    const dir=path.join(work,'resources/web-dist');
    const asset=fs.readFileSync(path.join(root,'web/dist/index.html'),'utf8').match(/href="\.\/(assets\/index-[\w-]+\.css)"/);
    assert(asset,'Run the web build first');
    fs.copyFileSync(path.join(root,'web/dist',asset[1]),path.join(dir,'player.css'));
    const entry=path.join(dir,'index.html');
    fs.writeFileSync(entry,fs.readFileSync(entry,'utf8').replace('<style>','<link rel="stylesheet" href="./player.css"><style>'));
  }
  const cfg = path.join(work, 'livekit.yaml');
  fs.writeFileSync(
    cfg,
    'port: 17980\nbind_addresses: ["127.0.0.1"]\nrtc:\n  node_ip: 127.0.0.1\n  enable_loopback_candidate: true\n  ips:\n    includes: ["127.0.0.1/32"]\n  tcp_port: 17981\n  udp_port: 17982\nkeys:\n  fixture: ' +
      secret +
      '\n'
  );
  const server=qa ? path.join(path.dirname(process.env.SYNCSTAGE_FIXTURE_EXE),'resources/bin/livekit-server.exe') : path.join(root,'bin/livekit-server.exe');
  const sf = launch(server, ['--config', cfg]);
  await until('test SFU', () =>
    fetch(url.replace('ws:', 'http:')).then(
      (r) => r.ok,
      () => false
    )
  );
  assert.equal(sf.exitCode, null);
  if(qa)signal=await signalingLink();
  const exe = path.join(work, 'SyncStage3D.exe');
  fs.copyFileSync(
    hotspot ? path.join(root,'desktop/target/debug/SyncStage3D.exe') :
      process.env.SYNCSTAGE_FIXTURE_EXE || path.join(root, 'desktop/target/release/SyncStage3D.exe'),
    exe
  );
  const peers = [];
  for (const port of [19271, 19272]) {
    const profile = path.join(work, String(port));
    fs.mkdirSync(profile);
    const browser = !qa && port === 19272 && process.env.SYNCSTAGE_BROWSER_EXE;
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
            '--disable-background-networking --disable-backgrounding-occluded-windows --mute-audio --use-fake-device-for-media-stream --use-fake-ui-for-media-stream --remote-debugging-port=' +
            port,
        });
    const run = await connect(port);
    await until('fixture page', () => run('!!window.bench'));
    // Transport throughput needs a stable window policy. Exercise the normal
    // coverage setting separately with --power, without disabling standby.
    if(ui)await run("window.uiErrors=[];window.addEventListener('error',e=>uiErrors.push(e.message));window.addEventListener('unhandledrejection',e=>uiErrors.push(String(e.reason)));true");
    if(qa&&!power)await run("bench.preferences({background:'minimized'})");
    peers.push({ run, proc });
  }
  const game = launch(path.join(root, 'data/game-share-bench/game.exe'));
  const [sender, viewer] = peers.map((p) => p.run);
  if(security){
    const join=async(peer,passphrase,required=true)=>{
      const senderSide=peer===sender;
      const opts={url:senderSide?signal.url:url,passphrase,required,sender:senderSide,
        token:await token(senderSide?'sender':'viewer')};
      await peer('bench.join('+JSON.stringify(opts)+')');
    };
    // Only notify this test window. Never synthesize a global keystroke.
    const stop=hotspot?()=>windowState(peers[0].proc.pid,'assert u.PostMessageW(h,0x0312,0x5345,0)'):undefined;
    return require('./media-privacy.cjs')({sender,viewer,join,until,signal,stop});
  }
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
          url:i===1&&signal?signal.url:url,
          passphrase,
          sender: i === 0,
          token: await token(i === 0 ? 'sender' : 'viewer'),
        };
        await peer.run('bench.join(' + JSON.stringify(opts) + ')');
        await until('connected', () => peer.run(ui?"(()=>{if(uiErrors.length)throw Error(uiErrors[0]);return !!window.lab&&bench.ready()})()":'bench.ready()'));
      }
      await Promise.all(peers.map((p) => p.run('bench.mic()')));
      if(qa){
        await until('remote mic',async()=>(await viewer('bench.audio()')).microphone>0);
        const clocks=[];
        for(const spatial of [false,true,false]){
          await viewer('bench.spatial('+spatial+')');
          await delay(400);
          const outputs=await viewer('bench.output()');
          assert.equal(outputs.length,1,'Expected a single remote voice output');
          assert.equal(outputs[0].tracks,1);
          assert.equal(outputs[0].kind,'voice');
          clocks.push(outputs[0].time);
        }
        assert(clocks[1]>clocks[0]&&clocks[2]>clocks[1]);
        console.log('Voice single output, monotonic clock',clocks);
      }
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
          'Sender/receiver',await viewer('bench.watchState()'),
          await sender('bench.snapshot()'),
          await viewer('bench.snapshot()')
        );
        throw e;
      }
      let pixel,coveredPixel;
      if(qa){
        console.log('Stage state',await viewer('(()=>{const v=bench.snapshot();return [v.glFrames,v.submitted,v.revision,Math.max(...v.pixels),bench.errors().slice(0,3)]})()'));
        pixel=await until('non-black drawn frame',async()=>{
          const sample=await viewer('bench.drawPixel()');
          return Math.max(...sample.slice(0,3))>20&&sample;
        });
      }else{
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
        coveredPixel = await sender('bench.stagePixel()');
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
        pixel = await viewer('bench.stagePixel()');
        assert(Math.max(...pixel.slice(0, 3)) > 20, JSON.stringify(pixel));
        await viewer('document.exitFullscreen()');
        await until(
          'restored placement',
          () => JSON.stringify(windowState(peers[1].proc.pid)) === JSON.stringify(before)
        );
      }
      if(ui){
        await require('./receiver-lab.cjs')(sender,viewer,until);
        await sender('bench.stop()');
        return;
      }
      if(power){
        await checkPower(peers);
        await sender('bench.stop()');
        return;
      }
      const prevPli = (await sender('bench.snapshot()')).pli;
      const beforeLoss=await viewer('bench.snapshot()');
      const lostAt=Date.now();
      await viewer('bench.drop()');
      await until('loss recovery request', async () => (await sender('bench.snapshot()')).pli > prevPli);
      await until('picture recovery',async()=>{
        const now=await viewer('bench.snapshot()');
        return now.dropped===beforeLoss.dropped+1&&now.revision>beforeLoss.revision+2;
      });
      const recoveryMs=Date.now()-lostAt;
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
            stageFps: qa ? +(1000*(b.submitted-a.submitted)/(b.time-a.time)).toFixed(2) : undefined,
            screenAudioPackets: audio.screen_share_audio-initialAudio.screen_share_audio,
            voicePackets: audio.microphone-initialAudio.microphone,
            encoder: local.stats,
            centerPixel: pixel,
          coveredSenderPixel: coveredPixel,
            localFrames: local.revision,
            recoveryMs,
          },
          null,
          2
        )
      );
      assert.equal(local.stats.codec, codec.toUpperCase());
      assert(local.stats.encodeMs > 0);
      assert.equal(b.width, 1920);
      assert.equal(b.height, 1080);
      if(qa)assert(1000*(b.submitted-a.submitted)/(b.time-a.time)>=55,'Stage submissions below 55 fps');
      assert(fps >= 55, 'Decoded FPS ' + fps);
      assert(local.revision > 100 && b.pixels.some((v, i) => v > 20 && Math.abs(v - a.pixels[i]) > 10));
      assert(
        (encrypted ? b.encryptedPackets - a.encryptedPackets : b.clearPackets - a.clearPackets) > 0
      );
      assert.equal(
        encrypted ? b.clearPackets - a.clearPackets : b.encryptedPackets - a.encryptedPackets,
        0
      );
      if (codec === 'h265' && !encrypted && !qa) {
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
        if(signal){
          const old=await viewer('bench.reconnects()');
          await signal.interrupt();
          const start=Date.now();
          await until('media signaling recovery',()=>viewer('bench.reconnects()>'+old+' && bench.ready()'),20000);
          const elapsed=Date.now()-start;
          const info=await viewer('bench.snapshot()'), audio=await viewer('bench.audio()');
          await delay(900);
          const received=await viewer('bench.snapshot()'), more=await viewer('bench.audio()');
          assert(received.submitted>info.submitted&&received.revision>info.revision);
          assert(more.microphone>audio.microphone&&more.screen_share_audio>audio.screen_share_audio);
          const channels=(await viewer('bench.output()')).map(x=>x.kind).sort();
          assert.deepEqual(channels,['screen','voice']);
          console.log('Recovered media after 2s signaling loss, ms',elapsed,channels);
        }
        const opts = { url:signal?.url??url, passphrase, sender: false, token: await token('viewer') };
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
    signal?.close();
    for (const s of sockets) s.close();
    for (const p of children.reverse()) if (p.exitCode === null) p.kill();
    await delay(700);
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  });
