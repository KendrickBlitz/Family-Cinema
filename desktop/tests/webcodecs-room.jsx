import React, { useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { Room, RoomEvent } from 'livekit-client';
import { useVoiceAndScreen } from '../../web/src/hooks/useVoiceAndScreen';
import { Theater3DStage } from '../../web/src/components/Theater3DStage';
import { probeVideoCodecCapabilities } from '../../web/src/utils/codecCapabilities';
import { DEFAULT_SCREEN_TRANSFORM } from '../../web/src/types';

const members = [];
const noop = () => {};
let voice,
  root,
  drop = false,
  dropped = 0,
  encryptedPackets = 0,
  clearPackets = 0,
  pli = 0;
const audioTracks = new Map();
let rtpVideo,
  glFrames = 0;
const clear = WebGL2RenderingContext.prototype.clear;
WebGL2RenderingContext.prototype.clear = function (...args) {
  glFrames++;
  return clear.apply(this, args);
};
const emit = Room.prototype.emit;
Room.prototype.emit = function (event, ...args) {
  if (event === RoomEvent.TrackSubscribed && args[0].kind === 'video') rtpVideo = args[0];
  if (event === RoomEvent.TrackUnsubscribed && args[0] === rtpVideo) rtpVideo = undefined;
  if (event === RoomEvent.TrackSubscribed && args[0].kind === 'audio')
    audioTracks.set(args[1].source, args[0]);
  if (event === RoomEvent.TrackUnsubscribed && args[0] === audioTracks.get(args[1].source))
    audioTracks.delete(args[1].source);
  if (event === RoomEvent.DataReceived && args[3] === 'syncstage-webcodecs-video') {
    if (args[0][3] & 2) encryptedPackets++;
    else clearPackets++;
    if (drop) {
      drop = false;
      dropped++;
      return false;
    }
  }
  if (event === RoomEvent.DataReceived && args[3] === 'syncstage-webcodecs-pli') pli++;
  return emit.call(this, event, ...args);
};
function Fixture({ url, token, passphrase, sender }) {
  const video = useRef(null);
  voice = useVoiceAndScreen({
    livekitUrl: url,
    livekitToken: token,
    e2eePassphrase: passphrase,
    e2eeRequired: !!passphrase,
    socket: null,
    screenVideoRef: video,
    screenSharerIdentity: 'sender',
    members,
    myUserId: sender ? 'sender' : 'viewer',
    masterVoiceVolume: 1,
    screenAudioVolume: 1,
  });
  return (
    <main>
      <video ref={video} autoPlay muted playsInline />
      <Theater3DStage
        decodedScreenRef={voice.decodedScreenRef}
        activeVideoRef={video}
        roomState={{ screenSharerIdentity: 'sender' }}
        renderPaused={voice.localPreviewSuspended}
        members={members}
        myUserId={sender ? 'sender' : 'viewer'}
        activeSpeakers={members}
        cameraMode="focus"
        danmakuEnabled={false}
        danmakuOpacity={1}
        onChangeCameraMode={noop}
        onPickSeat={noop}
        onToggleFullscreen={noop}
      />
    </main>
  );
}
const errors = [];
window.chrome?.webview?.addEventListener('message', ({ data }) => {
  const reason = data.error || data.result?.error || (data.kind === 'captureEnded' && data.reason);
  if (reason) errors.push(reason);
});
window.bench = {
  join(opts) {
    root?.unmount();
    voice = null;
    root = createRoot(document.querySelector('#root'));
    root.render(<Fixture {...opts} />);
  },
  ready: () => !!voice?.connected,
  async start(codec) {
    const sources = await window.syncstageDesktop.listCaptureSources();
    const source = sources.find((s) => s.name === 'CinemaBench D3D11 controlled source');
    if (!source) throw Error('Capture fixture window missing');
    return voice.startScreenShare({
      sourceId: source.id,
      sourceName: source.name,
      audioMode: 'window',
      resolution: '1080p',
      fps: 60,
      maxBitrateKbps: 8000,
      videoCodec: codec,
      contentHint: 'motion',
      audioGain: 1,
      audioMuted: false,
      transform: DEFAULT_SCREEN_TRANSFORM,
    });
  },
  mic: () => voice.setMicActive(true),
  async audio() {
    const result = {};
    for (const [source, track] of audioTracks) {
      const report = [...(await track.receiver.getStats()).values()].find(
        (r) => r.type === 'inbound-rtp'
      );
      result[source] = report?.packetsReceived || 0;
    }
    return result;
  },
  async video() {
    const reports = await rtpVideo?.receiver.getStats();
    if (!reports) return {};
    const r = [...reports.values()].find((s) => s.type === 'inbound-rtp' && s.kind === 'video');
    if (!r) return {};
    return {
      width: r.frameWidth,
      height: r.frameHeight,
      frames: r.framesDecoded,
      codec: reports.get(r.codecId)?.mimeType,
    };
  },
  stop: () => voice.stopScreenShare(),
  drop: () => {
    drop = true;
  },
  errors: () => errors,
  caps: () => probeVideoCodecCapabilities(true),
  snapshot() {
    const surface = voice?.decodedScreenRef.current;
    if (!surface)
      return {
        notice: voice?.screenNotice,
        stats: voice?.screenCaptureInfo,
        clearPackets,
        encryptedPackets,
        pli,
      };
    const { canvas, revision } = surface;
    const sample = document.createElement('canvas');
    sample.width = 8;
    sample.height = 4;
    const ctx = sample.getContext('2d');
    ctx.drawImage(canvas, 0, 0, 8, 4);
    return {
      time: performance.now(),
      glFrames,
      revision,
      width: canvas.width,
      height: canvas.height,
      pixels: Array.from(ctx.getImageData(0, 0, 8, 4).data).filter((_, i) => i % 4 !== 3),
      stats: voice.screenCaptureInfo,
      dropped,
      clearPackets,
      encryptedPackets,
      pli,
      paused: voice.localPreviewSuspended,
    };
  },
  stagePixel: () =>
    new Promise((resolve) =>
      requestAnimationFrame(() => {
        const gl = document.querySelector('main canvas').getContext('webgl2');
        const p = new Uint8Array(4);
        gl.readPixels(
          gl.drawingBufferWidth >> 1,
          gl.drawingBufferHeight >> 1,
          1,
          1,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          p
        );
        resolve(Array.from(p));
      })
    ),
};
