import type { ScreenSample } from './reconstruction';
import type { RtxState } from '../hooks/useRtxStatus';

export type Engine='rtx'|'gaming';
type Inventory=Record<Engine,{verified:boolean|null}|null> & {rtxAdapter?:boolean|null};
export type RtxPack={installed:boolean;previous?:boolean;rollback?:boolean;pendingRemoval?:boolean;downloaded:boolean;bundled:boolean;damaged:boolean;version:string;size:number;available:boolean};
export type VideoInventory=Record<Engine,{version:string|null;verified:boolean|null}|null> & {
  driverVideo?:boolean;d3d11va?:boolean;rtxPack?:RtxPack;rtxAdapter?:boolean|null;
};

// Reuse the actual render loop gate. No new GPU queries, frame copies or React updates per frame.
let revision=0;
let candidateUntil=0;
export function invalidateEngines(){revision++;candidateUntil=0}
if(typeof window!=='undefined')window.addEventListener?.('syncstage-display',invalidateEngines);
export function hasRtxOpportunity(now:number){return now<candidateUntil}
export function suggestRtx(info:VideoInventory|undefined,eligible:boolean,blocked:boolean,dismissed:string){
  const pack=info?.rtxPack;
  return !!(pack?.available&&!pack.installed&&!pack.damaged&&!pack.previous&&!pack.pendingRemoval&&!pack.bundled&&info?.rtxAdapter===true&&
    eligible&&!blocked&&dismissed!==pack.version);
}
type Gpu={load:number|null;nvidia:boolean};
export type AutoMode='smart'|'quality';

export const engineName=(id:Engine)=>id==='rtx'?'RTX 视频超分':'Gaming SR';

