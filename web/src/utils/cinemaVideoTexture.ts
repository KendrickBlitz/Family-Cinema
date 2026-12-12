import { LinearFilter, SRGBColorSpace, Texture } from 'three';

// Three r170's VideoTexture schedules a recursive callback that survives dispose().
// Use its WebGL video upload and colour path with one cancellable subscription.
export class CinemaVideoTexture extends Texture {
  readonly isVideoTexture = true;
  private pending: number | undefined;
  private dirty = true;
  private lastTime = -1;
  private lastUpload = -Infinity;
  private closed = false;

  private readonly video: HTMLVideoElement;
  constructor(video: HTMLVideoElement) {
    super(video);
    this.video = video;
    this.colorSpace = SRGBColorSpace;
    this.minFilter = this.magFilter = LinearFilter;
    this.generateMipmaps = false;
    video.addEventListener('loadeddata', this.invalidate);
    video.addEventListener('seeked', this.invalidate);
    if (typeof video.requestVideoFrameCallback === 'function') {
      this.pending = video.requestVideoFrameCallback(this.onFrame);
    }
  }

  private invalidate = () => { this.dirty = true; };
  private onFrame = () => {
    if (this.closed) return;
    this.dirty = true;
    this.pending = this.video.requestVideoFrameCallback(this.onFrame);
  };

  // Called by WebGLTextures once per visible render. currentTime advances even
  // when the compositor still holds the same decoded frame on a fast monitor.
  update(now = performance.now()) {
    const video = this.video;
    if (this.closed || video.readyState < 2) return;
    if (!this.dirty) {
      if (this.pending !== undefined && now - this.lastUpload < 120) return;
      if (video.currentTime === this.lastTime && (!video.srcObject || video.paused)) return;
    }
    this.lastTime = video.currentTime;
    this.lastUpload = now;
    this.dirty = false;
    this.needsUpdate = true;
  }

  override dispose() {
    this.closed = true;
    if (this.pending !== undefined) this.video.cancelVideoFrameCallback?.(this.pending);
    this.video.removeEventListener('loadeddata', this.invalidate);
    this.video.removeEventListener('seeked', this.invalidate);
    super.dispose();
  }
}
