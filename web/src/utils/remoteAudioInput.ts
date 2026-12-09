// Chromium needs a playing media element to feed received WebRTC audio into
// Web Audio. Keep this element private: LiveKit can unmute elements registered
// with track.attach() when it resumes playback. Only the mix may be audible.
export function createRemoteAudioInput(track: MediaStreamTrack) {
  const stream = new MediaStream([track]);
  const pump = new Audio();
  pump.muted = true;
  pump.defaultMuted = true;
  pump.volume = 0;
  pump.autoplay = true;
  pump.srcObject = stream;
  void pump.play().catch(() => {});
  return {
    stream,
    resume() {
      if (pump.paused) void pump.play().catch(() => {});
    },
    dispose() {
      pump.pause();
      pump.srcObject = null;
    },
  };
}
