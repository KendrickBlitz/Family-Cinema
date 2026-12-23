// Run after scripts/build-desktop-win.ps1. Uses the package in place and a fresh WebView2 profile.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const data = path.resolve(__dirname, '../../data');
const packagePath = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const bundle = packagePath ? path.resolve(packagePath) : path.join(data, 'desktop-release/webview2-unpacked/SyncStage3D');
const executable = path.join(bundle, 'SyncStage3D.exe');
const resources = path.join(bundle, 'resources');
const soundsDir = path.join(resources, 'assets/builtin-sounds');
const livekitExecutable = path.join(resources, 'bin/livekit-server.exe');

function powershell(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " + script,
  ], { encoding: 'utf8', windowsHide: true, timeout: 10000 }).trim();
}

function livekitProcesses() {
  const output = powershell(`
    Get-CimInstance -ClassName Win32_Process -Filter "Name = 'livekit-server.exe'" |
      Select-Object ProcessId, ParentProcessId, ExecutablePath | ConvertTo-Json -Compress
  `);
  return [].concat(JSON.parse(output || '[]'));
}

function closeDesktop(pid) {
  // Target this instance's WebView2 host window by class and owning process.
  return powershell(`
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class PhaseFourWindow {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindow(string className, string title);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    public static bool Close(uint expectedPid) {
        const uint WM_CLOSE = 0x0010;
        IntPtr window = FindWindow("SyncStage3D.WebView2", null);
        uint pid;
        return window != IntPtr.Zero && GetWindowThreadProcessId(window, out pid) != 0 && pid == expectedPid
            && PostMessage(window, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
    }
}
'@
[PhaseFourWindow]::Close(${pid})
`) === 'True';
}

async function freeTcpPort(host, port = 0) {
  const server = net.createServer().listen({ host, port, exclusive: true });
  await once(server, 'listening');
  const result = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return result;
}

async function until(label, check, timeout = 20000) {
  const end = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await delay(125);
  } while (Date.now() < end);
  throw new Error('Timed out waiting for ' + label);
}

function request(url, options) {
  return fetch(url, { signal: AbortSignal.timeout(3000), ...options });
}

async function getOk(url, options) {
  const response = await request(url, options);
  assert.equal(response.status, 200, url);
  return response;
}

async function evaluate(socket, id, expression) {
  const signal = AbortSignal.timeout(12000);
  socket.send(JSON.stringify({
    id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true },
  }));
  while (true) {
    const [event] = await once(socket, 'message', { signal });
    const reply = JSON.parse(event.data);
    if (reply.id !== id) continue;
    if (reply.error) throw new Error(reply.error.message);
    if (reply.result.exceptionDetails) {
      const { exception, text } = reply.result.exceptionDetails;
      throw new Error(exception?.description || text);
    }
    return reply.result.result.value;
  }
}

