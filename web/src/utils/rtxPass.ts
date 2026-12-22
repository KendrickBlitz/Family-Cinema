import {
  DataTexture, LinearFilter, MeshBasicMaterial, RGBAFormat, Texture
} from 'three';
import { recordUpload } from './cinemaVideoTexture';
import { hdrSignal, compatibleTexture, textureSize } from './textureTransport';
import { PictureBudget, rtxSize, keepNative } from './pictureBudget';
import { reportRtx, type RtxState } from '../hooks/useRtxStatus';

const nativeStatus = {state:'native'} as const;
const minifiedStatus = {state:'minified'} as const;

type Session = ReturnType<NonNullable<NonNullable<Window['syncstageDesktop']>['openRtxVideo']>>;

// At most one frame in flight. No queues, extra decoder or second media clock.
// Keep drawing the normal screen while the feature is starting or unavailable.
export class RtxPass {
  readonly engine:'rtx'|'gaming';
  private useTextures=true;
  private readonly sharedOnly:boolean;
  constructor(engine:'rtx'|'gaming'='rtx',sharedOnly=false) {
    this.engine=engine;
    this.sharedOnly=sharedOnly;
  }
  // The caller borrows this frame for a synchronous WebGPU import only.
  // The next exchange (or release) closes it.
  get sharedFrame(){return this.ready&&this.session?.texture?this.frame:undefined}
  completedTime=0;
  get transport(){return this.session?.texture?'gpu':'rgba'}
  private frame?: VideoFrame;
  private x=0;
  private y=0;
  private hdr = false;
  private native = false;
  private input?: Texture;
  private source = '';
  private w = 0;
  private h = 0;
  private session?: Session;
  private buffer?: Uint8Array<ArrayBuffer>;
  private output?: Texture;
  private material?: MeshBasicMaterial;
  private budget = new PictureBudget();
  private busy = false;
  private ready = false;
  private started = 0;
  private submitted = -1;
  completed = -1;
  private seen = -1;
  private missed = 0;
  private lastFrame = 0;
  private interval = 1000/30;
  private stamp = 0;
  private lastReport = 0;
  private ms = 0;
  private failure?: RtxState;
  get failed(){return this.failure}
  get initializing(){return !this.output && !this.failure && !!this.session}
  private resizedAt = 0;
  private viewW = 0;
  private viewH = 0;
  private serial = 0;

