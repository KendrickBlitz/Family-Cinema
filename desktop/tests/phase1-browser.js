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
  let chatPacket, mediaPacket, playerPacket, lookPacket, lightsPacket, avatarPacket, roomSocketReady;
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (value) {
    if (typeof value === 'string' && value.startsWith('42[')) {
      const [event, data] = JSON.parse(value.slice(2));
      if (event === 'sync:ping') roomSocketReady = true;
      if (event === 'chat:send') chatPacket = data;
      if (event === 'room:set_stream') mediaPacket = data;
      if (event === 'player:control') playerPacket = data;
      if (event === 'theater:look') lookPacket = data;
      if (event === 'theater:set_lights') lightsPacket = data;
      if (event === 'theater:update_avatar') avatarPacket = data;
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
      'startEncodedCapture', 'stopEncodedCapture', 'requestKeyframe', 'setCaptureBitrate', 'onWindowMinimized',
      'discoverLive', 'buildHlsDvrUrl', 'ocrHudImage',
      'openPlatformLogin', 'getPlatformLoginStatus', 'savePlatformCookie', 'clearPlatformCookie',
      'buildTimeshiftUrl', 'getTimeshiftProxyUrl', 'startLiveDanmaku', 'stopLiveDanmaku',
      'onLiveDanmaku', 'onLiveDanmakuStatus',
      'checkForUpdate', 'downloadAndInstallUpdate', 'onUpdateProgress',
      'prepareUpdate', 'installPreparedUpdate', 'confirmStartup',
      'configureVoiceKey', 'onVoiceKey',
    ];
    check(api.windowsDisplayCapture && /^\d+\.\d+\.\d+$/.test(api.appVersion) && Object.keys(api).length === methods.length + 3 &&
      methods.every(name => typeof api[name] === 'function'), 'Desktop API shape');
    const version = await until(() => document.querySelector(`[aria-label="当前版本 ${api.appVersion}"]`), 'Lobby version from the desktop host');
    const badge = version.getBoundingClientRect();
    check(version.textContent.trim() === 'v' + api.appVersion && badge.width > 0 && badge.height > 0 &&
      innerWidth - badge.right >= 0 && innerWidth - badge.right <= 24 && innerHeight - badge.bottom >= 0 && innerHeight - badge.bottom <= 24,
      'Version badge is in the bottom-right corner of the lobby');
    version.style.pointerEvents = 'auto';
    try {
      check(version.contains(document.elementFromPoint(badge.left + badge.width / 2, badge.top + badge.height / 2)),
        'Lobby overlay does not cover the version badge');
    } finally {
      version.style.removeProperty('pointer-events');
    }
    await log('PASS lobby version is visible at the bottom right');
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
    let rejectedGuest = false;
    try { await api.savePlatformCookie('bilibili', [{ name: 'fixture', value: 'test-only' }]); }
    catch { rejectedGuest = true; }
    check(rejectedGuest && !(await api.getPlatformLoginStatus()).bilibili.loggedIn,
      'Anonymous Bilibili cookies never become a login');
    const cookie = await api.savePlatformCookie('huya', [{ name: 'fixture', value: 'test-only' }]);
    const login = await api.getPlatformLoginStatus();
    check(cookie.ok && cookie.saved && cookie.cookieCount === 1 &&
      login.huya.verification === 'saved' && !login.huya.loggedIn &&
      Number.isFinite(login.huya.updatedAt) && !JSON.stringify(login).includes('test-only') &&
      ['bilibili', 'douyu', 'douyin', 'youtube', 'twitch'].every(platform => !login[platform].loggedIn),
    'DPAPI cookie IPC metadata');
    await api.clearPlatformCookie('huya');
    const cleared = (await api.getPlatformLoginStatus()).huya;
    check(cleared.verification === 'none' && !cleared.updatedAt && !cleared.loggedIn,
      'Clear platform profile and saved session');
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

  async function classicLobby() {
    await until(() => document.querySelector('.lobby-home'), 'lobby');
    if (document.querySelector('[data-room-lab]')) {
      document.querySelector('.smart-modes button').click();
      await until(() => document.querySelector('.lobby-task-switch'), 'classic lobby');
    }
  }

  async function join() {
    await classicLobby();
    (await until(() => button('创建房间'), 'lobby')).click();
    document.querySelector('.lobby-choices label:last-child input').click();
    const form = await until(() => document.querySelector('form[aria-label="创建房间"] #lobby-address')?.form, 'Cloud host form');
    fill(form.querySelector('#lobby-address'), f.room);
    fill(form.querySelector('#lobby-nickname'), 'Phase 1 host');
    fill(form.querySelector('#lobby-password'), f.password);
    fill(form.querySelector('#lobby-passphrase'), key);
    await until(() => form.querySelector('[data-health="ok"]'), 'Reachable cloud server');
    form.querySelector('button[type="submit"]').click();
    const el = await until(
      () => document.querySelector('main:not(.lobby-home__content) canvas'),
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
    await until(() => roomSocketReady, 'authenticated room socket');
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

  async function testLobbyControls() {
    await classicLobby();
    const host = await until(() => document.querySelector('form[aria-label="创建房间"]'), 'Default host form');
    check(host.querySelectorAll('button[type="submit"]').length === 1 && !host.querySelector('#lobby-address'),
      'Local create has one main action and no server address field');
    check(document.querySelector('.lobby-ascii-wordmark') && !document.querySelector('.lobby-footer'),
      'The default lobby uses the SyncStage wordmark without a team footer');
    const voiceEntries = [...document.querySelectorAll('.lobby-home button')].filter(button => button.textContent.includes('语音设置'));
    check(voiceEntries.length === 1 && voiceEntries[0].matches('.lobby-screen__voice'), 'Only the voice settings card opens the lobby voice settings');
    document.querySelector('button[aria-label="设置"]').click();
    const settings = await until(() => document.querySelector('dialog[aria-labelledby="lobby-settings-title"][open]'), 'Settings dialog');
    check(settings.textContent.includes('外观') && settings.textContent.includes('检查更新'), 'Appearance and update settings are reachable');
    settings.querySelector('button[aria-label="关闭设置"]').click();

    button('加入房间').click();
    const guest = await until(() => document.querySelector('form[aria-label="加入房间"]'), 'Join form');
    fill(guest.querySelector('#lobby-address'), f.room + '/#e2ee=' + encodeURIComponent(key));
    fill(guest.querySelector('#lobby-nickname'), 'Phase 1 guest');
    const request = guest.querySelector('button[type="submit"]');
    await until(() => guest.querySelector('[data-health="ok"]'), 'Reachable guest server');
    check(guest.querySelector('#lobby-address').value === f.room + '/' && guest.querySelector('#lobby-passphrase').value === key,
      'Invitation address and secret are separated');
    request.click();
    const cancel = await until(() => guest.textContent.includes('正在等待房主同意') && button('取消请求'), 'Guest reaches the approval queue');
    cancel.click();
    await until(() => guest.textContent.includes('已取消请求'), 'Guest cancels the request');
    check(guest.querySelector('#lobby-nickname').value === 'Phase 1 guest', 'Guest draft survives cancellation');
    button('创建房间').click();
    await log('PASS lobby actions, appearance and update entries, pasted invite, guest queue and cancellation');
  }

  async function selectFavoriteTeam() {
    const picker = await until(() => document.querySelector('button[aria-label="选择主队"]'), 'Favorite team in the lobby');
    check(picker.getBoundingClientRect().left > window.innerWidth / 2, 'Favorite team picker is on the right');
    picker.click();
    const dialog = await until(() => document.querySelector('dialog[aria-labelledby="favorite-team-title"][open]'), 'Favorite team dialog');
    check(dialog.querySelectorAll('button[aria-pressed]').length === 27, 'HLTV top 25 plus TYLOO and Lynn Vision');
    await until(() => [...dialog.querySelectorAll('img')].every(img => img.naturalWidth > 0), 'The 27 bundled logo images load');
    fill(dialog.querySelector('input[type=search]'), 'Tyloo');
    const team = await until(() => {
      const options = dialog.querySelectorAll('button[aria-pressed]');
      return options.length === 1 && options[0].textContent.trim() === 'TYLOO' && options[0];
    }, 'Search filters the team list to TYLOO');
    team.click();
    await until(() => !dialog.isConnected && picker.textContent.includes('TYLOO'), 'Selected team is displayed in the lobby');
    check(localStorage.getItem('syncstage_favorite_team') === 'tyloo', 'Selected team is persisted');
    await until(() => document.querySelector('.lobby-team-theme[data-themed="true"] pre')?.textContent.trim(),
      'The selected team logo is rendered as ASCII in the lobby');
    check(!document.querySelector('.lobby-ascii-wordmark'), 'A selected team replaces the default ASCII wordmark');

    const nativeFetch = window.fetch;
    let sent, accepted;
    window.fetch = async (url, init) => {
      const response = await nativeFetch(url, init);
      if (typeof url === 'string' && url.endsWith('/api/auth/host')) {
        sent = JSON.parse(init.body).avatar;
        accepted = (await response.clone().json()).user?.avatar;
      }
      return response;
    };
    try {
      await join();
      for (const avatar of [sent, accepted]) {
        check(avatar?.teamId === 'tyloo' && avatar.accessory === 'cap' && avatar.jacketColor === '#9e252d' && avatar.glowstickColor === '#f04136',
          'Team ID, jersey, cap and glowsticks survive host authentication');
      }
      await log('PASS 27 offline team logos, selection, persistence and favorite team on the room avatar');
    } finally {
      window.fetch = nativeFetch;
    }
  }

  async function changeRoomTeam() {
    const panel = document.querySelector('#room-side-panel');
    [...panel.querySelectorAll('button')].find(el => el.textContent.trim() === '选座').click();
    const picker = await until(() => panel.querySelector('button[aria-label="局内更换主队"]'), 'Room team picker in seats tab');
    check(picker.textContent.includes('TYLOO'), 'Sidebar shows the actual room team');
    picker.click();
    let dialog = await until(() => document.querySelector('dialog[aria-labelledby="favorite-team-title"][open]'), 'Room team dialog');
    check(dialog.querySelector('button[aria-pressed="true"]')?.textContent.includes('TYLOO'), 'Current room team is preselected');
    button('不设置主队').click();
    await until(() => picker.textContent.includes('未设置主队'), 'Removing the team updates the room avatar');
    check(avatarPacket?.teamId === null && avatarPacket.jacketColor === '#3b82f6' && avatarPacket.glowstickColor === '#22d3ee' && avatarPacket.accessory === 'none',
      'Removing the team restores the casual outfit');

    picker.click();
    dialog = await until(() => document.querySelector('dialog[aria-labelledby="favorite-team-title"][open]'), 'Reopen the room team dialog');
    [...dialog.querySelectorAll('button[aria-pressed]')].find(el => el.textContent.trim() === 'Lynn Vision').click();
    await until(() => picker.textContent.includes('Lynn Vision'), 'The newly selected team is reflected by the room');
    check(avatarPacket?.teamId === 'lynn-vision' && avatarPacket.jacketColor === '#453220' && avatarPacket.glowstickColor === '#e1a942' && avatarPacket.accessory === 'cap',
      'The jersey, cap and glowsticks change in the same room event');
    check(localStorage.getItem('syncstage_favorite_team') === 'lynn-vision', 'Changing teams in a room updates the remembered preference');
    await log('PASS room team switching, synchronized outfit and restoration of the casual avatar');
  }

  async function roomUi() {
    const panel = document.querySelector('#room-side-panel');
    const stage = document.querySelector('main');
    const originalWidth = stage.clientWidth;
    const toggle = document.querySelector('button[aria-controls="room-side-panel"]');
    check(toggle.getAttribute('aria-expanded') === 'true' && !panel.hidden, 'Sidebar starts open');
    toggle.click();
    await until(() => panel.hidden && toggle.getAttribute('aria-expanded') === 'false', 'Sidebar collapsed');
    if (innerWidth >= 768) check(stage.clientWidth > originalWidth, 'Collapsed sidebar gives space back to the stage');
    toggle.click();
    await until(() => !panel.hidden && toggle.getAttribute('aria-expanded') === 'true', 'Sidebar reopened');

    const knockButton = button('敲门审核');
    knockButton.click();
    const review = await until(() => document.querySelector('#room-knock-review'), 'Knock review');
    const rect = review.getBoundingClientRect();
    const y = Math.max(rect.top + 2, panel.getBoundingClientRect().top + 2);
    check(rect.right <= innerWidth && y < rect.bottom && review.contains(document.elementFromPoint(rect.right - 12, y)),
      'Knock review paints above the open sidebar');
    knockButton.click();

    const writeText = navigator.clipboard.writeText;
    let invite;
    navigator.clipboard.writeText = async (text) => { invite = text; };
    try {
      button('分享链接').click();
      await until(() => invite, 'Copied invite in the test clipboard');
      check(new URL(invite).hash === '#e2ee=' + key, 'Share link carries the encrypted room key');
    } finally {
      navigator.clipboard.writeText = writeText;
    }

    const share = [...document.querySelectorAll('header button')].find(el => el.textContent.trim() === '投屏');
    check(share, 'Screen share button label');
    share.click();
    const heading = await until(() => [...document.querySelectorAll('h2')].find(el => el.textContent.includes('投屏导播台')), 'Screen sharing dialog');
    check(!heading.textContent.includes('OBS'), 'Screen sharing dialog title');
    [...heading.closest('.max-w-3xl').querySelectorAll('button')].find(el => el.textContent.trim() === '关闭').click();
    check(!document.body.innerText.split('\n').some(line => line.trim() === 'v' + window.syncstageDesktop.appVersion),
      'The desktop version is not displayed in the theater');

    button('道具音效').click();
    (await until(() => button('发送房子'), 'House prop')).click();
    await until(() => document.body.innerText.includes('发送了小房子'), 'House prop server broadcast');
    await log('PASS sidebar toggle, knock layer, share link, screen share label, desktop version and house reaction');
  }

  async function testAvatarLook() {
    const stage = document.querySelector('main canvas');
    const rect = stage.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const drag = (dx, dy) => {
      stage.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: centerX, clientY: centerY, bubbles: true }));
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: centerX + dx, clientY: centerY + dy }));
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: centerX + dx, clientY: centerY + dy }));
    };
    drag(-100, -80);
    await until(() => lookPacket?.yaw > 0.4 && lookPacket.pitch > 0.30, 'Turning left and looking up sends both axes');
    drag(200, 160);
    await until(() => lookPacket?.yaw < -0.4 && lookPacket.pitch < -0.30, 'Turning right and looking down sends both axes');
    button('贴屏 (F)').click();
    await until(() => lookPacket?.yaw === 0 && lookPacket.pitch === 0, 'Changing camera mode recenters the avatar');
    button('座位视角').click();
    await log('PASS avatar look sends horizontal and vertical motion and resets on camera change');
  }

  async function testAudienceView() {
    const stage = document.querySelector('main');
    const shortcuts = document.querySelector('#room-side-panel [aria-label="表情快捷键"]');
    check(shortcuts?.querySelectorAll('button[aria-keyshortcuts]').length === 5 && !stage.querySelector('kbd'),
      'All five shortcuts live inside the props tab');
    const gl = stage.querySelector('canvas').getContext('webgl2');
    const brightness = async () => {
      const w = Math.floor(gl.drawingBufferWidth * 0.5);
      const h = Math.floor(gl.drawingBufferHeight * 0.33);
      const data = new Uint8Array(w * h * 4);
      for (let i = 0; i < 12; i++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        gl.readPixels(Math.floor(gl.drawingBufferWidth * 0.25), Math.floor(gl.drawingBufferHeight * 0.18),
          w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
        if (data[3] === 0) continue;
        let sum = 0;
        for (let j = 0; j < data.length; j += 4) sum += data[j] + data[j + 1] + data[j + 2];
        return sum / (w * h * 3);
      }
      throw Error('No readable rendered stage pixels');
    };
    await sleep(800);
    const normal = await brightness();
    const audience = button('观众席正面');
    audience.click();
    await until(() => audience.getAttribute('aria-pressed') === 'true', 'Front audience view selected');
    await sleep(850);
    const dark = await brightness();
    check(Math.abs(dark - normal) > 1, 'Audience mode changes the 3D camera frame');
    button('开灯').click();
    const lightOff = await until(() => button('关灯'), 'House lights turned on');
    check(lightsPacket?.on === true, 'Turning on house lights sends a room event');
    await sleep(850);
    const bright = await brightness();
    check(bright > dark + 12, 'House lights visibly brighten the audience');
    lightOff.click();
    await until(() => button('开灯'), 'House lights turned off');
    check(lightsPacket?.on === false, 'Turning off house lights sends a room event');
    await sleep(850);
    const restored = await brightness();
    check(Math.abs(restored - dark) < 6, 'Turning the house lights off restores the audience lighting');

    const seatTab = [...document.querySelectorAll('#room-side-panel button')].find(el => el.textContent.trim() === '选座');
    seatTab.click();
    const names = await until(() => [...document.querySelectorAll('#room-side-panel label')]
      .find(el => el.textContent.trim() === '头上显示昵称')?.querySelector('input'), 'Nickname checkbox in the seats tab');
    check(!names.checked, 'Nickname labels are off by default');
    const fill = CanvasRenderingContext2D.prototype.fillText;
    let nameRendered = false;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      if (text === 'Phase 1 host') nameRendered = true;
      return fill.call(this, text, ...args);
    };
    try {
      names.click();
      await until(() => names.checked && nameRendered, 'Audience avatar nickname texture rendered');
      check(localStorage.getItem('syncstage_avatar_names') === 'true', 'Nickname visibility is saved on this client');
      names.click();
      await until(() => !names.checked, 'Nickname labels can be hidden');
    } finally {
      CanvasRenderingContext2D.prototype.fillText = fill;
    }
    button('座位视角').click();
    await log(`PASS audience view, props shortcuts, optional nicknames and server-synchronized lights (${dark.toFixed(1)} → ${bright.toFixed(1)} → ${restored.toFixed(1)})`);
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
      fill(input('留空关闭副路'), f.fixture + '/clip.mp4?ui-secondary=1');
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

  async function stopPlayback() {
    const [primary, , secondary] = document.querySelectorAll('main video');
    await until(() => secondary.src.includes('ui-secondary=1'), 'Secondary source attached');
    button('多源加密选流').click();
    (await until(() => button('停止播放'), 'Stop playback in media picker')).click();
    await until(() => !primary.hasAttribute('src') && !secondary.hasAttribute('src') && primary.paused && secondary.paused,
      'Both media sources are unloaded when stopped');
    check(playerPacket?.isPlaying === false && playerPacket.mediaTime === 0 && playerPacket.curtainOpen === false,
      'Stop resets playback and closes the curtain for the room');
    check(mediaPacket?.streamUrl === '' && mediaPacket.encryptedMediaEnvelope.startsWith('e2ee:v1:'),
      'Stop uses the encrypted room protocol');
    await log('PASS playback stop clears both encrypted sources');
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
      await until(() => document.querySelector('button[aria-label="选择主队"]')?.textContent.includes('Lynn Vision'), 'The room team survives a renderer reload');
      await until(() => document.querySelector('.lobby-team-theme[data-themed="true"] pre')?.textContent.trim(),
        'The saved team background returns after reload');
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
    await testLobbyControls();
    await selectFavoriteTeam();
    await changeRoomTeam();
    await roomUi();
    await testAvatarLook();
    await testAudienceView();
    await playback();
    await stopPlayback();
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
