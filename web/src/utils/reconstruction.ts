import type { PictureOptions } from './picture';

// Receiver-local measurements only. Never feed display throttling back into ABR.
export type ScreenSample = {fps:number; bitsPerPixel:number};
export class ScreenMeter {
  private count=0;
  private start=0;
  private bytes=0;
  private codec='';
  private width=0;
  private height=0;
  private initial=true;
  sample?:ScreenSample;
  add(now:number,bytes:number,w:number,h:number,codec:string) {
    if(codec!==this.codec || this.width!==w || this.height!==h || now-this.start>1800){
      this.codec=codec;this.width=w;this.height=h;
      this.initial=true;
      this.start=now;
      this.count=this.bytes=0;
      this.sample=undefined;
    }
    this.count++;
    this.bytes+=bytes;
    if(now-this.start<850 || this.count<4)return;
    const fps=(this.count-Number(this.initial))*1000/(now-this.start);
    this.initial=false;
    const factor=codec==='h264'?1.45:codec==='h265'?1.2:1;
    const bits=this.bytes*8/(this.count*w*h*factor);
    this.sample={fps,bitsPerPixel:this.sample ? this.sample.bitsPerPixel*.55+bits*.45 : bits};
    this.count=this.bytes=0;
    this.start=now;
  }
  reset(){this.codec='';this.sample=undefined}
}

// Stable identities let the picture pass reuse its target on every repeated render.
const upscale:PictureOptions={scale:true,sharpness:68,noise:22,deband:0,reconstruct:true};
const restore:PictureOptions={scale:true,sharpness:25,noise:12,deband:0,reconstruct:true};
const clean:PictureOptions={scale:true,sharpness:26,noise:8,deband:0,reconstruct:true};
export const strategies={
  original:{filter:null,label:'保留原画'},
  distant:{filter:null,label:'远景抗锯齿'},
  compressed:{filter:restore,label:'压缩细节修复'},
  enlargement:{filter:upscale,label:'边缘重建'},
  clear:{filter:clean,label:'轻度放大'},
  protected:{filter:null,label:'流畅优先'},
} as const;

export class Reconstruction {
  private id=-1;
  private last=0;
  private start=0;
  private frames=0;
  private late=0;
  private slow=0;
  private until=0;
  private compressed=true;
  reset(){this.id=-1;this.until=0}
  choose(now:number,id:number,width:number,height:number,viewW:number,viewH:number,
         sample?:ScreenSample){
    if(this.id!==id || now-this.last>500){
      this.id=id;
      this.start=this.last=now;
      this.frames=this.late=this.slow=0;
      this.compressed=true;
    }
    // Observe renderer cadence, not the source FPS. An idle slide is not overload.
    if(now>this.last){
      this.frames++;
      if(now-this.last>21)this.late++;
      this.last=now;
    }
    if(now-this.start>=1000){
      const overloaded=this.late>this.frames*.18;
      this.slow=overloaded?this.slow+1:0;
      if(this.slow>=2){this.until=now+10000;this.slow=0}
      this.start=now;
      this.frames=this.late=0;
    }
    const fit=Math.min(viewW/width,viewH/height);
    if(sample){
      this.compressed=sample.bitsPerPixel<(this.compressed ? .065 : .048);
    }
    if(fit<.89)return strategies.distant;
    if(now<this.until || width*height>3686400)return strategies.protected;
    if(fit>=1.08)return this.compressed?strategies.enlargement:strategies.clear;
    if(fit<.98 || !this.compressed || !sample || sample.fps<16)return strategies.original;
    return strategies.compressed;
  }
}
