// One output path per remote microphone. Screen-share audio uses its own mixer.
export function createVoicePlayback(ctx: BaseAudioContext, output: AudioNode) {
  const input = ctx.createGain();
  input.channelCountMode = 'explicit';
  input.channelCount = 1;
  input.channelInterpretation = 'speakers';
  let panner: PannerNode | undefined;
  input.connect(output);

  function update(volume: number, position?: readonly number[], distance=.75) {
    input.gain.value = Math.max(0, Math.min(2, volume));
    if (position) {
      if (!panner) {
        panner = ctx.createPanner();
        panner.panningModel = 'HRTF';
        panner.distanceModel = 'inverse';
        panner.refDistance = 2;
        panner.maxDistance = 25;
        input.disconnect(output);
        input.connect(panner);
        panner.connect(output);
      }
      panner.rolloffFactor=distance;
      panner.positionX.value = position[0];
      panner.positionY.value = position[1];
      panner.positionZ.value = position[2];
    } else if (panner) {
      input.disconnect(panner);
      panner.disconnect();
      panner = undefined;
      input.connect(output);
    }
  }

  return { input, update, disconnect() { input.disconnect(); panner?.disconnect(); } };
}
