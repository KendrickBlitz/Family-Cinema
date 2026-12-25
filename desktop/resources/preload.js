(() => {
  const { origin, token, mediaBase, appVersion, updateChannel, recoveryMode } = __SYNCSTAGE_SETTINGS__;
  if (window !== window.top || location.origin !== origin || !['/', '/index.html'].includes(location.pathname)) return;

  const native = window.chrome.webview;
  const pending = new Map();
  native.addEventListener('message', ({ data }) => {
    if (data?.kind === 'displayChanged') window.dispatchEvent(new Event('syncstage-display'));
    if (data?.kind === 'vsrError' && vsr && vsr.key === data.key) vsr.close();
    if (data?.kind === 'vsrError' && independent && independent.key === data.key) independent.close();
    if (data?.kind === 'roomInvitation') window.dispatchEvent(new Event('syncstage-invite'));
    const call = pending.get(data?.id);
    if (!call) return;
    pending.delete(data.id);
    if (data.error) call.reject(new Error(data.error));
    else call.resolve(data.result);
  });

  function invoke(method, params = {}) {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try { native.postMessage({ id, method, params }); }
      catch (error) { pending.delete(id); reject(error); }
    });
  }

  function subscribe(kind, callback) {
    if (typeof callback !== 'function') throw new TypeError('Expected an event callback');
    const listener = ({ data }) => { if (data?.kind === kind) callback(data); };
    native.addEventListener('message', listener);
    return () => native.removeEventListener('message', listener);
  }

  function buildTimeshiftUrl(url, delaySec, referer) {
    const source = new URL(url);
    if (!['http:', 'https:'].includes(source.protocol) || source.username || source.password) {
      throw new TypeError('Expected an HTTP(S) URL without credentials');
    }
    if (!Number.isInteger(delaySec) || delaySec < 0 || delaySec > 90) {
      throw new RangeError('Timeshift delay must be an integer from 0 to 90');
    }
    const query = new URLSearchParams({ url: source.href, delay: delaySec });
    if (referer) query.set('referer', referer);
    return `${mediaBase}/timeshift?${query}`;
  }

  function buildHlsDvrUrl(url, referer) {
    const source = new URL(url);
    if (!['http:', 'https:'].includes(source.protocol) || source.username || source.password) {
      throw new TypeError('Expected an HTTP(S) URL without credentials');
    }
    const query = new URLSearchParams({ url: source.href });
    if (referer) query.set('referer', referer);
    return `${mediaBase}/hls-dvr/index.m3u8?${query}`;
  }

  let prepared = null;
  let audio = null;
  const sessions = new Map();
  const listeners = new Set();
  const minimizeListeners = new Set();
  let minimized = false;
  let windowUpdates = 0;
  native.addEventListener('message', ({ data }) => {
    if (data?.kind !== 'windowMinimized') return;
    windowUpdates++;
    minimized = data.minimized;
    for (const listener of minimizeListeners) listener(minimized);
  });
  invoke('getWindowMinimized').then(initial => {
    if (!windowUpdates) {
      minimized = initial;
      for (const listener of minimizeListeners) listener(initial);
    }
  });
  const devices = navigator.mediaDevices;
  const browserCapture = devices.getDisplayMedia.bind(devices);
  const captureTracks = new WeakSet();
  // Edge offers constrained-baseline H.264 through OpenH264 even on GPUs
  // which advertise a hardware High profile. Prefer that advertised profile
  // for native shares while keeping every negotiated fallback available.
  const addTransceiver = RTCPeerConnection.prototype.addTransceiver;
  RTCPeerConnection.prototype.addTransceiver = function(track, options) {
    const transceiver = addTransceiver.call(this, track, options);
    if (captureTracks.has(track)) {
      const codecs = RTCRtpSender.getCapabilities('video')?.codecs || [];
      const isH264 = c => c.mimeType.toLowerCase() === 'video/h264';
      const high = c => /profile-level-id=64/i.test(c.sdpFmtpLine || '');
      const profiles = codecs.filter(isH264);
      if (profiles.some(high)) {
        profiles.sort((a, b) => Number(high(b)) - Number(high(a)));
        let index = 0;
        try {
          transceiver.setCodecPreferences(codecs.map(c => isH264(c) ? profiles[index++] : c));
        } catch (error) {
          // A runtime may expose send-only profiles that cannot be passed back
          // to setCodecPreferences. Retain its negotiated defaults in that case.
          if (!['InvalidAccessError', 'InvalidModificationError', 'NotSupportedError'].includes(error.name)) throw error;
        }
      }
    }
    return transceiver;
  };

  function session(kind) {
    const s = { id: crypto.randomUUID(), kind, buffer: null, writing: false };
    sessions.set(s.id, s);
    return s;
  }

  function finish(s) {
    if (!sessions.delete(s.id)) return;
    if (audio === s) audio = null;
    if (s.buffer) native.releaseBuffer(s.buffer);
    s.writer?.close().catch(() => {});
  }

  async function stop(s) {
    if (!s || !sessions.has(s.id)) return { ok: true };
    finish(s);
    return invoke(s.kind === 'video' ? 'stopVideoCapture' : 'stopWasapiCapture', { sessionId: s.id });
  }

  let vsr = null;
  function openRtxVideo(size, engine = 'rtx', texture = false, peak) {
    texture = texture && typeof native.getTextureStream === 'function' &&
      typeof native.registerTextureStream === 'function' &&
      typeof MediaStreamTrackGenerator === 'function' && typeof MediaStreamTrackProcessor === 'function';
    let input, writer, stream, reader, output, cancelFirstFrame, quality = 3;
    vsr?.close();
    const key = crypto.randomUUID();
    const session = {
      key, buffer: null, texture,
      async exchange(frame, level) {
        if (vsr !== session || !writer) throw new Error('GPU session closed');
        if (level !== quality) {
          native.postMessage({ id: '', method: 'vsrFrame', params: { key, level } });
          quality = level;
        }
        await writer.write(frame);
        if (!reader) {
          const result = await stream;
          if (vsr !== session || !result) throw new Error('GPU output unavailable');
          reader = new MediaStreamTrackProcessor({ track: result, maxBufferSize: 1 }).readable.getReader();
        }
        const {value} = await reader.read();
        if (!value) throw new Error('GPU stream ended');
        return value;
      },
      close() {
        if (vsr !== session) return;
        vsr = null;
        if (input) {
          cancelFirstFrame?.(null);
          try { Promise.resolve(native.unregisterTextureStream(key)).catch(()=>{}); } catch {}
          reader?.cancel().catch(()=>{});
          writer?.abort().catch(()=>{});
          input.stop();
          output?.stop();
        }
        native.postMessage({ id: '', method: 'vsrClose', params: { key } });
        if (session.buffer) native.releaseBuffer(session.buffer);
        session.buffer = null;
      },
      frame(level) {
        if (vsr !== session) return Promise.reject(new Error('closed'));
        return invoke('vsrFrame', { key, level });
      }
    };
    vsr = session;
    // Hash only on open, off the UI thread. A superseded request must
    // never close a newer session after the inventory reply arrives.
    const decoder = engine === 'av1-p010' || engine === 'hevc-p010';
    session.ready = (decoder ? Promise.resolve({[engine]:{}}) : invoke('vsrInfo', {})).then(info => {
      const local = info[engine];
      if (vsr !== session || !local || local.verified === false ||
          ((engine === 'gaming' || engine === 'rtx-hdr') && local.verified !== true)) {
        throw new Error('Video component unavailable');
      }
      return invoke('vsrOpen', { key, size, engine, texture, peak });
    }).then(async () => {
      if (vsr !== session) throw new Error('GPU request superseded');
      if (texture) {
        input = new MediaStreamTrackGenerator({ kind: 'video' });
        writer = input.writable.getWriter();
        // getTextureStream resolves only after the host presents the first frame.
        const firstFrame = native.getTextureStream(key).then(result => {
          output = result.getVideoTracks()[0];
          if (vsr !== session) output?.stop();
          return output;
        }).catch(()=>null);
        stream = Promise.race([firstFrame, new Promise(resolve => { cancelFirstFrame = resolve; })]);
        await native.registerTextureStream(key, input);
        return null;
      }
      if (!session.buffer || vsr !== session) throw new Error('Video buffer unavailable');
      return session.buffer;
    });
    return session;
  }
  // This decoder and a post-processing engine can run concurrently.
  let independent = null;
  let installing, nextAttempt=0;
  const decoderStatus=()=>invoke('decoderStatus',{});
  const installDecoder=()=>installing??=(invoke('installDecoder',{}).finally(()=>{installing=null}));
  function openD3dDecoder(width, height, codec, probe = false, texture = false) {
    if (!probe && independent?.probe) independent.close();
    if (independent) throw new Error('Decoder in use');
    const key = crypto.randomUUID();
    const engine = codec === 'av1' ? 'av1-d3d11va' : 'hevc-d3d11va';
    texture=texture && !probe && typeof native.getTextureStream==='function' &&
      typeof MediaStreamTrackProcessor==='function';
    let stream,output,reader,cancelFirstFrame;
    const session = independent = {
      key, probe, buffer: null,
      async frame(level) {
        if (independent !== session) return Promise.reject(new Error('closed'));
        const shared=await invoke('vsrFrame', { key, level, independent: true, texture });
        if(shared!==true)return null;
        if(!reader){
          const track=await stream;
          if(!track||independent!==session)throw Error('Texture output unavailable');
          reader=new MediaStreamTrackProcessor({track,maxBufferSize:1}).readable.getReader();
        }
        const {value}=await reader.read();
        if(!value||independent!==session){value?.close();throw Error('Texture stream ended')}
        return value;
      },
      close() {
        if (independent !== session) return;
        independent = null;
        cancelFirstFrame?.(null);
        reader?.cancel().catch(()=>{});
        output?.stop();
        native.postMessage({ id: '', method: 'vsrClose', params: { key, independent: true } });
        if (session.buffer) native.releaseBuffer(session.buffer);
        session.buffer = null;
      }
    };
    session.ready = (async()=>{
        if(!probe && Date.now()>=nextAttempt && localStorage.getItem('syncstage_auto_decoder')!=='off' &&
            !(await decoderStatus()).installed && independent===session){
          nextAttempt=Date.now()+60000;
          await installDecoder();
        }
        if(independent!==session)throw Error('Decoder superseded');
        const enabled=await invoke('vsrOpen',{key,engine,size:[width,height,width,height],independent:true,texture});
        if(texture&&enabled&&independent===session){
          const firstFrame=native.getTextureStream(key).then(result=>{
            output=result.getVideoTracks()[0];
            if(independent!==session)output?.stop();
            return output;
          }).catch(()=>null);
          stream=Promise.race([firstFrame,new Promise(resolve=>{cancelFirstFrame=resolve;})]);
        }else texture=false;
        if (independent !== session || !session.buffer) throw new Error('Decoder unavailable');
        return session.buffer;
      })();
    return session;
  }
  window.addEventListener('pagehide', () => { vsr?.close(); independent?.close(); });
  native.addEventListener('sharedbufferreceived', event => {
    if (event.additionalData?.vsr) {
      const buffer = event.getBuffer();
      if (vsr && event.additionalData.vsr === vsr.key) vsr.buffer = buffer;
      else if (independent?.key === event.additionalData.vsr) independent.buffer = buffer;
      else native.releaseBuffer(buffer);
      return;
    }
    const s = sessions.get(event.additionalData?.sessionId);
    const buffer = event.getBuffer();
    if (!s) { native.releaseBuffer(buffer); return; }
    s.buffer = buffer;
    s.slotBytes = event.additionalData.slotBytes;
  });

  native.addEventListener('message', ({ data }) => {
    const s = sessions.get(data?.sessionId);
    if (!s) return;
    if (data.kind === 'encodedStats') {
      const { codec, encoder, encodeMs, width, height, fps, captureFps, targetBps, encodedBps, rateRejected, gpu3d, gpuProtected, paceCap, adaptiveVideo } = data;
      s.onStats({ codec, encoder, encodeMs, width, height, fps, captureFps, targetBps, encodedBps, rateRejected, gpu3d, gpuProtected, paceCap, adaptiveVideo });
      return;
    }
    if (data.kind === 'captureEnded') {
      s.onEnded?.(data.reason);
      // Explicit stop changes readyState synchronously and doesn't emit ended.
      // Chromium versions differ on ended delivery when a generator writer closes.
      const endedTrack = s.track?.readyState === 'live' && s.track;
      if (endedTrack) s.stopTrack();
      finish(s);
      if (endedTrack) endedTrack.dispatchEvent(new Event('ended'));
      return;
    }
    if (!['audioPacket', 'videoFrame', 'encodedFrame'].includes(data.kind)) return;
    const { slot, sequence } = data;
    try {
      if (!s.buffer) return;
      const bytes = new Uint8Array(s.buffer, s.slotBytes * slot, s.slotBytes);
      if (data.kind === 'encodedFrame') {
        s.onFrame({ ...data, bytes: bytes.slice(0, data.length) });
      } else if (data.kind === 'audioPacket') {
        // Consumers may retain the packet after returning; the slot is immediately reused.
        const packet = bytes.slice();
        for (const listener of listeners) listener(packet);
      } else if (!s.writing) {
        const { width, height, timestampUs, strideY, strideUV } = data;
        const frameBytes = Math.min(s.slotBytes, Math.floor((width * height * 3) / 2));
        const frameView = new Uint8Array(s.buffer, s.slotBytes * slot, frameBytes);
        const frame = new VideoFrame(frameView, {
          format: 'NV12', codedWidth: width, codedHeight: height, timestamp: timestampUs,
          layout: [{ offset: 0, stride: strideY }, { offset: strideY * height, stride: strideUV }],
          colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false },
        });
        try {
          s.writing = true;
          s.writer.write(frame).catch(() => stop(s)).finally(() => { s.writing = false; });
        } finally { frame.close(); }
      }
    } finally {
      native.postMessage({ id: '', method: 'releaseSlot', params: { sessionId: s.id, slot, sequence } });
    }
  });

  async function prepareCapture(params) {
    const result = await invoke('prepareCapture', params);
    prepared = result.ok ? { ...params } : null;
    return result;
  }

  function target(value, fallback) {
    return Math.round(typeof value === 'number' ? value : value?.exact ?? value?.ideal ?? value?.max ?? fallback);
  }

  devices.getDisplayMedia = async function(constraints) {
    const selection = prepared;
    prepared = null;
    if (!selection?.sourceId) return browserCapture(constraints);
    const video = constraints?.video;
    const track = new MediaStreamTrackGenerator({ kind: 'video' });
    captureTracks.add(track);
    const s = session('video');
    s.writer = track.writable.getWriter();
    const stopTrack = track.stop.bind(track);
    s.track = track;
    s.stopTrack = stopTrack;
    track.stop = () => { stopTrack(); void stop(s); };
    const timeout = setTimeout(() => { void stop(s); }, 10000);
    try {
      const res = await invoke('startVideoCapture', {
        sessionId: s.id, sourceId: selection.sourceId,
        width: target(video?.width, 1920), height: target(video?.height, 1080),
        fps: target(video?.frameRate, 30),
      });
      if (!res.ok) throw new DOMException(res.error, 'NotReadableError');
      return new MediaStream([track]);
    } catch (error) {
      track.stop();
      throw error;
    } finally { clearTimeout(timeout); }
  };

  async function startWasapiCapture(params) {
    const s = session('audio');
    audio = s;
    try {
      const result = await invoke('startWasapiCapture', { ...params, sessionId: s.id });
      if (!result.ok) finish(s);
      return result;
    } catch (error) { finish(s); throw error; }
  }

  Object.defineProperty(window, 'syncstageDesktop', { value: Object.freeze({
    isDesktop: true,
    appVersion,
    updateChannel,
    reportUpdate: (version,result) => invoke('reportUpdate', {version,result}),
    recoveryMode,
    profileUpgrade: (action, values) => invoke("profileUpgrade", {action, values}),
    windowsDisplayCapture: true,
    viewerDisplay: () => invoke('viewerDisplay', {}),
    viewerHdr: (action) => invoke('viewerHdr', {action}),
    viewerGpu: () => invoke('viewerGpu'),
    videoEngines: () => invoke('vsrInfo', {}),
    onRtxInstall: callback => subscribe('rtxInstall', callback),
    installRtx: () => invoke('installRtx', {}),
    removeRtx: () => invoke('removeRtx', {}),
    openRtxVideo,
    openD3dDecoder, decoderStatus, installDecoder,
    videoIdle: () => !independent && !vsr && ![...sessions.values()].some(s => s.kind === 'video' || s.kind === 'encoded'),
    openDisplaySettings: () => invoke('openDisplaySettings'),
    openVideoExtension: codec => invoke('openVideoExtension', { codec }),
    videoExtensions: () => invoke('videoExtensions', {}),
    openHdrDecoder: (width, height, codec) => openRtxVideo([width,height,width,height],
      codec === 'av1' ? 'av1-p010' : 'hevc-p010'),
    seatMouse: (action, session) => invoke('seatMouse', { action, session }),
    onSeatMouse: callback => subscribe('seatMouse', callback),
    configureVoiceKey: key => invoke('configureVoiceKey', { key }),
    shareHotkey: enabled => invoke('shareHotkey', { enabled }),
    onStopShare: callback => subscribe('stopShare', callback),
    onVoiceKey: callback => subscribe('voiceKey', event => callback(event.key, event.down)),
    setRefererRule(rule) {
      if (!rule || typeof rule.url !== 'string' || !/^https?:\/\//i.test(rule.url.trim())) return;
      try {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', origin + '/__internal/referer', false);
        xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.setRequestHeader('X-SyncStage-Token', token);
        xhr.send(JSON.stringify(rule));
      } catch {}
    },
    listCaptureSources: () => invoke('listCaptureSources', {}),
    captureCatalog: () => invoke('captureCatalog'),
    capturePreview: sourceId => invoke('capturePreview', {sourceId}),
    pickCaptureSource: () => invoke('pickCaptureSource'),
    discardCaptureSource: sourceId => invoke('discardCaptureSource', {sourceId}),
    prepareCapture,
    probeHardwareCodecs: options => invoke('probeHardwareCodecs', options),
    ocrHudImage: imageBase64 => invoke('ocrHudImage', { imageBase64 }),
    probeHevcEncoder: () => invoke('probeHevcEncoder'),
    getWindowCovered: () => invoke('getWindowCovered'),
    setVideoStandby(source, paused) {
      const sessionId = typeof source === 'string' ? source :
        Array.from(sessions.values()).find(s => s.track === source)?.id;
      if (sessionId) native.postMessage({ id: '', method: 'setVideoStandby', params: {sessionId, paused} });
    },
    onWindowClosing: callback => subscribe('windowClosing', callback),
    onWindowMinimized(callback) {
      minimizeListeners.add(callback);
      callback(minimized);
      return () => minimizeListeners.delete(callback);
    },
    async startEncodedCapture(params, onFrame, onStats, onEnded) {
      prepared = null;
      const s = { id: params.sessionId, kind: 'encoded', onFrame, onStats, onEnded };
      sessions.set(s.id, s);
      try {
        const result = await invoke('startEncodedCapture', params);
        if (!result.ok) throw new Error(result.error);
      } catch (e) { finish(s); throw e; }
    },
    hdrExperiment: () => invoke('hdrExperiment'),
    setCaptureHdr(sessionId, enabled) {
      native.postMessage({id:'',method:'setCaptureHdr',params:{sessionId,enabled}});
    },
    switchCaptureCodec(sessionId, codec) {
      native.postMessage({ id: '', method: 'switchCaptureCodec', params: { sessionId, codec } });
    },
    setCaptureBitrate(sessionId, bps) {
      native.postMessage({ id: '', method: 'setCaptureBitrate', params: { sessionId, bps } });
    },
    requestKeyframe(sessionId) {
      native.postMessage({ id: '', method: 'requestKeyframe', params: { sessionId } });
    },
    async stopEncodedCapture(sessionId) {
      const s = sessions.get(sessionId);
      if (s) finish(s);
      await invoke('stopVideoCapture', { sessionId });
    },
    startWasapiCapture,
    stopWasapiCapture: () => stop(audio),
    onWasapiPcm: callback => { listeners.add(callback); return () => listeners.delete(callback); },
    roomInvitation: action => invoke('roomInvitation', { action }),
    roomDevice: params => invoke('roomDevice', params),
    cinemaAccount: params => invoke('cinemaAccount', params),
    cinemaFriends: params => invoke('cinemaFriends', params),
    cinemaChat: params => invoke('cinemaChat', params),
    getLocalServerStatus: () => invoke('getLocalServerStatus', {}),
    startLocalServer: (params = {}) => invoke('startLocalServer', params),
    stopLocalServer: () => invoke('stopLocalServer', {}),
    checkForUpdate: () => invoke('checkForUpdate', {}),
    downloadAndInstallUpdate: () => invoke('downloadAndInstallUpdate', {}),
    confirmStartup: () => invoke('confirmStartup'),
    prepareUpdate: (version, packageId, background, fresh) => invoke('prepareUpdate', { version, packageId, background, fresh }),
    installPreparedUpdate: (version, reopen, automatic, snapshot) => invoke('installPreparedUpdate', { version, reopen, automatic, snapshot }),
    onUpdateProgress: callback => subscribe('updateProgress', callback),
    networkProfile: () => invoke('networkProfile', {}),
    detectPublicIp: () => invoke('detectPublicIp', {}),
    resolveStreamLocal: params => invoke('resolveStreamLocal', params),
    discoverLive: (source, query = '') => invoke('discoverLive', {source, query}),
    openPlatformLogin: platform => invoke('openPlatformLogin', { platform }),
    getPlatformLoginStatus: options => invoke('getPlatformLoginStatus', options),
    savePlatformCookie: (platform, cookie) => invoke('savePlatformCookie', { platform, cookie }),
    clearPlatformCookie: platform => invoke('clearPlatformCookie', { platform }),
    buildTimeshiftUrl,
    buildHlsDvrUrl,
    getTimeshiftProxyUrl: params => invoke('getTimeshiftProxyUrl', params),
    startLiveDanmaku: params => invoke('startLiveDanmaku', params),
    stopLiveDanmaku: slot => invoke('stopLiveDanmaku', { slot }),
    onLiveDanmaku(callback) {
      const single = subscribe('liveDanmaku', callback);
      const batch = subscribe('liveDanmakuBatch', ({ slot, items }) => {
        for (const item of items) callback({ kind: 'liveDanmaku', slot, item });
      });
      return () => { single(); batch(); };
    },
    onLiveDanmakuStatus: callback => subscribe('liveDanmakuStatus', callback),
    pickMoviesFolder: () => invoke('pickMoviesFolder', {}),
    openExternalUrl: async url => { await invoke('openExternalUrl', { url }); },
    openFirewallPorts: () => invoke('openFirewallPorts', {}),
  }) });
})();
