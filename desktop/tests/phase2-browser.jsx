import { receiveScreen, VIDEO_TOPIC } from '../../web/src/utils/webcodecsScreen';
import React, { useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { Room, RoomEvent, ExternalE2EEKeyProvider } from 'livekit-client';
import { useVoiceAndScreen } from '../../web/src/hooks/useVoiceAndScreen';
import { Theater3DStage } from '../../web/src/components/Theater3DStage';
import { DEFAULT_SCREEN_TRANSFORM } from '../../web/src/types';
import { probeVideoCodecCapabilities } from '../../web/src/utils/codecCapabilities';

const f = window.fixture,
  desktop = window.syncstageDesktop,
  members = [],
  noop = () => {};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function assert(value, label) {
  if (!value) throw Error(label);
}
async function until(get, label, ms = 10000) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    const value = await get();
    if (value) return value;
    await delay(50);
  }
  throw Error(label);
}
async function report(event, value) {
  const res = await fetch(f.report, {
    method: 'POST',
    body: JSON.stringify({ event, value }),
  });
  if (!res.ok) throw Error('Fixture controller: ' + (await res.text()));
}

const encrypted = new URLSearchParams(location.search).has('encrypted');
const audioReceivers = new Map();
let audioContext;
const emitRoomEvent = Room.prototype.emit;
Room.prototype.emit = function (event, ...args) {
  if (event === RoomEvent.TrackSubscribed) {
    const [track, pub, participant] = args;
    if (track.kind === 'audio') {
      audioContext ??= new AudioContext();
      void audioContext.resume();
      const source = audioContext.createMediaStreamSource(new MediaStream([track.mediaStreamTrack]));
      const analyser = audioContext.createAnalyser();
      const silent = audioContext.createGain();
      silent.gain.value = 0;
      analyser.fftSize = 512;
      source.connect(analyser).connect(silent).connect(audioContext.destination);
      audioReceivers.set(participant.identity + '/' + pub.source, { track, source, analyser, silent, energy: 0, buffer: new Float32Array(512) });
    }
  } else if (event === RoomEvent.TrackUnsubscribed && args[0].kind === 'audio') {
    const name = args[2].identity + '/' + args[1].source;
    const entry = audioReceivers.get(name);
    if (entry?.track === args[0]) {
      entry.source.disconnect(); entry.analyser.disconnect(); entry.silent.disconnect();
      audioReceivers.delete(name);
    }
  }
  return emitRoomEvent.call(this, event, ...args);
};
setInterval(() => {
  for (const entry of audioReceivers.values()) {
    entry.analyser.getFloatTimeDomainData(entry.buffer);
    for (const sample of entry.buffer) entry.energy += sample * sample / entry.buffer.length;
  }
}, 100);
async function audioSamples() {
  const samples = {};
  for (const [name, entry] of audioReceivers) {
    const stats = [...(await entry.track.receiver.getStats()).values()].find(r => r.type === 'inbound-rtp' && r.kind === 'audio');
    if (stats) samples[name] = { packets: stats.packetsReceived, energy: entry.energy };
  }
  return samples;
}
let app,
  receiver,
  publication,
  glClears = 0;
