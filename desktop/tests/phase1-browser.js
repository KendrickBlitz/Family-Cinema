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
  const warn = console.warn.bind(console);
  console.warn = (...args) => {
    warn(...args);
    if (typeof args[0] === 'string' && args[0].startsWith('RNNoise')) {
      void log(args.map(String).join(' '));
    }
  };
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
  function tone(channel) {
    const ctx = new AudioContext({ sampleRate: 48000 });
    const source = ctx.createOscillator(),
      gain = ctx.createGain(),
      dest = ctx.createMediaStreamDestination();
    gain.gain.value = 0.12;
    source.connect(gain);
    if (channel === undefined) gain.connect(dest);
    else {
      const stereo = ctx.createChannelMerger(2);
      gain.connect(stereo, 0, channel);
      stereo.connect(dest);
    }
    source.start();
    ctx.resume();
    return dest.stream;
  }
  function fanNoise() {
    const ctx = new AudioContext({ sampleRate: 48000 });
    const buffer = ctx.createBuffer(1, 48000 * 3, 48000);
    const samples = buffer.getChannelData(0);
    let random = 12345, low = 0;
    for (let i = 0; i < samples.length; i++) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const white = random / 2147483648 - 1;
      low = 0.965 * low + 0.035 * white;
      const time = i / 48000;
      samples[i] = 0.14 * low + 0.012 * Math.sin(2 * Math.PI * 165 * time)
        + 0.009 * Math.sin(2 * Math.PI * 330 * time) + 0.005 * white;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const dest = ctx.createMediaStreamDestination();
    source.connect(dest);
    source.start();
    void ctx.resume();
    return dest.stream;
  }
  let speechBytes;
  async function speechMicrophone(channel) {
    speechBytes ??= fetch('./test-voice.wav').then(response => response.arrayBuffer());
    const ctx = new AudioContext({ sampleRate: 48000 });
    const source = ctx.createBufferSource();
    source.buffer = await ctx.decodeAudioData((await speechBytes).slice(0));
    source.loop = true;
    const peak = source.buffer.getChannelData(0).reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
    const gain = ctx.createGain();
    gain.gain.value = 0.125 / peak;
    source.connect(gain);
    const dest = ctx.createMediaStreamDestination();
    if (channel === undefined) gain.connect(dest);
    else {
      const stereo = ctx.createChannelMerger(2);
      gain.connect(stereo, 0, channel);
      stereo.connect(dest);
    }
    source.start();
    void ctx.resume();
    return dest.stream;
  }
  let micRequest;
  let actualCapture;
  const nativeCapture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    micRequest = constraints.audio;
    if (f.captureMode) {
      const stream = await nativeCapture(constraints);
      const track = stream.getAudioTracks()[0];
      actualCapture = { label: track.label, ...track.getSettings() };
      return stream;
    }
    const id = micRequest?.deviceId?.exact;
    if (id === 'fixture-fan') return fanNoise();
    return speechMicrophone(id === 'fixture-mic' ? 0 : id === 'fixture-right-mic' ? 1 : undefined);
  };
  const enumerateDevices = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
  navigator.mediaDevices.enumerateDevices = async () => [
    ...await enumerateDevices(),
    { kind: 'audioinput', deviceId: 'fixture-mic', label: 'Fixture microphone' },
    { kind: 'audioinput', deviceId: 'fixture-right-mic', label: 'Fixture microphone (right input)' },
    { kind: 'audioinput', deviceId: 'fixture-fan', label: 'Fixture fan noise' },
    { kind: 'audiooutput', deviceId: 'fixture-headphones', label: 'Fixture headphones' },
  ];
  const setSinkId = HTMLMediaElement.prototype.setSinkId;
  let selectedSink;
  HTMLMediaElement.prototype.setSinkId = function (id) {
    if (id === 'fixture-headphones') {
      selectedSink = this;
      return Promise.resolve();
    }
    return setSinkId ? setSinkId.call(this, id) : Promise.resolve();
  };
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
      'configureVoiceKey', 'onVoiceKey',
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
      () => document.body.innerText.includes('标准降噪就绪'),
      'browser noise suppression default',
    );
    check(micRequest.autoGainControl === true && micRequest.noiseSuppression === true,
      'browser preset uses browser AGC and noise suppression');
    const denoiseSelect = [...document.querySelectorAll('select')]
      .find(select => select.querySelector('option[value=rnnoise]'));
    denoiseSelect.value = 'rnnoise';
    denoiseSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await until(
      () => document.body.innerText.includes('RNNoise 降噪就绪') &&
        JSON.parse(localStorage.getItem('syncstage_voice_settings')).denoise === 'rnnoise',
      'RNNoise processor and saved preference'
    );
    check(micRequest.autoGainControl === false && micRequest.noiseSuppression === false &&
      micRequest.echoCancellation === true, 'RNNoise capture matches the direct preset');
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
    const publication = () => [...peer.remoteParticipants.values()]
      .map(item => item.getTrackPublication(lib.Track.Source.Microphone)).find(pub => pub?.track);
    const outgoing = await until(() => publication()?.track, 'processed microphone at the encrypted peer');
    const sentSpeech = ctx.createAnalyser();
    ctx.createMediaStreamSource(new MediaStream([outgoing.mediaStreamTrack])).connect(sentSpeech);
    const speechSamples = new Float32Array(sentSpeech.fftSize);
    await until(() => {
      sentSpeech.getFloatTimeDomainData(speechSamples);
      return speechSamples.some(value => Math.abs(value) > 0.005);
    }, 'intact speech from the RNNoise microphone at the encrypted peer');
    const singleOutput = () => check([...played].filter(el =>
      el instanceof HTMLAudioElement && el.srcObject?.getAudioTracks().length &&
      !el.muted && !el.paused && el.volume > 0).length === 1, 'Exactly one unmuted voice output');
    await until(audible, 'decrypted remote tone');
    singleOutput();
    button('暂停通话').click();
    await until(() => !audible(), 'deafen removed received audio');
    button('恢复通话').click();
    await until(audible, 'restore received audio');
    let panner;
    const createPanner = BaseAudioContext.prototype.createPanner;
    BaseAudioContext.prototype.createPanner = function () {
      panner = createPanner.call(this);
      return panner;
    };
    document.querySelector('input[aria-label="空间语音"]').click();
    try {
      await until(() => panner?.panningModel === 'HRTF' && audible(), 'HRTF spatial voice output');
      singleOutput();
    } finally {
      BaseAudioContext.prototype.createPanner = createPanner;
    }
    button('语音设置').click();
    const dialog = await until(() => document.querySelector('dialog[open][aria-labelledby="voice-settings-title"]'), 'voice settings');
    const choose = (item, value) => {
      item.value = value;
      item.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const device = value => until(() => [...dialog.querySelectorAll('select')]
      .find(select => [...select.options].some(option => option.value === value)), value + ' device picker');
    choose(await device('fixture-mic'), 'fixture-mic');
    await until(() => micRequest?.deviceId?.exact === 'fixture-mic', 'selected microphone was requested');
    choose(await device('fixture-headphones'), 'fixture-headphones');
    await until(() => selectedSink === mix, 'only the existing mixed voice output changes devices');
    singleOutput();
    choose(await device('fixture-headphones'), '');
    button('测试麦克风').click();
    await until(() => dialog.querySelector('meter')?.value > -85, 'local microphone meter');
    const gain = [...dialog.querySelectorAll('input[type=range]')].find(el => el.max === '2');
    const setRange = (element, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setRange(gain, '0');
    await until(() => dialog.querySelector('meter')?.value < -85, 'zero input gain silences the processed microphone');
    setRange(gain, '1');
    await until(() => dialog.querySelector('meter')?.value > -85, 'input gain restored without reopening the microphone');
    const checkTestPlayback = async (side) => {
      await until(() => dialog.querySelector('audio')?.src.startsWith('blob:'), 'local microphone playback');
      const player = dialog.querySelector('audio');
      const processedSrc = player.src;
      const readClip = async () => {
        const response = await fetch(player.src);
        check(response.headers.get('Content-Type') === 'audio/wav', 'preview is PCM/WAV');
        return ctx.decodeAudioData(await response.arrayBuffer());
      };
      const sample = await readClip();
      const channelRms = Array.from({ length: sample.numberOfChannels }, (_, channel) => {
        const pcm = sample.getChannelData(channel);
        return Math.sqrt(pcm.reduce((power, value) => power + value * value, 0) / pcm.length);
      });
      await log(`Microphone test playback from ${side} input, RMS L/R ${JSON.stringify(channelRms)}`);
      check(channelRms.length === 2 && Math.min(...channelRms) > 0.0001 &&
        Math.max(...channelRms) / Math.min(...channelRms) < 1.12,
      'A microphone with its signal on only one input channel plays equally in both ears');
      button('听采集直出').click();
      await until(() => player.src !== processedSrc, 'compare the same recording before processing');
      const capture = await readClip();
      check(capture.length === sample.length && capture.numberOfChannels === 2 &&
        capture.getChannelData(0).some(value => Math.abs(value) > 0.001), 'capture comparison contains the same recording duration and audible PCM');
      button('听处理后').click();
      check(player.src === processedSrc && dialog.querySelectorAll('audio').length === 1,
        'switching comparisons reuses a single player');
    };
    await checkTestPlayback('left');
    button('结束麦克风测试').click();
    choose(await device('fixture-right-mic'), 'fixture-right-mic');
    button('测试麦克风').click();
    await until(() => micRequest?.deviceId?.exact === 'fixture-right-mic', 'right-only microphone was requested');
    await checkTestPlayback('right');
    button('结束麦克风测试').click();
    const priorSid = publication()?.trackSid;
    if (f.foreground) {
      const denoise = [...document.querySelectorAll('select')].find(select => select.querySelector('option[value=rnnoise]'));
      denoise.value = 'off';
      denoise.dispatchEvent(new Event('change', { bubbles: true }));
      const mode = [...dialog.querySelectorAll('select')].find(select => select.querySelector('option[value=ptt]'));
      mode.value = 'ptt';
      mode.dispatchEvent(new Event('change', { bubbles: true }));
      (await until(() => button('按键说话键'), 'key binding control')).click();
      (await until(() => button('按下新的快捷键'), 'key binding capture')).dispatchEvent(new KeyboardEvent('keydown', {
        key: 'F8', code: 'F8', bubbles: true, cancelable: true,
      }));
      await until(() => button('按键说话键 F8'), 'F8 shortcut selected');
    }
    [...dialog.querySelectorAll('button')].find(item => item.textContent === '关闭').click();
    if (f.foreground) {
      await until(() => button('按住 F8 说话'), 'PTT is selected and idle');
      const outgoing = await until(() => {
        const pub = publication();
        return pub && pub.trackSid !== priorSid && pub.track;
      }, 'ready PTT publication after switching');
      const outAnalyser = ctx.createAnalyser();
      ctx.createMediaStreamSource(new MediaStream([outgoing.mediaStreamTrack])).connect(outAnalyser);
      const pcm = new Float32Array(outAnalyser.fftSize);
      const speaking = () => {
        outAnalyser.getFloatTimeDomainData(pcm);
        return pcm.some(value => Math.abs(value) > 0.0005);
      };
      await until(() => !speaking(), 'PTT initially silent');
      const events = [];
      const unsubscribe = window.syncstageDesktop.onVoiceKey((key, down) => {
        events.push({ key, down, focused: document.hasFocus() });
      });
      const press = report('foreground', '').then(async reply => {
        const result = await reply.text();
        if (!reply.ok) throw Error(result);
        return result;
      });
      let localTalk = false, remoteTalk = false;
      try {
        const down = until(() => {
          localTalk ||= document.body.innerText.includes('正在发话');
          remoteTalk ||= speaking();
          return localTalk && remoteTalk;
        }, 'voice packets from background SyncStage while F8 held', 8500);
        await Promise.race([down, press.then(() => down)]);
        await log(await press);
        await until(() => !document.body.innerText.includes('正在发话') && !speaking(), 'release returned to silence');
        check(events.some(event => event.key === 119 && event.down) &&
          events.some(event => event.key === 119 && !event.down), 'Native press and release delivered');
      } catch (error) {
        await log('PTT diagnostics ' + JSON.stringify({ events, localTalk, remoteTalk, tracks: !!publication()?.track }));
        throw error;
      } finally {
        unsubscribe();
      }
      await log('PASS background PTT through Windows, Rust, renderer, and the remote voice track');
    }

    // Maintain a continuous, known microphone level and change only the
    // threshold. This distinguishes voice activation from AGC and RNNoise.
    button('语音设置').click();
    const activityDialog = await until(() => document.querySelector('dialog[open][aria-labelledby="voice-settings-title"]'), 'voice settings reopened');
    choose([...document.querySelectorAll('select')].find(select => select.querySelector('option[value=rnnoise]')), 'off');
    choose([...activityDialog.querySelectorAll('select')].find(select => select.querySelector('option[value=activity]')), 'activity');
    (await until(() => activityDialog.querySelector('input[type=checkbox]'), 'automatic sensitivity')).click();
    const threshold = await until(() => activityDialog.querySelector('input[min="-70"]'), 'manual threshold');
    setRange(threshold, '-15');
    [...activityDialog.querySelectorAll('button')].find(item => item.textContent === '关闭').click();
    button('点击开麦').click();
    await until(() => document.body.innerText.includes('原声模式就绪') &&
      JSON.parse(localStorage.getItem('syncstage_voice_settings')).denoise === 'off', 'saved original audio option');
    await until(() => publication()?.track, 'voice activation microphone publication');
    await sleep(500);
    check(!document.body.innerText.includes('正在发话'), 'Below-threshold tone does not open the mic');
    button('语音设置').click();
    await until(() => document.querySelector('dialog[open] input[min="-70"]'), 'adjust manual threshold');
    setRange(document.querySelector('dialog[open] input[min="-70"]'), '-50');
    await until(() => document.body.innerText.includes('正在发话'), 'Above-threshold tone opens the mic');
    await log('PASS microphone self-test, input gain and manual voice activation threshold');
    await ctx.close();
    await peer.disconnect();
    await log(
      'PASS two encrypted LiveKit peers, RNNoise worklet, ordinary and spatial voice output'
    );
  }
  async function noiseComparison() {
    const dialog = await until(() => document.querySelector('dialog[open][aria-labelledby="voice-settings-title"]'),
      'voice settings for noise comparison');
    const controls = [...dialog.querySelectorAll('select')];
    const input = await until(() => controls.find(select => select.querySelector('option[value=fixture-fan]')),
      'fan noise fixture');
    const mode = controls.find(select => select.querySelector('option[value=rnnoise]'));
    const choose = (select, value) => {
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    };
    choose(input, 'fixture-fan');
    await until(() => micRequest?.deviceId?.exact === 'fixture-fan', 'same noise source selected');
    const decoder = new AudioContext();
    try {
      async function measure(value, label) {
        choose(mode, value);
        await until(() => dialog.innerText.includes(label), label);
        button('测试麦克风').click();
        if (value === 'rnnoise') {
          await until(() => {
            const match = /降噪前 (-?\d+) dBFS\s*降噪后 (-?\d+) dBFS/.exec(dialog.innerText);
            return match && Number(match[1]) > -48 && Number(match[1]) - Number(match[2]) > 12;
          }, 'live before/after meter shows the test noise reduction');
        }
        const player = await until(() => {
          const element = dialog.querySelector('audio');
          return element?.src.startsWith('blob:') && element;
        }, 'recorded noise playback');
        const bytes = await (await fetch(player.src)).arrayBuffer();
        const audio = await decoder.decodeAudioData(bytes);
        const steady = audio.getChannelData(0).subarray(audio.sampleRate, audio.sampleRate * 2);
        check(steady.length === audio.sampleRate, 'one second of decoded noise');
        const level = samples => 10 * Math.log10(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
        const processedLevel = level(steady);
        if (value === 'rnnoise') {
          const previous = player.src;
          button('听采集直出').click();
          await until(() => player.src !== previous, 'raw capture preview selected');
          const raw = await decoder.decodeAudioData(await (await fetch(player.src)).arrayBuffer());
          const rawLevel = level(raw.getChannelData(0).subarray(raw.sampleRate, raw.sampleRate * 2));
          check(raw.length === audio.length && rawLevel - processedLevel > 12,
            'two WAV clips from the same capture show the expected noise reduction');
          await log(`PASS same-take PCM comparison ${rawLevel.toFixed(1)} → ${processedLevel.toFixed(1)} dBFS`);
        }
        button('结束麦克风测试').click();
        await until(() => !dialog.querySelector('audio'), 'recording cleared before the next mode');
        return processedLevel;
      }
      const original = await measure('off', '原声模式就绪');
      const filtered = await measure('rnnoise', 'RNNoise 降噪就绪');
      check(original < -24 && original > -48, 'fixture noise level matches the generated signal');
      check(original - filtered > 12, 'RNNoise reduces repeatable fan noise in actual microphone playback');
      await log(`PASS same fan-like noise in the desktop microphone test: ${original.toFixed(1)} to ${filtered.toFixed(1)} dBFS (${(original - filtered).toFixed(1)} dB reduction)`);
      choose(mode, 'off');
      await until(() => JSON.parse(localStorage.getItem('syncstage_voice_settings')).denoise === 'off',
        'original mode restored for the reload test');
      [...dialog.querySelectorAll('button')].find(item => item.textContent === '关闭').click();
    } finally {
      await decoder.close();
    }
  }
  async function captureProbe() {
    (await until(() => button('语音设置'), 'lobby voice settings')).click();
    const dialog = await until(() => document.querySelector('dialog[open]'), 'capture probe settings');
    const mode = [...dialog.querySelectorAll('select')]
      .find(select => select.querySelector('option[value=rnnoise]'));
    async function measure(value, label) {
      mode.value = value;
      mode.dispatchEvent(new Event('change', { bubbles: true }));
      button('测试麦克风').click();
      await until(() => dialog.innerText.includes(label), label);
      const settings = { label: actualCapture.label, sampleRate: actualCapture.sampleRate,
        channelCount: actualCapture.channelCount, echoCancellation: actualCapture.echoCancellation,
        autoGainControl: actualCapture.autoGainControl, noiseSuppression: actualCapture.noiseSuppression };
      const raw = await until(() => button('听采集直出'), 'raw captured audio');
      raw.click();
      const player = dialog.querySelector('audio');
      const decoder = new AudioContext();
      try {
        const clip = await decoder.decodeAudioData(await (await fetch(player.src)).arrayBuffer());
        const channel = clip.getChannelData(0);
        const rms = Math.sqrt(channel.reduce((power, sample) => power + sample * sample, 0) / channel.length);
        check(rms > 0.0001, 'the native capture preview contains audio');
        await log(`Native WebView2 capture ${value} ${JSON.stringify(settings)}, RMS ${(20 * Math.log10(rms)).toFixed(1)} dBFS`);
        return { settings, deviceId: actualCapture.deviceId, rms };
      } finally {
        await decoder.close();
        button('结束麦克风测试').click();
        await until(() => !button('听采集直出'), 'capture test stopped');
      }
    }
    const direct = await measure('off', '原声模式就绪');
    const deep = await measure('rnnoise', 'RNNoise 降噪就绪');
    const diff = 20 * Math.log10(deep.rms / direct.rms);
    check(direct.deviceId === deep.deviceId && direct.settings.label === deep.settings.label, 'same capture device');
    check(direct.settings.echoCancellation === true && deep.settings.echoCancellation === true, 'AEC stays enabled in both modes');
    check(direct.settings.noiseSuppression === false && deep.settings.noiseSuppression === false, 'neither capture applies browser denoising');
    check(direct.settings.autoGainControl === false && deep.settings.autoGainControl === (f.captureMode === 'before'),
      'actual automatic gain control reflects the before/after hypothesis');
    if (f.captureMode === 'after') {
      check(JSON.stringify(direct.settings) === JSON.stringify(deep.settings), 'native WebView2 input settings match');
      check(Math.abs(diff) < 1.5, 'pre-model WAV level remains consistent');
    }
    await log(`PASS native capture ${f.captureMode}: difference ${diff.toFixed(1)} dB`);
  }
  async function run() {
    if (f.captureMode) {
      await captureProbe();
      await report('done', '1');
      return;
    }
    const reload = sessionStorage.getItem('fixture-check-denoise-reload');
    if (reload) {
      (await until(() => button('语音设置'), 'lobby voice settings after reload')).click();
      const saved = await until(() => [...document.querySelectorAll('dialog[open] select')]
        .find(select => select.querySelector('option[value=rnnoise]')), 'saved denoise control');
      if (reload === 'saved') {
        check(saved.value === 'off', 'Selected denoise mode survives renderer reload');
        await log('PASS saved denoise mode restored after reload');
        const settings = JSON.parse(localStorage.getItem('syncstage_voice_settings'));
        localStorage.setItem('syncstage_voice_settings', JSON.stringify({ ...settings, denoise: 'deepfilter' }));
        sessionStorage.setItem('fixture-check-denoise-reload', 'legacy');
        location.reload();
        return;
      }
      check(saved.value === 'rnnoise', 'Legacy DeepFilterNet 3 preference selects RNNoise');
      await log('PASS legacy DeepFilterNet 3 preference migrated to RNNoise');
      const realFetch = window.fetch;
      window.fetch = (input, options) => /[/]rnnoise(?:_simd)?-[^/]+\.wasm$/.test(String(input))
        ? Promise.resolve(new Response('', { status: 503 }))
        : realFetch(input, options);
      try {
        button('测试麦克风').click();
        await until(() => document.body.innerText.includes('RNNoise 不可用，当前使用浏览器标准降噪'),
          'visible fallback when RNNoise is unavailable');
      } finally {
        window.fetch = realFetch;
      }
      await log('PASS the self-test discloses when RNNoise falls back to browser noise suppression');
      await report('done', '1');
      return;
    }
    await relay();
    await join();
    await playback();
    await voice();
    await noiseComparison();
    if (f.bili) await playback(f.bili);
    sessionStorage.setItem('fixture-check-denoise-reload', 'saved');
    location.reload();
  }
  addEventListener('DOMContentLoaded', () =>
    run().catch((e) => report('error', e.message))
  );
})();
