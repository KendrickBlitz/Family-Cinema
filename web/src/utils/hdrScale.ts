import type {Texture,Mesh,PerspectiveCamera} from 'three';
import type {ScreenSample} from './reconstruction';
import {getPicture} from '../hooks/usePicture';
import {reportRtx,type RtxState} from '../hooks/useRtxStatus';
import {options} from './picture';
import {ScreenFootprint} from './screenFootprint';
import {screenFrame} from './screenTransport';
import {RtxPass} from './rtxPass';
import {ReceiverSR,type Engine} from './receiverSR';
import {RtxCadence} from './hdrOutput';
import {HdrScalePolicy} from './hdrScalePolicy';

// Only the 8-bit SDR input may go to a native SR engine. The returned
// texture is consumed directly by the existing SDR -> FP16 pass. PQ/HLG
// stay in FP16. HdrCinema owns any joint driver HDR + VSR session.
export class HdrScale{
  private area=new ScreenFootprint(screenFrame);
  private auto=new ReceiverSR();
  private pass?:RtxPass;
  private policy=new HdrScalePolicy();
  private cadence=new RtxCadence();
  private mode='';
  private failure?:RtxState;
  private selected?:Engine;
  fit=0;
  spatial=false;
  waiting=false;
  frame?:VideoFrame;
  version=-1;
  time=0;
  get label(){
    return this.selected==='rtx'?'RTX VSR':this.selected==='gaming'?'Gaming SR':this.spatial?'空间重建':'';
  }
  pause(){
    this.policy.resetExchange();
    this.selected=undefined;
    this.frame=undefined;
  }
  private stop(failure?:RtxState){
    if(this.pass){
      this.pass.release();
      this.pass=undefined;
      this.cadence=new RtxCadence();
    }
    this.pause();
    if(failure){
      this.failure=failure;
      reportRtx({state:failure});
    }
  }
  reset(){
    this.stop();
    if(this.failure){reportRtx({state:'idle'});this.failure=undefined}
    this.area.reset();
    this.auto.reset();
    this.fit=0;
    this.spatial=this.waiting=false;
    this.policy=new HdrScalePolicy();
    this.mode='';
  }
  observe(ms:number,now:number){
    if(!this.spatial&&!this.selected)return;
    if(this.policy.observe(ms,now,!!this.selected))this.stop(this.pass?'overload':undefined);
  }
  choose(now:number,camera:PerspectiveCamera,mesh:Mesh,front:HTMLCanvasElement,input:Texture,
         last:number,time:number,active:boolean,allowEngine:boolean,sample?:ScreenSample){
    this.fit=0;
    this.spatial=this.waiting=false;
    this.frame=undefined;
    this.version=input.version;
    this.time=time;
    const prefs=getPicture();
    if(!active||!options(prefs).scale){
      if(this.mode)this.reset();
      return;
    }
    const image=input.image as HTMLCanvasElement|HTMLVideoElement;
    const w='videoWidth' in image?image.videoWidth:image.width;
    const h='videoHeight' in image?image.videoHeight:image.height;
    if(this.mode!==prefs.mode){
      this.reset();
      this.mode=prefs.mode;
    }
    const area=this.area;
    if(!w||!h||!area.update(camera,mesh,front.width,front.height,w,h,input.repeat.x,input.repeat.y,now)){
      if(area.expired(now))this.stop();
      else this.pause();
      return;
    }
    const fit=Math.min(area.width/w,area.height/h);
    this.fit=fit;
    this.spatial=this.policy.enter(fit,now);
    if(!allowEngine||!this.spatial||!this.policy.canRun(now)){
      this.stop();
      return;
    }
    const manual=prefs.mode==='rtx'||prefs.mode==='gaming';
    const auto=prefs.smartRtx!==false&&(prefs.mode==='quality'||prefs.mode==='smart');
    const engine=manual?prefs.mode: auto ? this.auto.choose(now,prefs.mode==='quality'?'quality':'smart',
      input.id,w,h,area.width,area.height,sample,input.version):undefined;
    if(engine!=='rtx'&&engine!=='gaming'){this.stop();return}
    if(this.pass&&this.pass.engine!==engine)this.stop();
    try{
      this.failure=undefined;
      const pass=this.pass??=new RtxPass(engine,true);
      const drawn=pass.draw(input,w,h,area.width,area.height,true,now,time);
      if(pass.failed){
        this.auto.policy.fail(engine,pass.failed,now);
        this.policy.suspend(now,pass.failed!=='overload');
        this.stop(pass.failed);
        return;
      }
      if(drawn==='native'){this.pause();return}
      const frame=drawn?pass.sharedFrame:undefined;
      const action=this.policy.exchange(now,input.version,last,frame?pass.completed:undefined,!!this.selected);
      if(action==='drop'||this.selected&&this.cadence.late(input.version,pass.completed)){
        this.policy.suspend(now);
        this.stop('overload');
      }else if(frame&&action==='present'){
        this.spatial=false;
        this.selected=engine;
        this.frame=frame;
        this.version=pass.completed;
        this.time=pass.completedTime;
      }else if(action==='wait'){
        // Do not alternate texture sizes when an exchange finishes one
        // render tick later. The last complete HDR frame remains visible.
        this.spatial=!this.selected;
        this.waiting=true;
      }
    }catch{
      this.policy.suspend(now,true);
      this.stop('failed');
    }
  }
}