let sender;
const addTransceiver = RTCPeerConnection.prototype.addTransceiver;
RTCPeerConnection.prototype.addTransceiver = function (track, options) {
  const t = addTransceiver.call(this, track, options);
  if (track?.kind === 'video') sender = t.sender;
  return t;
};
const originalClear = WebGL2RenderingContext.prototype.clear;
WebGL2RenderingContext.prototype.clear = function (...args) {
  glClears++;
  return originalClear.apply(this, args);
};
function Sender() {
  const ref = useRef(null);
  app = useVoiceAndScreen({
    livekitUrl: f.url,
    livekitToken: f.sender,
    e2eePassphrase: encrypted ? f.key : '',
    e2eeRequired: encrypted,
    socket: null,
    screenVideoRef: ref,
    members,
    myUserId: 'bench',
    masterVoiceVolume: 1,
    screenAudioVolume: 1,
    spatialAudioEnabled: false,
    cinemaAudioEnabled: false,
    autoDucking: false,
  });
  return (
    <>
      <video id="preview" ref={ref} muted autoPlay width={64} height={36} />
      <div style={{ width: 1100, height: 640 }}>
        <Theater3DStage
          renderPaused={app.localPreviewSuspended}
          decodedScreenRef={app.decodedScreenRef}
          activeVideoRef={ref}
          roomState={{
            screenSharerIdentity: app.isScreenSharing ? 'bench' : null,
          }}
          members={members}
          myUserId="bench"
          activeSpeakers={members}
          cameraMode="seat"
          latestReaction={null}
          latestMessage={null}
          danmakuEnabled={false}
          danmakuOpacity={1}
          isFullscreen={false}
          onToggleFullscreen={noop}
          onChangeCameraMode={noop}
          onPickSeat={noop}
        />
      </div>
    </>
  );
}
let decodedScreen, wireCodec, wireEncrypted, streamId;
async function stats() {
  if (decodedScreen) return {
    streamId, framesDecoded: decodedScreen.revision,
    timestamp: performance.now(), mimeType: wireCodec, frameWidth: decodedScreen.canvas.width,
    frameHeight: decodedScreen.canvas.height,
  };
  if (!receiver?.receiver) return;
  const reports = await receiver.receiver.getStats();
  const inbound = [...reports.values()].find(
    (r) =>
      r.type === 'inbound-rtp' && r.kind === 'video' && r.framesDecoded > 0,
  );
  if (inbound) return { ...inbound, mimeType: reports.get(inbound.codecId)?.mimeType };
}
function decodedPixels() {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 9;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(decodedScreen?.canvas || receiver.attachedElements[0], 0, 0, 16, 9);
  return ctx.getImageData(0, 0, 16, 9).data;
}
async function stream(source, codec, resolution = '1080p', checkBackup = false) {
  await remote('reset');
  const result = await app.startScreenShare({
    sourceId: source.id,
    sourceName: source.name,
    audioMode: 'system_no_self',
    resolution,
    fps: 60,
    maxBitrateKbps: 8000,
    videoCodec: codec,
    contentHint: 'motion',
    audioGain: 1,
    audioMuted: false,
    transform: DEFAULT_SCREEN_TRANSFORM,
  });
  assert(result.ok, result.error);
  if (result.notice) await report('log', { source: source.kind, notice: result.notice });
  await until(() => remote('stats'), checkBackup ? 'H.264-only receiver did not decode the backup track' : 'Receiver did not decode ' + codec);
  assert(
    (await remote("encrypted")) === encrypted,
    'Wrong encrypted publication state',
  );
  if (checkBackup) {
    const inbound = await remote('stats');
    assert(inbound.mimeType?.toLowerCase() === 'video/h264', 'H.264-only peer received ' + inbound.mimeType);
    const livekitClient = await remote('clientVersion');
    assert(livekitClient === '2.15.4', 'Expected the legacy receiver SDK');
    await report('log', { backupCodec: inbound.mimeType, encrypted, decoded: inbound.framesDecoded, livekitClient });
    await app.stopScreenShare();
    return;
  }
  await delay(5500);
  const pixels = await remote("pixels");
  const firstAudio = { ...await audioSamples(), ...await remote("audio") };
  const a = await remote("stats"),
    start = Date.now(),
    clears = glClears;
  await delay(8500);
  const end = Date.now(),
    b = await remote("stats"),
    info = app.screenCaptureInfo;
  assert((a.streamId ?? a.ssrc) === (b.streamId ?? b.ssrc), 'Screen stream changed');
  assert(
    (await remote("pixels")).some((v, i) => Math.abs(v - pixels[i]) > 4),
    'Decoded game image did not change',
  );
  if (sender?.track?.readyState === 'live') {
    const sent = await sender.getStats();
    const out = [...sent.values()].find(
      (r) => r.type === 'outbound-rtp' && r.kind === 'video' && r.framesEncoded,
    );
    if (out) await report('log', {
      sourceSettings: sender.track.getSettings(),
      sourceStats: sent.get(out.mediaSourceId),
      fmtp: sent.get(out.codecId)?.sdpFmtpLine,
      limitation: out.qualityLimitationReason,
    });
  }
  const row = {
    source: source.kind,
    encrypted,
    start,
    end,
    receivedFPS: +(
      (1000 * (b.framesDecoded - a.framesDecoded)) /
      (b.timestamp - a.timestamp)
    ).toFixed(1),
    dropped: b.framesDropped === undefined ? null : b.framesDropped - a.framesDropped,
    width: b.frameWidth,
    height: b.frameHeight,
    codec: info.codec,
    receiverCodec: b.mimeType,
    senderFPS: info.fps,
    senderWidth: info.width,
    senderHeight: info.height,
    encoder: info.encoder,
    hardwareHevcEncoder: await desktop.probeHevcEncoder?.(),
    encodeMs: info.encodeMs,
    glClears: glClears - clears,
    paused: app.localPreviewSuspended,
    attached: !!document.querySelector('#preview').srcObject,
    audio: {},
  };
  const lastAudio = { ...await audioSamples(), ...await remote("audio") };
  for (const name of ['bench/microphone', 'subscriber/microphone', 'bench/screen_share_audio']) {
    row.audio[name] = {
      packets: (lastAudio[name]?.packets || 0) - (firstAudio[name]?.packets || 0),
      energy: (lastAudio[name]?.energy || 0) - (firstAudio[name]?.energy || 0),
    };
  }
  await report('sample', row);
  await app.stopScreenShare();
  await until(() => !app.isScreenSharing, 'Share did not stop');
}
async function audioChecks(sources) {
  const tone = sources.find((s) => s.name === 'Phase 2 loopback tone');
  assert(tone, 'Missing ffplay tone window');
  const own = sources.find((s) => s.name.startsWith('SyncStage 3D'));
  assert(
    own &&
      !(await desktop.startWasapiCapture({ mode: 'window', sourceId: own.id }))
        .ok,
    'Self-window isolation',
  );
  // Distinguish the external 500 Hz source from audio produced by this renderer.
  const ctx = new AudioContext({ sampleRate: 48000 });
  const ownTone = ctx.createOscillator(),
    gain = ctx.createGain();
  ownTone.frequency.value = 6750;
  gain.gain.value = 0;
  ownTone.connect(gain).connect(ctx.destination);
  await ctx.resume();
  ownTone.start();
  function amplitude(samples, hz) {
    let re = 0,
      im = 0;
    for (let i = 0; i < 960; i++) {
      const phase = (2 * Math.PI * hz * i) / 48000;
      re += samples[i * 2] * Math.cos(phase);
      im += samples[i * 2] * Math.sin(phase);
    }
    return [re / 480, im / 480];
  }
  for (const mode of ['window', 'system_no_self']) {
    gain.gain.value = 0;
    let heard = 0,
      externalPower = 0,
      ownRe = 0,
      ownIm = 0;
    const off = desktop.onWasapiPcm((bytes) => {
      if (bytes.byteLength !== 7680) heard = -Infinity;
      else {
        const pcm = new Float32Array(bytes.buffer, bytes.byteOffset, 1920);
        const external = Math.hypot(...amplitude(pcm, 500));
        if (external > 0.0001) {
          heard++;
          externalPower += external ** 2;
          // 6750 Hz completes exactly 135 cycles per packet. Coherent averaging
          // distinguishes our marker from unrelated audio in the system mix.
          const [re, im] = amplitude(pcm, 6750);
          ownRe += re;
          ownIm += im;
        }
      }
    });
    try {
      const started = await desktop.startWasapiCapture({
        mode,
        sourceId: tone.id,
      });
      assert(started.ok, mode + ' ' + started.error);
      await until(() => heard >= 50, 'Missing external reference tone');
      const markerRatio = () =>
        Math.max(1e-12, Math.hypot(ownRe, ownIm)) /
        Math.sqrt(heard * externalPower);
      const quietMarkerDb = 20 * Math.log10(markerRatio());
      gain.gain.value = 0.015;
      heard = externalPower = ownRe = ownIm = 0;
      await until(
        () => heard >= 100,
        'Missing audible 7680-byte packets: ' + mode,
      );
      await report('log', {
        mode,
        audiblePackets: heard,
        bytes: 7680,
        quietMarkerDb,
        ownToneDbRelative: 20 * Math.log10(markerRatio()),
      });
    } finally {
      off();
      await desktop.stopWasapiCapture();
    }
  }
  ownTone.stop();
  await ctx.close();
  await desktop.prepareCapture({ sourceId: tone.id, audioMode: 'none' });
  const [track] = (
    await navigator.mediaDevices.getDisplayMedia({
      video: { width: 1280, height: 720, frameRate: 15 },
    })
  ).getVideoTracks();
  let ended = false;
  track.onended = () => {
    ended = true;
  };
  await report('closeTone');
  await until(
    () => ended && track.readyState === 'ended',
    'Window close did not end generated track',
  );
}
async function run() {
  // Chromium exposes hardware-identifying RTP stats only during device capture.
  // The runner supplies a synthetic microphone in its disposable profile.
  const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
  const sources = await desktop.listCaptureSources();
  const game = sources.find(
    (s) => s.name === 'CinemaBench D3D11 controlled source',
  );
  const screen = sources.find((s) => s.kind === 'screen');
  assert(sources[0]?.kind === 'screen', 'Monitor ordering');
  assert(
    game && screen,
    'Missing game or monitor: ' + sources.map((s) => s.name),
  );
  for (const s of sources) {
    assert(
      s.id.match(/^(window|screen):\d+:0$/) &&
        s.thumbnailDataUrl.startsWith('data:image/'),
      'Invalid source ' +
        s.id +
        ' ' +
        s.name +
        ' thumbnail bytes ' +
        s.thumbnailDataUrl.length,
    );
    const img = new Image();
    img.src = s.thumbnailDataUrl;
    await img.decode();
    assert(img.width === 320 && img.height === 180, 'Wrong thumbnail size');
    if (s.kind === 'window')
      assert(s.appIconDataUrl.startsWith('data:image/'), 'Missing window icon');
  }
  if (!encrypted) {
    const prep = await desktop.prepareCapture({
      sourceId: null,
      audioMode: 'none',
    });
    assert(prep.ok && prep.wasapiAvailable, 'Preparation contract');
    const rejected = await navigator.mediaDevices
      .getDisplayMedia({ video: false })
      .then(
        (stream) => {
          stream.getTracks().forEach((t) => t.stop());
          return false;
        },
        () => true,
      );
    assert(
      rejected,
      'Null source failed to delegate invalid constraints to the browser',
    );
    await report('log', {
      monitors: sources.filter((s) => s.kind === 'screen').length,
      runtime: navigator.userAgent,
      windows: sources.filter((s) => s.kind === 'window').length,
    });
    await audioChecks(sources);
  }
  const caps = await probeVideoCodecCapabilities(encrypted);
  await report('log', {
    encrypted,
    hevc: caps.h265,
    av1: caps.av1,
    send: RTCRtpSender.getCapabilities('video').codecs.map((c) => c.mimeType),
  });
  const receiverCodecs = await remote('connect', encrypted);
  await report('log', { encrypted, receiverCodecs });
  createRoot(document.querySelector('#root')).render(<Sender />);
  await until(
    () => app?.connected && (!encrypted || app.e2eeMediaActive),
    'Sender room connection',
  );
  await app.setMicActive(true);
  if (!encrypted) await report('startAudioReference');
  await report('background');
  if (encrypted) {
    await stream(game, 'h265');
    await stream(screen, 'h265', '1440p');
    await remote('h264Only');
    await stream(game, 'h264', '1080p', true);
  } else {
    await stream(game, 'auto');
  }
  await remote("disconnect");
  mic.getTracks().forEach((t) => t.stop());
  if (encrypted) await report('done');
  else location.search = '?encrypted';
}
async function remote(method, arg) {
  const res = await fetch(f.report, { method: 'POST', body: JSON.stringify({ event: 'receiver', value: { method, arg } }) });
  if (!res.ok) throw Error(await res.text());
  return res.json();
}
async function connectReceiver(encrypted, sdk = { Room, ExternalE2EEKeyProvider }) {
  const provider = new sdk.ExternalE2EEKeyProvider();
  const options = encrypted
    ? {
        e2ee: {
          keyProvider: provider,
          worker: new Worker(sdk.version === '2.15.4' ? './legacy-worker.js' : './worker.js'),
        },
      }
    : {};
  const peer = new sdk.Room({ adaptiveStream: false, ...options });
  if (encrypted) {
    await provider.setKey(f.key);
    await peer.setE2EEEnabled(true);
  }
  peer.on(RoomEvent.TrackSubscribed, (track, pub) => {
    if (track.kind === 'audio') {
      const el = track.attach();
      el.muted = true;
      document.body.append(el);
      void el.play();
    }
    if (track.kind === 'video') {
      receiver = track;
      publication = pub;
      const el = track.attach();
      el.muted = true;
      el.width = 64;
      document.body.append(el);
      void el.play();
    }
  });
  peer.on(RoomEvent.TrackUnsubscribed, (track) => {
    if (receiver === track) { receiver = null; publication = null; }
    track.detach().forEach((el) => el.remove());
  });
  if (sdk.version !== '2.15.4') {
    peer.on(RoomEvent.DataReceived, (data, sender, _kind, topic) => {
      if (topic !== VIDEO_TOPIC || sender?.identity !== 'bench') return;
      wireCodec = data[2] === 1 ? 'video/h265' : 'video/av1';
      wireEncrypted = Boolean(data[3] & 2);
      streamId = new DataView(data.buffer, data.byteOffset).getUint32(24);
    });
    const stop = receiveScreen(peer, encrypted ? f.key : '', () => 'bench',
      surface => { decodedScreen = surface; }, msg => report('log', msg));
    peer.once(RoomEvent.Disconnected, stop);
  }
  await peer.connect(f.url, f.receiver);
  await peer.localParticipant.setMicrophoneEnabled(true);
  return peer;
}
if (new URLSearchParams(location.search).has('receiver')) {
  let peer;
  let legacySdk;
  const methods = {
    connect: async encrypted => {
      peer = await connectReceiver(encrypted);
      return [...new Set(RTCRtpReceiver.getCapabilities('video').codecs.map(c => c.mimeType))];
    },
    h264Only: async () => {
      await peer.disconnect();
      // Model a receiver which can negotiate H.264 as its only video codec.
      const h264 = RTCRtpReceiver.getCapabilities('video').codecs.filter(c => c.mimeType.toLowerCase() === 'video/h264');
      assert(h264.length, 'Receiver has no H.264 decoder');
      for (const method of ['createAnswer', 'createOffer']) {
        const original = RTCPeerConnection.prototype[method];
        RTCPeerConnection.prototype[method] = function (...args) {
          for (const t of this.getTransceivers()) {
            if (t.receiver.track.kind === 'video') t.setCodecPreferences(h264);
          }
          return original.apply(this, args);
        };
      }
      legacySdk = await import('phase2-legacy-client');
      peer = await connectReceiver(true, legacySdk);
    },
    disconnect: async () => { await peer?.disconnect(); audioReceivers.clear(); },
    reset: () => { decodedScreen = receiver = publication = null; },
    stats, audio: audioSamples, pixels: () => Array.from(decodedPixels()),
    clientVersion: () => legacySdk?.version,
    encrypted: () => decodedScreen ? wireEncrypted : publication?.isEncrypted,
  };
  const control = new WebSocket(f.rpc);
  control.onmessage = async ({ data }) => {
    const { id, method, arg } = JSON.parse(data);
    try {
      if (!Object.hasOwn(methods, method)) throw Error('Unknown receiver method');
      control.send(JSON.stringify({ id, result: await methods[method](arg) }));
    } catch (error) { control.send(JSON.stringify({ id, error: String(error) })); }
  };
} else {
  run().catch((e) => report('error', String(e.stack || e)));
}