async function checkBundle(child, work, debuggerPort, serverPort, existing) {
  let launchError;
  child.on('error', error => { launchError = error; });
  const originFile = path.join(work, 'SyncStage3D/ui-origin.txt');
  const getTarget = async () => {
    if (launchError) throw launchError;
    assert.equal(child.exitCode, null, 'Packaged desktop exited during startup');
    const origin = await fs.readFile(originFile, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!origin) return;
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const targets = await request('http://127.0.0.1:' + debuggerPort + '/json/list')
      .then(response => response.ok ? response.json() : [], () => []);
    const target = targets.find(page => page.type === 'page' && page.url === origin + '/?v=5.3.0');
    if (target?.webSocketDebuggerUrl) return { origin, websocket: target.webSocketDebuggerUrl };
  };
  const target = await until('packaged WebView2 page', getTarget);
  const index = await getOk(target.origin + '/');
  assert.deepEqual(Buffer.from(await index.arrayBuffer()), await fs.readFile(path.join(resources, 'web-dist/index.html')));

  const hostPassword = randomBytes(16).toString('hex');
  const socket = new WebSocket(target.websocket);
  let started;
  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
    let id = 0;
    await until('Vite app to render and register its desktop bridge', () =>
      evaluate(socket, ++id, `
        document.readyState === 'complete' && document.querySelector('#root')?.childElementCount > 0 &&
          window.syncstageDesktop?.isDesktop === true &&
          typeof window.syncstageDesktop.startLocalServer === 'function'
      `)
    );
    console.log('WebView2 rendered the UI from adjacent resources/web-dist');
    started = await evaluate(socket, ++id, `window.syncstageDesktop.startLocalServer(${JSON.stringify({
      port: serverPort, hostPassword, deployMode: 'home_hybrid', publicMode: false,
    })})`);
  } finally {
    socket.close();
  }

  assert.equal(started?.running && started.livekitRunning && !started.external, true, JSON.stringify(started));
  const origin = 'http://127.0.0.1:' + serverPort;
  assert.equal(started.localUrl, origin);
  const livekit = livekitProcesses();
  if (existing.length) {
    assert.deepEqual(livekit.map(p => p.ProcessId).sort(), existing);
    console.log('Packaged host started its embedded server alongside the existing LiveKit instance');
  } else {
    assert.equal(livekit.length, 1, 'Expected one packaged LiveKit process');
    assert.equal(livekit[0].ParentProcessId, child.pid);
    assert.equal(livekit[0].ExecutablePath?.toLowerCase(), livekitExecutable.toLowerCase());
    console.log('startLocalServer started the embedded Rust server and adjacent LiveKit');
  }

  const health = await (await getOk(origin + '/api/health')).json();
  assert.equal(health.status, 'ok');
  assert.equal(health.service, 'SyncStage-3D');
  const { token } = await (await getOk(origin + '/api/auth/host', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SyncStage-Version': '5.3.0' },
    body: JSON.stringify({ nickname: 'Packaging smoke test', hostPassword }),
  })).json();
  assert.ok(token, 'Host authentication did not return a token');
  const { sounds } = await (await getOk(origin + '/api/sounds', {
    headers: { Authorization: 'Bearer ' + token },
  })).json();
  assert.equal(sounds.length, 12);
  assert.ok(sounds.every(sound => sound.builtin === true && sound.encrypted === false));
  const starters = (await fs.readdir(soundsDir))
    .filter(name => /^builtin_.+\.mp3$/.test(name))
    .map(name => path.basename(name, '.mp3'));
  assert.deepEqual(sounds.map(sound => sound.id).sort(), starters.sort());
  const airhorn = sounds.find(sound => sound.id === 'builtin_airhorn');
  assert.equal(airhorn?.url, '/uploads/sounds/builtin_airhorn.mp3');
  const audio = await getOk(origin + airhorn.url);
  assert.match(audio.headers.get('content-type') || '', /^audio\/mpeg\b/);
  assert.deepEqual(Buffer.from(await audio.arrayBuffer()), await fs.readFile(path.join(soundsDir, 'builtin_airhorn.mp3')));
  console.log('/api/health returned ok, and /api/sounds listed 12 builtin starter sounds and served the packaged airhorn');

  assert.ok(closeDesktop(child.pid), 'Could not send WM_CLOSE to the packaged desktop window');
  assert.deepEqual(await once(child, 'exit', { signal: AbortSignal.timeout(15000) }),
    [0, null], 'Packaged desktop did not exit cleanly');
  await assert.rejects(() => request(origin + '/api/health'), error => error.cause?.code === 'ECONNREFUSED');
  await until('no extra LiveKit processes', () => JSON.stringify(livekitProcesses().map(p => p.ProcessId).sort()) === JSON.stringify(existing));
  console.log('Clean shutdown closed the embedded server and left 0 orphan livekit-server.exe processes');
}

async function main() {
  await fs.access(executable);
  await fs.access(livekitExecutable);
  const existing = livekitProcesses().map(p => p.ProcessId).sort();
  if (process.argv.includes('--existing-livekit')) {
    assert(existing.length && (await request('http://127.0.0.1:7880/')).ok, 'Expected an existing LiveKit service');
  } else {
    assert.equal(existing.length, 0, 'The smoke test needs a fresh LiveKit instance');
    await freeTcpPort('0.0.0.0', 7880);
  }
  const [debuggerPort, serverPort] = await Promise.all([freeTcpPort('127.0.0.1'), freeTcpPort('0.0.0.0')]);
  const work = await fs.mkdtemp(path.join(data, 'phase4-package-'));
  const overrides = new Set(['BUILTIN_SOUNDS_DIR', 'YTDLP_PATH', 'CLOUD_FORCE_E2EE']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !overrides.has(key.toUpperCase()) && !key.toUpperCase().startsWith('WEBVIEW2_')
  ));
  const child = spawn(executable, [], {
    cwd: work,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...env, APPDATA: work, LOCALAPPDATA: work, TEMP: work, TMP: work,
      WEBVIEW2_USER_DATA_FOLDER: path.join(work, 'profile'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--mute-audio --remote-debugging-port=' + debuggerPort,
    },
  });
  try {
    await checkBundle(child, work, debuggerPort, serverPort, existing);
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit', { signal: AbortSignal.timeout(5000) });
      child.kill();
      await exit;
    }
    await fs.rm(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
  console.log('Phase 4 packaged smoke test passed');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
