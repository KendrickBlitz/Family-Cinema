import {
  DataTexture, LinearFilter, MeshBasicMaterial, RGBAFormat, type Texture
} from 'three';
import { PictureBudget, rtxSize, keepNative } from './pictureBudget';
import { reportRtx, type RtxState } from '../hooks/useRtxStatus';

const nativeStatus = {state:'native'} as const;
const minifiedStatus = {state:'minified'} as const;

type Session = ReturnType<NonNullable<NonNullable<Window['syncstageDesktop']>['openRtxVideo']>>;

// At most one frame in flight. No queues, extra decoder or second media clock.
// Keep drawing the normal screen while the feature is starting or unavailable.
export class RtxPass {
  private native = false;
  private input?: Texture;
  private source = '';
  private w = 0;
  private h = 0;
  private session?: Session;
  private buffer?: Uint8Array<ArrayBuffer>;
  private output?: DataTexture;
  private material?: MeshBasicMaterial;
  private budget = new PictureBudget();
  private busy = false;
  private ready = false;
  private started = 0;
  private submitted = -1;
  private seen = -1;
  private missed = 0;
  private lastFrame = 0;
  private interval = 1000/30;
  private stamp = 0;
  private lastReport = 0;
  private ms = 0;
  private failure?: RtxState;
  private resizedAt = 0;
  private viewW = 0;
  private viewH = 0;
  private serial = 0;

  private close() {
    this.serial++;
    this.session?.close();
    this.session = undefined;
    this.buffer = undefined;
    this.output?.dispose();
    this.material?.dispose();
    this.output = this.material = undefined;
    this.busy = this.ready = false;
  }

  release() {
    this.close();
    this.native = false;
    this.input = undefined;
    reportRtx({state:'idle'});
  }

  private fail(state:RtxState) {
    this.close();
    this.failure = state;
    reportRtx({state});
  }

  private init(w:number,h:number,viewW:number,viewH:number) {
    this.close();
    this.failure = undefined;
    this.w=w; this.h=h;
    this.viewW=viewW; this.viewH=viewH;
    this.resizedAt=0;
    this.budget = new PictureBudget();
    this.submitted=this.seen=-1;
    this.lastFrame=this.ms=this.lastReport=0;
    this.interval=1000/30;
    const open = window.syncstageDesktop?.openRtxVideo;
    const size=rtxSize(w,h,viewW,viewH);
    if (!open || typeof VideoFrame==='undefined') return this.fail('unsupported');
    if (!size) return this.fail('size');
    const [x,y]=size;
    const session=this.session=open([w,h,x,y]);
    this.started=performance.now();
    reportRtx({state:'loading'});
    session.ready.then(data=>{
      if (session!==this.session) return;
      this.buffer = new Uint8Array(data,0,w*h*4);
      const texture=this.output=new DataTexture(new Uint8Array(data,w*h*4,x*y*4),x,y,RGBAFormat);
      texture.flipY=true;
      texture.minFilter=texture.magFilter=LinearFilter;
      const material=this.material=new MeshBasicMaterial({map:texture,toneMapped:false,fog:false});
      material.defines={DECODE_VIDEO_TEXTURE:''};
    }).catch(()=>{ if (session===this.session) this.fail('unsupported'); });
  }

  private async submit(image:HTMLCanvasElement|HTMLVideoElement,protect:boolean) {
    const session=this.session!;
    const serial=this.serial;
    const start=this.started=performance.now();
    this.busy=true;
    this.missed=0;
    try {
      const frame = new VideoFrame(image,{timestamp:0});
      try {
        if (frame.visibleRect?.width!==this.w || frame.visibleRect.height!==this.h) {
          this.fail('size'); return;
        }
        await frame.copyTo(this.buffer!, {format:'RGBA'});
      } finally { frame.close(); }
      if (session!==this.session || serial!==this.serial) return;
      await session.frame(this.budget.level);
      if (session!==this.session || serial!==this.serial) return;
      const end=performance.now(), elapsed=end-start;
      this.budget.observe(elapsed,this.interval,this.missed,protect);
      if (this.budget.level<1) return this.fail('overload');
      // Never replace a more recent fallback frame with late VSR output.
      if (this.missed && elapsed>this.interval) {
        this.ready=false;
        return;
      }
      this.output!.needsUpdate=true;
      this.ready=true;
      this.stamp=end;
      this.ms=this.ms ? this.ms*.9+elapsed*.1 : elapsed;
      if (!this.lastReport || end-this.lastReport>1000) {
        this.lastReport=end;
        const {width,height}=this.output!.image;
        reportRtx({state:'active',level:this.budget.level,ms:Math.round(this.ms*10)/10,size:width+' × '+height});
      }
    } catch {
      if (session===this.session && serial===this.serial) this.fail('failed');
    } finally {
      if (session===this.session) this.busy=false;
    }
  }

  draw(input:Texture, w:number,h:number,viewW:number,viewH:number,protect:boolean,now:number) {
    // Keep the current state around the crossover to prevent a camera
    // movement of a few pixels from repeatedly restarting the NGX worker.
    if (protect && (keepNative(w,h,viewW,viewH) || (this.native && viewW<w*1.16))) {
      if (!this.native) {
        this.release();
        this.native=true;
      }
      reportRtx(viewW<w*.9 ? minifiedStatus : nativeStatus);
      return 'native' as const;
    }
    this.native=false;
    const image=input.image as HTMLCanvasElement|HTMLVideoElement;
    const video=image instanceof HTMLVideoElement ? image : null;
    const src=video?.currentSrc || '';
    if (input!==this.input || w!==this.w || h!==this.h || src!==this.source) {
      this.input=input; this.source=src;
      this.init(w,h,viewW,viewH);
    }
    if (this.failure) return null;
    if (this.viewW!==viewW || this.viewH!==viewH) {
      if (!this.resizedAt) this.resizedAt=now;
      if (now-this.resizedAt>800) {
        const next=rtxSize(w,h,viewW,viewH);
        if (this.output && next && (next[0]!==this.output.image.width || next[1]!==this.output.image.height))
          this.init(w,h,viewW,viewH);
        this.viewW=viewW; this.viewH=viewH; this.resizedAt=0;
      }
    } else this.resizedAt=0;
    if (!this.buffer || this.busy) {
      if (now-this.started>(this.buffer?1000:18000)) {this.fail('overload');return null;}
      if (!this.buffer) return null;
    }
    if (video?.seeking) {
      this.serial++; this.ready=false; this.submitted=-1;
      return null;
    }
    if (input.version!==this.seen) {
      this.seen=input.version;
      const delta=now-this.lastFrame;
      if (this.lastFrame && delta>4 && delta<75) this.interval+=.25*(delta-this.interval);
      this.lastFrame=now;
      if (this.busy) this.missed++;
    }
    if (this.busy && this.missed && now-this.started > this.interval) this.ready=false;
    if (!this.busy && input.version!==this.submitted) {
      this.submitted=input.version;
      void this.submit(image,protect);
    }
    if (!this.ready || !this.output || (this.busy && now-this.stamp>Math.max(75,3*this.interval))) return null;
    this.output.repeat.copy(input.repeat);
    this.output.offset.copy(input.offset);
    return this.material!;
  }
}
