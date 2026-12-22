import { CanvasTexture, LinearFilter, SRGBColorSpace, Texture, type MeshBasicMaterial } from 'three';

export const textureUploads=new WeakMap<HTMLCanvasElement,number>();
export let cinemaUploads = 0;
// The light sampler may upload a source before SR presents the same picture.
// Count a revision once even when both the source and the enhanced texture upload.
const uploadedVersion=new WeakMap<Texture,number>();
export function recordUpload(source:Texture,version=source.version) {
  if(version<0 || version<=(uploadedVersion.get(source)??-1))return;
  uploadedVersion.set(source,version);
  cinemaUploads++;
  if(source instanceof CinemaCanvasTexture) {
    const canvas=source.image;
    textureUploads.set(canvas,(textureUploads.get(canvas)??0)+1);
  }
}

// WebView2 uploads the decoded 2D canvas much faster to RGBA8 than SRGB8_ALPHA8.
// Keep the sRGB source metadata and decode the sampled pixels in both shaders.
export class CinemaCanvasTexture extends CanvasTexture {
  constructor(canvas: HTMLCanvasElement) {
    super(canvas);
    this.onUpdate = () => recordUpload(this);
    this.colorSpace = SRGBColorSpace;
    this.internalFormat = 'RGBA8';
    this.generateMipmaps = false;
    this.minFilter = LinearFilter;
  }
}

export function decodeScreenSRGB(texture: Texture) {
  return texture.colorSpace === SRGBColorSpace &&
    (texture instanceof CinemaCanvasTexture || 'isVideoTexture' in texture);
}

export function bindCinemaTexture(material: MeshBasicMaterial, texture: CinemaCanvasTexture | CinemaVideoTexture) {
  // Three sets this flag itself for video. Remove our canvas override on every
  // switch back to video so only one sRGB transfer is applied.
  if (texture instanceof CinemaCanvasTexture) {
    material.defines = { ...material.defines, DECODE_VIDEO_TEXTURE: '' };
  } else {
    delete material.defines?.DECODE_VIDEO_TEXTURE;
  }
  material.map = texture;
  material.needsUpdate = true;
}

// Three r170's VideoTexture schedules a recursive callback that survives dispose().
// Use its WebGL video upload and colour path with one cancellable subscription.
export class CinemaVideoTexture extends Texture {
  readonly isVideoTexture = true;
  private pending: number | undefined;
  private dirty = true;
  private lastTime = -1;
  private lastUpload = -Infinity;
  private lastPresented = -1;
  private lastDecoded = -1;
  private frameInterval = 1000/30;
  private lastCallback = -1;
  private prepared = false;
  private closed = false;
  private uploadedSrc = '';
  private uploadedTicket?: string;
  private nasTicket?: string;

  private readonly video: HTMLVideoElement;
  constructor(video: HTMLVideoElement) {
    super(video);
    this.video = video;
    this.colorSpace = SRGBColorSpace;
    this.minFilter = this.magFilter = LinearFilter;
    this.generateMipmaps = false;
    // Only hold a frame that Three actually uploaded, not just a decoded frame.
    this.onUpdate = () => {
      recordUpload(this);
      if (!this.uploadedSrc && !video.srcObject) this.uploadedSrc = video.currentSrc;
      this.uploadedTicket = this.nasTicket;
    };
    video.addEventListener('emptied', this.resetSource);
    video.addEventListener('loadeddata', this.invalidate);
    video.addEventListener('seeked', this.invalidate);
    if (typeof video.requestVideoFrameCallback === 'function') {
      this.pending = video.requestVideoFrameCallback(this.onFrame);
    }
  }

  private resetSource = () => {
    this.uploadedSrc = '';
    this.lastPresented = this.lastDecoded = this.lastCallback = -1;
    this.frameInterval = 1000/30;
    this.dirty = true;
  };

  // A seek can temporarily drop to HAVE_METADATA. Reuse the GPU texture until
  // seeked. Piped NAS seeks also recreate the URL but keep the same movie ticket.
  canHoldFrame(nasTicket?: string) {
    const v = this.video;
    if (this.closed || v.srcObject || v.error || !v.getAttribute('src')) return false;
    if (nasTicket) return nasTicket === this.uploadedTicket;
    return v.readyState === 1 && (v.seeking || v.paused) &&
      !!this.uploadedSrc && v.currentSrc === this.uploadedSrc;
  }

  private invalidate = () => { this.dirty = true; };
  private onFrame = (now:number, frame:VideoFrameCallbackMetadata) => {
    if (this.closed) return;
    const presented=frame?.presentedFrames;
    if (!presented || presented!==this.lastPresented) {
      // Keep only the newest frame. The browser's presentation clock handles
      // fractional refresh ratios without a second timer or an audio delay.
      if(this.lastCallback>=0 && now>this.lastCallback && now-this.lastCallback<250)
        this.frameInterval += .2*(now-this.lastCallback-this.frameInterval);
      this.lastCallback=now;
      this.lastPresented=presented;
      this.dirty=true;
    }
    this.pending = this.video.requestVideoFrameCallback(this.onFrame);
  };

  // Light capture and the main picture are separate renderer.render() calls.
  // Advance the texture only once, even on live sources without frame callbacks.
  prepareFrame(now: number, nasTicket?: string) {
    this.nasTicket = nasTicket;
    this.prepared = false;
    this.update(now);
    this.prepared = true;
  }

  // Called by WebGLTextures once per visible render. currentTime advances even
  // when the compositor still holds the same decoded frame on a fast monitor.
  update(now = performance.now()) {
    const video = this.video;
    if (this.closed || this.prepared || video.readyState < 2) return;
    if (!this.dirty) {
      const elapsed=now-this.lastUpload;
      if (this.pending !== undefined && elapsed < Math.max(65,3*this.frameInterval)) return;
      if (video.currentTime === this.lastTime && (!video.srcObject || video.paused)) return;
      // If callbacks are missing, a high-refresh display may advance
      // currentTime many times per decoded frame. Gate on actual frame count.
      if (video.getVideoPlaybackQuality) {
        const {totalVideoFrames,droppedVideoFrames}=video.getVideoPlaybackQuality();
        const decoded=totalVideoFrames-droppedVideoFrames;
        if (decoded>0 && decoded===this.lastDecoded && elapsed<250) return;
        this.lastDecoded=decoded;
      }
    }
    this.lastTime = video.currentTime;
    this.lastUpload = now;
    this.dirty = false;
    this.needsUpdate = true;
  }

  override dispose() {
    this.closed = true;
    if (this.pending !== undefined) this.video.cancelVideoFrameCallback?.(this.pending);
    this.video.removeEventListener('emptied', this.resetSource);
    this.video.removeEventListener('loadeddata', this.invalidate);
    this.video.removeEventListener('seeked', this.invalidate);
    super.dispose();
  }
}