// A conservative renderer-side gate. An installed DLL is not proof that
// the driver supports it. Cool down failed engines separately from overload.
export class EnginePolicy {
  active?:Engine;
  recommend=false;
  private blocked={rtx:0,gaming:0};
  retryDriver(){this.blocked.rtx=0;this.retry=0;this.reset()}
  private retry=0;
  private hotSince=-1;
  private goodSince=-1;
  private mode?:AutoMode;
  private source=-1;
  private version=-1;
  private updates=0;
  private measuredFps=0;
  private last=-1;
  private windowStart=0;
  private frames=0;
  private late=0;
  reason='';
  reset(){
    this.recommend=false;
    this.active=undefined;
    this.source=this.last=this.goodSince=this.hotSince=-1;
    this.frames=this.late=this.updates=this.measuredFps=0;
    this.version=-1;
    this.reason='';
  }
  private suspend(reason:string){
    this.active=undefined;
    this.goodSince=this.hotSince=-1;
    this.reason=reason;
    return undefined;
  }
  fail(engine:Engine,reason:RtxState,now:number){
    if(this.active!==engine)return;
    this.active=undefined;
    if(reason==='overload'||reason==='size'){
      this.retry=now+(reason==='size'?5000:20000);
      this.suspend('性能保护');
    }else{
      this.blocked[engine]=now+60000;
      this.reason=engine==='rtx'?'请检查 NVIDIA App 视频设置':'组件暂不可用';
    }
  }
  choose(now:number,mode:AutoMode,id:number,w:number,h:number,fit:number,
         sample:ScreenSample|undefined,inventory:Inventory|undefined,gpu:Gpu|null,version?:number){
    this.recommend=false;
    if(mode!==this.mode||id!==this.source||this.last<0||now-this.last>600){
      this.reset();this.mode=mode;this.source=id;this.windowStart=now;
    }
    if(version!==undefined&&this.version!==version){
      this.version=version;
      this.updates++;
    }
    if(this.last>=0&&now>this.last){
      this.frames++;
      if(now-this.last>22)this.late++;
    }
    this.last=now;
    if(now-this.windowStart>=1000){
      const fps=this.frames*1000/(now-this.windowStart);
      this.measuredFps=this.updates*1000/(now-this.windowStart);
      this.updates=0;
      const slow=fps<(this.active?44:52)||this.late>this.frames*(this.active ? .18 : .10);
      this.windowStart=now;this.late=this.frames=0;
      if(slow){
        if(this.active)this.retry=now+15000;
        return this.suspend('流畅优先');
      }
    }
    if(now<this.retry)return this.suspend('性能保护');
    if(w<128||h<128||w*h>2073600||Math.max(w,h)>2560||fit<(this.active?1.12:mode==='quality'?1.16:1.30))
      return this.suspend('');
    // WebRTC video may lack a packet meter. Only consider it when the
    // actual texture is advancing and there is substantial enlargement.
    const rate=sample?.fps??this.measuredFps;
    if(mode==='smart'&&(!Number.isFinite(rate)||rate<18||rate>66||
      (sample ? !Number.isFinite(sample.bitsPerPixel)||sample.bitsPerPixel>(this.active ? .115 : .095)
              : fit<(this.active?1.3:1.48))))return this.suspend('');
    if(!inventory||!gpu||gpu.load===null||!Number.isFinite(gpu.load))return this.suspend('');
    const fast=!rate || rate>35;
    const ceiling=mode==='quality'?68:fast?48:60;
    if(this.active){
      if(gpu.load>=88){
        if(this.hotSince<0)this.hotSince=now;
        if(now-this.hotSince>=1100){
          this.retry=now+20000;
          return this.suspend('GPU 繁忙');
        }
      }else this.hotSince=-1;
      return this.active;
    }
    if(gpu.load>ceiling)return this.suspend('流畅优先');
    if(this.goodSince<0)this.goodSince=now;
    if(now-this.goodSince<(mode==='quality'?1200:fast?4000:3000))return;
    const rtx=gpu.nvidia && inventory.rtxAdapter!==false && inventory.rtx && inventory.rtx.verified!==false && now>=this.blocked.rtx;
    const gaming=inventory.gaming?.verified===true && now>=this.blocked.gaming;
    // Avoid repeated cold starts and prefer fast activation on high-rate streams.
    this.recommend=!gaming&&!rtx && inventory.rtxAdapter===true && gpu.nvidia && !inventory.rtx &&
      rate>=18 && rate<=66 && fit>=1.30 && (sample ? sample.bitsPerPixel>0 && sample.bitsPerPixel<=.095 : fit>=1.48);
    this.active=gaming&&(mode==='smart'&&fast||!rtx)?'gaming':rtx?'rtx':undefined;
    this.reason=this.active?'':'无可用 AI 组件';
    return this.active;
  }
}

export class ReceiverSR {
  readonly policy=new EnginePolicy();
  private inventory?:Inventory;
  private gpu:Gpu|null=null;
  private freshUntil=0;
  private next=0;
  private pending=false;
  private revision=revision;
  reset(){
    candidateUntil=0;
    this.policy.reset();this.gpu=null;this.freshUntil=0;
  }
  choose(now:number,mode:AutoMode,id:number,w:number,h:number,viewW:number,viewH:number,sample?:ScreenSample,version?:number){
    const api=window.syncstageDesktop;
    if(!api?.openRtxVideo||!api.viewerGpu||!api.videoEngines)return;
    if(this.revision!==revision){
      this.revision=revision;this.inventory=undefined;this.next=0;this.reset();
    }
    const fit=Math.min(viewW/w,viewH/h);
    if(fit>=1.12&&w*h<=2073600&&!this.pending&&now>=this.next){
      this.next=now+1000;this.pending=true;
      const generation=revision;
      const devices=this.inventory?Promise.resolve(this.inventory):api.videoEngines();
      Promise.all([devices,api.viewerGpu()]).then(([inventory,gpu])=>{
        if(generation!==revision)return;
        this.inventory=inventory;this.gpu=gpu;this.freshUntil=now+3200;
      }).catch(()=>{this.gpu=null}).finally(()=>{this.pending=false});
    }
    const engine=this.policy.choose(now,mode,id,w,h,fit,sample,this.inventory,now<this.freshUntil?this.gpu:null,version);
    candidateUntil=this.policy.recommend?now+650:0;
    return engine;
  }
}
