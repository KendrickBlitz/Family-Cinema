// Loaded only by the isolated Windows integration fixture.
(() => {
  const f = window.fixture;
  if (f.lkPort !== 7880) {
    const OriginalSocket = window.WebSocket;
    window.WebSocket = class extends OriginalSocket {
      constructor(url, protocols) {
        const endpoint = new URL(url, location.href);
        if (endpoint.hostname === '127.0.0.1' && endpoint.port === '7880') endpoint.port = String(f.lkPort);
        super(endpoint, protocols);
      }
    };
  }
  const key = 'phase-one-test-key';
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const report = (kind, text) =>
    fetch(f.report + '?' + new URLSearchParams({ [kind]: text }));
  const log = (text) => report('log', text);
  const check = (condition, message) => {
    if (!condition) throw Error(message);
  };
  const until = async (fn, name, ms = 14000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const value = fn();
      if (value) return value;
      await sleep(80);
    }
    throw Error('Timed out: ' + name);
  };
  const button = (text) =>
    [...document.querySelectorAll('button')].find((b) =>
      b.textContent.includes(text)
    );
  const input = (text) =>
    [...document.querySelectorAll('input')].find((e) =>
      e.placeholder.includes(text)
    );
  function fill(el, value) {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value'
    ).set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  localStorage.setItem('syncstage_url_lan', f.room);
  localStorage.setItem('syncstage_active_slot', 'lan');
  let chatPacket, mediaPacket;
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (value) {
    if (typeof value === 'string' && value.startsWith('42[')) {
      const [event, data] = JSON.parse(value.slice(2));
      if (event === 'chat:send') chatPacket = data;
      if (event === 'room:set_stream') mediaPacket = data;
    }
    return send.call(this, value);
  };

  // Exercise publication and RNNoise without accessing any physical microphone.
  function tone() {
    const ctx = new AudioContext({ sampleRate: 48000 });
    const source = ctx.createOscillator(),
      gain = ctx.createGain(),
      dest = ctx.createMediaStreamDestination();
    gain.gain.value = 0.12;
    source.connect(gain).connect(dest);
    source.start();
    ctx.resume();
    return dest.stream;
  }
  navigator.mediaDevices.getUserMedia = async () => tone();
  const played = new Set();
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    played.add(this);
    return play.call(this);
  };

  async function relay() {
    const api = window.syncstageDesktop;
    check(isSecureContext && api?.isDesktop, 'Secure desktop bridge missing');
    const methods = [
      'setRefererRule', 'listCaptureSources', 'prepareCapture', 'startWasapiCapture',
      'stopWasapiCapture', 'onWasapiPcm', 'getLocalServerStatus', 'startLocalServer',
      'stopLocalServer', 'detectPublicIp', 'resolveStreamLocal', 'pickMoviesFolder',
      'openExternalUrl', 'openFirewallPorts', 'probeHevcEncoder', 'probeHardwareCodecs',
      'startEncodedCapture', 'stopEncodedCapture', 'requestKeyframe', 'onWindowMinimized',
      'openPlatformLogin', 'getPlatformLoginStatus', 'savePlatformCookie', 'clearPlatformCookie',
      'buildTimeshiftUrl', 'getTimeshiftProxyUrl', 'startLiveDanmaku', 'stopLiveDanmaku',
      'onLiveDanmaku', 'onLiveDanmakuStatus',
      'checkForUpdate', 'downloadAndInstallUpdate', 'onUpdateProgress',
    ];
    check(api.windowsDisplayCapture && Object.keys(api).length === methods.length + 2 &&
      methods.every(name => typeof api[name] === 'function'), 'Desktop API shape');
    const [sources, prep, start, stop, status, embeddedStart, embeddedStop] = await Promise.all([
      api.listCaptureSources(), api.prepareCapture({sourceId:null, audioMode:'none'}),
      api.startWasapiCapture({mode:'window',sourceId:null}), api.stopWasapiCapture(),
      api.getLocalServerStatus(), api.startLocalServer(), api.stopLocalServer(),
    ]);
    check(sources.some(s => s.kind === 'screen') && prep.ok && prep.wasapiAvailable && !start.ok &&
      typeof start.error === 'string' && stop.ok, 'Capture RPC schema');
    api.onWasapiPcm(() => {})();
    api.onUpdateProgress(() => {})();
    check(status.external && status.running && status.livekitRunning && status.serverBundleAvailable &&
      status.localUrl === f.room && status.lanIps.includes(status.lanIp) && status.hostPassword === f.password,
      'External server status');
    check([embeddedStart, embeddedStop].every(s => s.external && s.running && s.serverBundleAvailable && !s.lastError), 'External server survives local-server RPCs');
    const direct = await api.resolveStreamLocal({
      url: f.fixture + '/clip.mp4',
    });
    check(direct.options[0].protocol === 'mp4', 'Direct resolver');
    const cookie = await api.savePlatformCookie('bilibili', [{ name: 'fixture', value: 'test-only' }]);
    const login = await api.getPlatformLoginStatus();
    check(cookie.ok && cookie.cookieCount === 1 && login.bilibili.loggedIn &&
      Number.isFinite(login.bilibili.updatedAt) && !JSON.stringify(login).includes('test-only') &&
      ['huya', 'douyu', 'douyin', 'youtube', 'twitch'].every(platform => !login[platform].loggedIn),
    'DPAPI cookie IPC metadata');
    await api.clearPlatformCookie('bilibili');
    check(!(await api.getPlatformLoginStatus()).bilibili.loggedIn, 'Clear platform cookie');
    const flv = f.fixture + '/source.flv?line=one&qn=10';
    const shiftParams = { url: flv, delaySec: 30, referer: f.upstreamReferer };
    const built = api.buildTimeshiftUrl(flv, 30, f.upstreamReferer);
    const shifted = new URL(await api.getTimeshiftProxyUrl(shiftParams));
    check(built === shifted.href && shifted.pathname.endsWith('/timeshift') &&
      shifted.searchParams.get('url') === flv, 'Timeshift URL IPC');
    let danmakuStatus;
    const unsubscribe = api.onLiveDanmakuStatus(event => { danmakuStatus = event; });
    const danmaku = await api.startLiveDanmaku({ slot: 'secondary', platform: 'douyin', roomId: '123' });
    check(!danmaku.ok && danmakuStatus?.slot === 'secondary' && danmakuStatus.status === 'unsupported',
      'Danmaku unsupported platform status');
    unsubscribe();
    check((await api.stopLiveDanmaku('secondary')).ok && danmakuStatus.status === 'unsupported',
      'Danmaku stop and unsubscribe');
    const extracted = await api.resolveStreamLocal({url: f.fixture + '/watch'});
    check(extracted.options.some(o => o.url === f.fixture + '/clip.mp4'), 'yt-dlp HTML5 extraction');
    if (f.live) {
      const live = await api.resolveStreamLocal({url: f.live});
      check(live.platform === 'Bilibili Live' && (live.isLive ? live.options.length > 0 : live.warning),
        'Native Bilibili Live resolver');
      const {ip} = await api.detectPublicIp();
      check(/^\d+\.\d+\.\d+\.\d+$/.test(ip) && (await api.getLocalServerStatus()).publicIp === ip,
        'Public IPv4 discovery and status');
    }
    let rejected = false;
    try {
      await api.openExternalUrl('file:///invalid');
    } catch {
      rejected = true;
    }
    check(rejected, 'Non-HTTP shell URL accepted');
    const playlist = f.fixture + '/master.m3u8';
    api.setRefererRule({ url: playlist, referer: f.upstreamReferer });
    const response = await fetch(playlist);
    check(response.ok, 'Referer did not take effect synchronously');
    const manifest = await response.text();
    const segment = manifest.trim().split('\n').at(-1);
    check(
      manifest.includes('URI="http://127.0.0.1:'),
      'HLS key was not rewritten'
    );
    const part = await fetch(segment, { headers: { Range: 'bytes=0-3' } });
    check(
      part.status === 206 && (await part.text()) === 'synt',
      'Range or CORS relay failed'
    );
    let blocked = false;
    try {
      await fetch(f.fixture + '/credential');
    } catch {
      blocked = true;
    }
    check(blocked, 'Credentialed CORS changed');
    await log('PASS secure origin, bridge, synchronous rule, HLS, CORS, Range');
  }

  async function join() {
    (await until(() => button('房主口令开房'), 'lobby')).click();
    await sleep(100);
    fill(input('房主昵称'), 'Phase 1 host');
    fill(input('本机开服将自动填入'), f.password);
    fill(input('与好友约定') || input('选填'), key);
    (
      await until(() => button('以房主身份开启放映厅'), 'reachable room')
    ).click();
    const el = await until(
      () => document.querySelector('main canvas'),
      '3D theater'
    );
    const main = el.closest('main');
    check(main.querySelectorAll('video').length === 3, 'All three playback elements belong to the fullscreen stage');
    const gl = el.getContext('webgl2');
    check(
      gl && !gl.isContextLost() && gl.drawingBufferWidth > 0,
      '3D renderer'
    );
    const chat = await until(() => input('加密聊天'), 'encrypted chat');
    fill(chat, 'phase1-danmaku');
    chat.form.requestSubmit();
    await until(
      () => document.body.innerText.includes('phase1-danmaku'),
      'decrypted danmaku'
    );
    check(
      chatPacket?.text === '' &&
        chatPacket.encryptedChatEnvelope.startsWith('e2ee:v1:'),
      'Chat envelope'
    );
    await log(
      'PASS external room, WebGL theater, encrypted chat and danmaku round trip'
    );
  }

  async function playback(bili) {
    const video = document.querySelector('video');
    const previous = video.getAttribute('src');
    button('多源加密选流').click();
    const field = await until(() => input('live.bilibili.com'), 'media picker');
    if (bili) {
      fill(field, bili);
      button('智能解析').click();
      const track = await until(
        () => button('官方双轨'),
        'Bilibili DASH options',
        45000
      );
      track.click();
      await sleep(80);
      const source = input('解析后自动填入').value;
      const referer = input('留空则不注入').value;
      await log('Checking Bilibili CDN ' + new URL(source).host);
      window.syncstageDesktop.setRefererRule({url: source, referer});
      const probe = await fetch(source, {headers: {Range:'bytes=0-63'}});
      const first = (await probe.body.getReader().read()).value;
      check(probe.status === 206 && first?.length, 'Bilibili CDN range probe returned ' + probe.status);
      await log('Selected Bilibili video and audio tracks');
    } else {
      fill(field, f.fixture + '/clip.mp4');
      fill(input('留空则不注入'), f.upstreamReferer);
    }
    button('全员加密切换并同步').click();
    await until(
      () => video.getAttribute('src') !== previous && !video.paused &&
        video.currentTime > 0.2 && video.videoWidth > 0,
      'decrypted video playback',
      25000
    ).catch(error => {
      throw Error(error.message + ' (readyState=' + video.readyState +
        ', mediaError=' + (video.error?.message || 'none') + ')');
    });
    check(
      mediaPacket?.streamUrl === '' &&
        mediaPacket.encryptedMediaEnvelope.startsWith('e2ee:v1:'),
      'Media envelope'
    );
    if (!bili) await report('fullscreen', '1');
    if (bili) {
      const audio = document.querySelector('audio[aria-hidden="true"]');
      await until(
        () =>
          audio.currentTime > 0.2 &&
          !audio.paused &&
          Math.abs(audio.currentTime - video.currentTime) < 0.3,
        'Bilibili dual-track sync'
      );
    }
    await log(
      bili
        ? 'PASS Bilibili native resolve, CDN playback and synchronized DASH audio'
        : 'PASS encrypted media envelope and direct playback'
    );
  }

  async function voice() {
    button('语音 (').click();
    await until(
      () => document.body.innerText.includes('LiveKit 帧级 E2EE 已连接'),
      'encrypted LiveKit'
    );
    button('点击开麦').click();
    await until(
      () => document.body.innerText.includes('RNNoise AI 深度降噪运行中'),
      'RNNoise processor'
    );
    const lib = window.LivekitClient;
    const workerPath = performance
      .getEntriesByType('resource')
      .find((r) => r.name.includes('livekit-client.e2ee.worker'))?.name;
    const provider = new lib.ExternalE2EEKeyProvider();
    const peer = new lib.Room({
      e2ee: {
        keyProvider: provider,
        worker: new Worker(workerPath || f.worker),
      },
    });
    await provider.setKey(key);
    await peer.setE2EEEnabled(true);
    await peer.connect('ws://127.0.0.1:7880', f.peerToken);
    await peer.localParticipant.publishTrack(tone().getAudioTracks()[0], {
      source: lib.Track.Source.Microphone,
    });
    const mix = await until(
      () =>
        [...played].find(
          (el) =>
            el.srcObject?.getAudioTracks().length && !el.muted && !el.paused
        ),
      'remote voice playback'
    );
    const ctx = new AudioContext(),
      analyser = ctx.createAnalyser(),
      samples = new Float32Array(analyser.fftSize);
    ctx.createMediaStreamSource(mix.srcObject).connect(analyser);
    await ctx.resume();
    const audible = () => {
      analyser.getFloatTimeDomainData(samples);
      return samples.some((v) => Math.abs(v) > 0.001);
    };
    await until(audible, 'decrypted remote tone');
    let panner;
    const createPanner = BaseAudioContext.prototype.createPanner;
    BaseAudioContext.prototype.createPanner = function () {
      panner = createPanner.call(this);
      return panner;
    };
    document.querySelector('input[aria-label="空间语音"]').click();
    try {
      await until(() => panner?.panningModel === 'HRTF' && audible(), 'HRTF spatial voice output');
    } finally {
      BaseAudioContext.prototype.createPanner = createPanner;
    }
    await ctx.close();
    await peer.disconnect();
    await log(
      'PASS two encrypted LiveKit peers, RNNoise worklet, ordinary and spatial voice output'
    );
  }
  async function run() {
    await relay();
    await join();
    await playback();
    await voice();
    if (f.bili) await playback(f.bili);
    await report('done', '1');
  }
  addEventListener('DOMContentLoaded', () =>
    run().catch((e) => report('error', e.message))
  );
})();
