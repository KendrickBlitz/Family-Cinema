class VoicePreviewRecorder extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.before = new Float32Array(processorOptions.frames);
    this.after = new Float32Array(processorOptions.frames);
    this.position = 0;
    this.done = false;
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.done = true;
    };
  }

  process(inputs) {
    if (this.done) return false;
    const [before, after] = inputs[0] ?? [];
    if (!before?.length || !after?.length) return true;
    const length = Math.min(before.length, after.length, this.before.length - this.position);
    this.before.set(before.subarray(0, length), this.position);
    this.after.set(after.subarray(0, length), this.position);
    this.position += length;
    if (this.position === this.before.length) {
      this.done = true;
      this.port.postMessage({ before: this.before, after: this.after },
        [this.before.buffer, this.after.buffer]);
      return false;
    }
    return true;
  }
}

registerProcessor('syncstage-voice-preview', VoicePreviewRecorder);
