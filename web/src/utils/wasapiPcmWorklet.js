class WasapiPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap = 24000; // 0.5s stereo frames @ 48kHz
    this.left = new Float32Array(this.cap);
    this.right = new Float32Array(this.cap);
    this.rIdx = 0;
    this.wIdx = 0;
    this.count = 0;
    this.port.onmessage = (e) => {
      const data = e.data;
      if (!(data instanceof Float32Array)) return;
      const frames = data.length >> 1;
      for (let i = 0; i < frames; i++) {
        this.left[this.wIdx] = data[i * 2];
        this.right[this.wIdx] = data[i * 2 + 1];
        this.wIdx = (this.wIdx + 1) % this.cap;
        if (this.count < this.cap) {
          this.count++;
        } else {
          this.rIdx = (this.rIdx + 1) % this.cap;
        }
      }
      // 控制最大累积延迟不超过 ~90ms，防止音画缓慢漂移
      const maxLag = 4320;
      if (this.count > maxLag) {
        const drop = this.count - 1920;
        this.rIdx = (this.rIdx + drop) % this.cap;
        this.count -= drop;
      }
    };
  }
  process(_inputs, outputs) {
    const outL = outputs[0][0];
    const outR = outputs[0][1] || outL;
    if (!outL) return true;
    const n = outL.length;
    if (this.count >= n) {
      for (let i = 0; i < n; i++) {
        outL[i] = this.left[this.rIdx];
        if (outR !== outL) outR[i] = this.right[this.rIdx];
        this.rIdx = (this.rIdx + 1) % this.cap;
      }
      this.count -= n;
    } else {
      for (let i = 0; i < n; i++) {
        if (this.count > 0) {
          outL[i] = this.left[this.rIdx];
          if (outR !== outL) outR[i] = this.right[this.rIdx];
          this.rIdx = (this.rIdx + 1) % this.cap;
          this.count--;
        } else {
          outL[i] = 0;
          if (outR !== outL) outR[i] = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('wasapi-pcm-processor', WasapiPcmProcessor);