  private close() {
    this.serial++;
    this.session?.close();
    this.session = undefined;
    this.buffer = undefined;
    this.frame?.close();
    this.frame=undefined;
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

  private fallback(state:RtxState) {
    if (this.sharedOnly||!this.session?.texture) return this.fail(state);
    this.useTextures=false;
    this.init(this.w,this.h,this.viewW,this.viewH);
  }

  private init(w:number,h:number,viewW:number,viewH:number) {
    this.close();
    this.failure = undefined;
    this.hdr=false;
    this.w=w; this.h=h;
    this.viewW=viewW; this.viewH=viewH;
    this.resizedAt=0;
    this.budget = new PictureBudget();
    this.completed=this.submitted=this.seen=-1;
    this.lastFrame=this.ms=this.lastReport=0;
    this.interval=1000/30;
    const open = window.syncstageDesktop?.openRtxVideo;
    const size=rtxSize(w,h,viewW,viewH);
    if (!open || (this.engine==='gaming' && !window.syncstageDesktop?.videoEngines) || typeof VideoFrame==='undefined') return this.fail('unsupported');
    if (!size) return this.fail('size');
    // Keep the same output extent if the GPU transport falls back. Gaming SR
    // also needs even dimensions to keep its D3D video processor active.
    const even=!((w|h)&1);
    const gpu=this.useTextures && even;
    if(this.sharedOnly&&!gpu)return this.fail('size');
    const [x,y]=textureSize(size,even);
    this.x=x;this.y=y;
    const session=this.session=open([w,h,x,y],this.engine,gpu);
    this.started=performance.now();
    reportRtx({state:'loading'});
    session.ready.then(data=>{
      if (session!==this.session) return;
      if(this.sharedOnly&&(data||!session.texture||!session.exchange))return this.fail('unsupported');
      if(data) this.buffer = new Uint8Array(data,0,w*h*4);
      const texture=this.output=data
        ? new DataTexture(new Uint8Array(data,w*h*4,x*y*4),x,y,RGBAFormat)
        : new Texture();
      texture.onUpdate=()=>{ if(this.input)recordUpload(this.input,this.completed); };
      texture.generateMipmaps=false;
      texture.flipY=true;
      texture.minFilter=texture.magFilter=LinearFilter;
      const material=this.material=new MeshBasicMaterial({map:texture,toneMapped:false,fog:false});
      material.defines={DECODE_VIDEO_TEXTURE:''};
    }).catch(error=>{
      if(session!==this.session)return;
      if(String(error).includes('RTX_VSR_INACTIVE'))this.fail('unsupported');
      else this.fallback('unsupported');
    });
  }

  private async submit(image:HTMLCanvasElement|HTMLVideoElement,protect:boolean,mediaTime:number) {
    const session=this.session!;
    const serial=this.serial;
    const start=this.started=performance.now();
    this.busy=true;
    this.missed=0;
    try {
      const frame = new VideoFrame(image,{timestamp:Math.round(start*1000)});
      try {
        if (frame.visibleRect?.width!==this.w || frame.visibleRect.height!==this.h) {
          this.fail('size'); return;
        }
        if (hdrSignal(frame.colorSpace?.transfer)) {
          this.close();
          this.hdr=true;
          reportRtx({state:'native'});
          return;
        }
        if (session.texture && session.exchange) {
          const next=await session.exchange(frame,this.budget.level);
          if (session!==this.session || serial!==this.serial) {next.close();return}
          if (!compatibleTexture(next,this.x,this.y)) {
            next.close();
            return this.fallback('unsupported');
          }
          this.frame?.close();
          this.output!.image=this.frame=next;
        } else {
          await frame.copyTo(this.buffer!, {format:'RGBA'});
          if (session!==this.session || serial!==this.serial) return;
          await session.frame(this.budget.level);
          if (session!==this.session || serial!==this.serial) return;
        }
      } finally { frame.close(); }
      const end=performance.now(), elapsed=end-start;
      this.budget.observe(elapsed,this.interval,this.missed,protect);
      if (this.budget.level<1) return this.fallback('overload');
      // Never replace a more recent fallback frame with late VSR output.
      if (this.missed && elapsed>this.interval) {
        this.ready=false;
        return;
      }
      this.completed=this.submitted;
      this.completedTime=mediaTime;
      this.output!.needsUpdate=true;
      this.ready=true;
      this.stamp=end;
      this.ms=this.ms ? this.ms*.9+elapsed*.1 : elapsed;
      if (!this.lastReport || end-this.lastReport>1000) {
        this.lastReport=end;
        const {x:width,y:height}=this;
        reportRtx({state:'active',transport:this.transport,level:this.engine==='gaming'?undefined:this.budget.level,ms:Math.round(this.ms*10)/10,size:width+' × '+height});
      }
    } catch {
      if (session===this.session && serial===this.serial) this.fallback('failed');
    } finally {
      if (session===this.session) this.busy=false;
    }
  }

  draw(input:Texture, w:number,h:number,viewW:number,viewH:number,protect:boolean,now:number,mediaTime=now/1000) {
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
    if (this.hdr) return 'native' as const;
    if (this.failure) return null;
    if (this.viewW!==viewW || this.viewH!==viewH) {
      if (!this.resizedAt) this.resizedAt=now;
      if (now-this.resizedAt>800) {
        const next=rtxSize(w,h,viewW,viewH);
        const target=next && textureSize(next,!((w|h)&1));
        if (this.output && target && (target[0]!==this.x || target[1]!==this.y))
          this.init(w,h,viewW,viewH);
        this.viewW=viewW; this.viewH=viewH; this.resizedAt=0;
      }
    } else this.resizedAt=0;
    if (!this.output || this.busy) {
      if (now-this.started>(this.output?1000:18000)) {this.fallback('overload');return null;}
      if (!this.output) return null;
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
      void this.submit(image,protect,mediaTime);
    }
    if (!this.ready || !this.output || (this.busy && now-this.stamp>Math.max(75,3*this.interval))) return null;
    this.output.repeat.copy(input.repeat);
    this.output.offset.copy(input.offset);
    return this.material!;
  }
}
