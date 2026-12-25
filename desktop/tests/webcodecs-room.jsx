import React, { useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { Room, RoomEvent } from 'livekit-client';
import { useVoiceAndScreen } from '../../web/src/hooks/useVoiceAndScreen';
import { setScreenPreferences } from '../../web/src/hooks/useScreenWatching';
import { Theater3DStage } from '../../web/src/components/Theater3DStage';
import { probeVideoCodecCapabilities } from '../../web/src/utils/codecCapabilities';
import { DEFAULT_SCREEN_TRANSFORM } from '../../web/src/types';

const Lab=import.meta.env.RECEIVER_LAB?React.lazy(()=>import('./receiver-lab.jsx')):null;
const members = ['sender','viewer'].map((userId,i)=>({userId,nickname:userId,seatId:i+4,avatar:{hairStyle:i,accessory:"none",jacketColor:"#348c77",glowstickColor:"#ee7733"}}));
const noop = () => {};
let voice,
  root,
  drop = false,
  dropped = 0,
  encryptedPackets = 0,
  clearPackets = 0,
  pli = 0;
const audioTracks = new Map();
let reconnects=0, currentRoom;
let rtpVideo,
  glFrames = 0;
const clear = WebGL2RenderingContext.prototype.clear;
WebGL2RenderingContext.prototype.clear = function (...args) {
  glFrames++;
  return clear.apply(this, args);
};
const emit = Room.prototype.emit;
Room.prototype.emit = function (event, ...args) {
  if(event===RoomEvent.Connected)currentRoom=this;
  if (event === RoomEvent.Reconnected) reconnects++;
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
function Fixture({ url, token, passphrase, sender, required=!!passphrase }) {
  const video = useRef(null);
  const [spatial,setSpatial]=React.useState(false);
  const [allowed,allow]=React.useState(true);
  window.bench.allow=allow;
  window.bench.spatial=setSpatial;
  voice = useVoiceAndScreen({
    shareAllowed:allowed,
    livekitUrl: url,
    livekitToken: token,
    e2eePassphrase: passphrase,
    e2eeRequired: required,
    socket: null,
    screenVideoRef: video,
    screenSharerIdentity: 'sender',
    members,
    myUserId: sender ? 'sender' : 'viewer',
    spatialAudioEnabled: spatial, cinemaAudioEnabled: false, autoDucking: false,
    masterVoiceVolume: 1,
    screenAudioVolume: 1,
  });
  React.useEffect(()=>{
    if(voice.watching.background)window.bench.pauses++;
  },[voice.watching.background]);
  return (
    <main className={Lab?'room-shell':undefined}>
      <video ref={video} autoPlay muted playsInline />
      {Lab&&<React.Suspense fallback={null}><Lab voice={voice} sender={sender} video={video} members={members}/></React.Suspense>}
      <Theater3DStage
        decodedScreenRef={voice.decodedScreenRef}
        activeVideoRef={video}
        roomState={{ screenSharerIdentity: 'sender' }}
        renderPaused={voice.localPreviewSuspended || voice.watching.background}
        receiverIdle={voice.watching.active && voice.watching.mode!=='video'?voice.watching.mode:undefined}
        screenIdle={voice.watching.mode!=='video' || voice.audience.standby}
        members={members}
        myUserId={sender ? 'sender' : 'viewer'}
        activeSpeakers={[]}
        cameraMode="cinema"
        view={{distance:'标准',height:'居中'}}
        animateLights={false}
        houseLightsOn={false}
        nativeDanmaku={[]}
        socket={null}
        danmakuEnabled={false}
        danmakuOpacity={1}
        onChangeCameraMode={noop}
        onPickSeat={noop}
        onToggleFullscreen={noop}
      />
    </main>
  );
}
let previousRevision,submitted=0,measurePixel;
const errors = [];
window.addEventListener('error',e=>{if(errors.length<5)errors.push(e.message)});
window.chrome?.webview?.addEventListener('message', ({ data }) => {
  const reason = data.error || data.result?.error || (data.kind === 'captureEnded' && data.reason);
  if (reason) errors.push(reason);
});
window.bench = {
  submitted(gl,revision){
    if(previousRevision!==revision){submitted++;previousRevision=revision}
    if(measurePixel){
      const p=new Uint8Array(4);
      gl.readPixels(gl.drawingBufferWidth>>1,gl.drawingBufferHeight>>1,1,1,gl.RGBA,gl.UNSIGNED_BYTE,p);
      measurePixel(Array.from(p));measurePixel=null;
    }
  },
  drawPixel:()=>new Promise(resolve=>{
    measurePixel=resolve;
    setTimeout(()=>{if(measurePixel===resolve){measurePixel=null;resolve([0,0,0])}},500);
  }),
  join(opts) {
    root?.unmount();
    voice = null;
    root = createRoot(document.querySelector('#root'));
    root.render(<Fixture {...opts} />);
  },
  ready: () => !!voice?.connected,
  security:()=>({
    global:!!voice?.globalStop,
    ready:!!voice?.connected, encrypted:!!voice?.e2eeMediaActive, failed:!!voice?.e2eeError,
    sending:!!voice?.micEnabled, sharing:!!voice?.isScreenSharing, preparing:!!voice?.preparingShare,
    tracks:Object.fromEntries(Array.from(currentRoom?.localParticipant.trackPublications.values()??[],
      p=>[p.source,{encrypted:p.isEncrypted,enabled:p.track?.mediaStreamTrack.enabled}]))
  }),
  mute:()=>voice.setMicActive(false),
  localTest:value=>value?voice.startTest():voice.stopTest(),
  hold:value=>voice.setPtt(value),
  mode:mode=>voice.updateSettings({mode}),
  muteShare:(value)=>voice.setScreenAudioMuted(value),
  fail:()=>currentRoom.emit(RoomEvent.EncryptionError,new Error('simulated encryption error')),
  cancelStart:async()=>{
    const pending=voice.startScreenShare({audioMode:'none',resolution:'720p',videoCodec:'h264',fps:30,maxBitrateKbps:3000});
    await voice.stopScreenShare();
    return (await pending).ok;
  },
  reconnects: () => reconnects,
  covered:false, pauses:0,
  power:()=>({mode:voice.watching.mode,background:voice.watching.background,preview:voice.localPreviewSuspended,
    standby:voice.audience.standby,count:voice.audience.count,submitted,pauses:window.bench.pauses}),
  choose:mode=>voice.watching.choose(mode),
  preferences:setScreenPreferences,
  watchState: () => [voice.watching.mode,voice.watching.background,voice.audience.standby],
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
  output: () => [...document.querySelectorAll('audio')].filter(e=>e.srcObject&&!e.paused)
    .map(e=>({kind:e.dataset.qaAudio,time:e.currentTime,tracks:e.srcObject.getAudioTracks().length})),
  trackEnabled:source=>audioTracks.get(source)?.mediaStreamTrack.enabled===true,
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
      submitted,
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
