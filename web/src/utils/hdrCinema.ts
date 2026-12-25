import {cinemaBusy,refreshDisplay,readEquipment} from './hdrCapabilities';
import * as THREE from 'three';
import {HdrRoom} from './hdrManager';
import {calibrationFor} from './hdrSdrCurve';
import {getHdrManagement,subscribeHdrManagement,reportHdrManagement,reportFilmWhite} from '../hooks/useHdrManagement';
import {hdrTrace} from './hdrTrace';
import {hdrBlock,OutputWatch,requestFor,type HdrBlock} from './hdrDecision';
import {visualCheck,pictureTrim,reportIssue,reportPresentation,getPaperWhite,subscribeHdr,getHdrMode,reportHdr,getEnhancement,selectDisplay} from '../hooks/useHdr';
import {getPicture} from '../hooks/usePicture';
import {overlayWhite,combinedSize,displayCalibration,hdrKind,outputFor,roomExposureFor,knownSdr,EnhanceBudget,RtxCadence,type DisplayInfo,type HdrOutput} from './hdrOutput';
import {HdrAiAnalyzer} from './hdrAi';
import type {RtxHdrPass} from './hdrRtx';
import type {HdrRenderer} from './hdrRenderer';
import {recordUpload} from './cinemaVideoTexture';
import {HdrScale} from './hdrScale';
import type {ScreenSample} from './reconstruction';

// Only the projection surface needs FP16. The WebGL room stays in front of
// it, with its original depth-tested audience, moving curtains and captions.
export class HdrCinema {
  readonly hole=new THREE.ShaderMaterial({
    blending:THREE.NoBlending,
    vertexShader:'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:'void main(){gl_FragColor=vec4(0.);}'
  });
  private gpu?:HdrRenderer;
  private scale=new HdrScale();
  private scaled='';
  get scaleLabel(){return this.scaled}
  private epoch=0;
  private starting=false;
  private failed=false;
  private id=-1;
  private src='';
  private version=-1;
  private probedVersion=-1;
  private display:DisplayInfo|null=null;
  private displayEpoch=0;
  private polling=false;
  private checkDisplay=0;
  private checkSignal=0;
  private firstProbe=true;
  private range?:MediaQueryList;
  private signal:ReturnType<typeof hdrKind>=null;
  private filmWhite:number|null=null;
  private sdr=false;
  private recipe='';
  private budget=new EnhanceBudget();
  private cadence=new RtxCadence();
  private measureAt=0;
  private ai?:HdrAiAnalyzer;
  private rtx?:RtxHdrPass;
  private processing=false;
  private rtxEpoch=0;
  private rtxFailed=false;
  private combinedBlocked=false;
  private combined=false;
  private enlargementSince=0;
  private targetKey='';
  private jointTarget?:readonly [number,number];
  private lastCandidate=false;
  captionGain=1;
  private adjustOverlay(display:DisplayInfo|null){
    this.captionGain=overlayWhite(display);
    const html=this.front.ownerDocument?.documentElement;
    if(!html)return;
    if(this.captionGain===1)html.style.removeProperty('--cinema-ui-filter');
    else html.style.setProperty('--cinema-ui-filter','brightness('+this.captionGain.toFixed(4)+')');
  }
  private retryVideo=()=>{
    this.rtxFailed=this.combinedBlocked=false;
    this.budget=new EnhanceBudget();
    this.recipe='';
    this.jointTarget=undefined;this.combined=this.lastCandidate=false;this.targetKey='';
    this.version=-1;
    this.probedVersion=-1;
    this.rtxEpoch++;this.rtx?.close();this.rtx=undefined;this.processing=false;
    this.cadence=new RtxCadence();
  };
  private lastRequest='';
  private mvp=new THREE.Matrix4();
  private size=new THREE.Vector3();
  private params=new Float32Array(28);
  private position='';
  private retryAt=0;
  private failures=0;
  private room?:HdrRoom;
  private watch=new OutputWatch();
  private block:HdrBlock=hdrBlock(null,visualCheck()==='gray');
  private previousCheck=visualCheck();
  private managed=false;
  private resolved?:HdrOutput;
  private resolvedExtended=false;
  private resolvedMode='';
  private updateBlock(reason:HdrBlock){
    if(this.block===reason)return;
    this.block=reason;this.checkSignal=0;
    this.syncManagement();
  }
  private subscriptions:(()=>void)[]=[];
  private syncManagement=()=>{
    const consent=getHdrManagement().managed&&getHdrMode()==='auto';
    const check=visualCheck();
    if(check!==this.previousCheck || consent!==this.managed){
      this.previousCheck=check;
      this.managed=consent;
      this.watch.reset();
      this.checkSignal=0;
      this.block=hdrBlock(this.display,check==='gray');
    }
    reportIssue(this.block);
    this.room?.setEnabled(consent && !this.block);
  };
  private preferenceChanged=()=>{
    this.syncManagement();
    this.checkSignal=0;
  };
  private leave=()=>{void this.room?.close()};
  private retryDisplay=()=>{
    this.watch.reset();
    this.failed=false;this.failures=0;
    this.updateBlock(hdrBlock(this.display,visualCheck()==='gray'));
    this.moved();
  };
  private moved=()=>{
    this.displayEpoch++;
    this.checkDisplay=0;
    this.retryAt=0;
    // WM_SETTINGCHANGE is also sent for unrelated settings. Keep the last
    // confirmed exposure until the fresh per-window result arrives.
    if(!this.polling)void this.monitor(performance.now());
  };
  private front:HTMLCanvasElement;
  constructor(front:HTMLCanvasElement){
    this.front=front;
    const bridge=window.syncstageDesktop?.viewerHdr;
    if(bridge){
      this.room=new HdrRoom(bridge,reportHdrManagement,this.moved);

      window.addEventListener('pagehide',this.leave);
    }
    this.subscriptions=[subscribeHdrManagement(this.preferenceChanged),subscribeHdr(this.syncManagement)];
    this.syncManagement();
    if(window.syncstageDesktop?.viewerDisplay)void this.monitor(performance.now());
    this.range=matchMedia('(dynamic-range: high)');
    this.range.addEventListener('change',this.moved);
    window.addEventListener('syncstage-display',this.moved);
    window.addEventListener('syncstage-retest',this.moved);
    window.addEventListener('syncstage-hdr-retry',this.retryDisplay);
    window.addEventListener('syncstage-driver-retry',this.retryVideo);
  }
  sampleLight(now:number,enabled:boolean){return this.gpu?.sampleLight(now,enabled)}
  get roomExposure(){return roomExposureFor(this.display)}
  get detected(){return !!this.signal||this.sdr}
  get wantsSdr(){
    return !this.block&&getHdrMode()==='auto'&&getEnhancement()!=='off'&&(
      (!!this.range?.matches&&!!readEquipment().display?.active)||
      (!!this.room&&getHdrManagement().managed));
  }
  private release(){
    reportPresentation('none');
    this.epoch++;
    this.jointTarget=undefined;this.combined=this.lastCandidate=false;this.enlargementSince=0;this.targetKey='';
    this.scale.reset();this.scaled='';
    this.rtxEpoch++;this.rtx?.close();this.rtx=undefined;this.processing=false;
    this.ai?.reset();this.ai=undefined;
    if(this.sdr)reportFilmWhite(null);
    this.recipe='';this.sdr=false;
    this.measureAt=0;this.cadence=new RtxCadence();
    this.starting=false;
    this.version=-1;
    this.probedVersion=-1;
    if(this.gpu?.canvas.parentNode)this.front.style.position=this.position;
    this.gpu?.dispose();
    this.gpu=undefined;
  }
  reset(){
    hdrTrace.clear();
    this.release();
    this.combinedBlocked=false;
    this.failed=false;this.rtxFailed=false;this.budget=new EnhanceBudget();
    this.id=-1;this.src='';this.signal=null;this.checkSignal=0;this.firstProbe=true;
    reportHdr('');
  }
  dispose(){
    this.displayEpoch++;
    this.adjustOverlay(null);
    window.removeEventListener('syncstage-driver-retry',this.retryVideo);
    this.range?.removeEventListener('change',this.moved);
    window.removeEventListener('syncstage-display',this.moved);
    window.removeEventListener('syncstage-retest',this.moved);
    window.removeEventListener('syncstage-hdr-retry',this.retryDisplay);
    window.removeEventListener('pagehide',this.leave);
    this.subscriptions.forEach(stop=>stop());
    this.leave();reportIssue('');
    cinemaBusy(false);
    this.reset();this.hole.dispose();
  }
  private fail=(error:unknown)=>{
    console.warn('HDR 输出已回退',error);
    const enhanced=this.sdr;
    this.release();
    hdrTrace.state='设备回退';hdrTrace.film=null;
    if(this.managed){this.watch.reason='output';this.updateBlock('output')}
    this.failed=true;
    this.retryAt=performance.now()+Math.min(120000,15000*2**Math.min(3,this.failures++));
    reportHdr(enhanced?'增强不可用 · 已恢复原片':'HDR · 当前设备使用系统处理');
  };
  private async start(){
    this.starting=true;
    const epoch=this.epoch;
    try{
      if(!this.front.getContext('webgl2')?.getContextAttributes()?.alpha)throw Error('Opaque WebGL');
      const {createHdrRenderer}=await import('./hdrRenderer');
      if(epoch!==this.epoch)return;
      const gpu=await createHdrRenderer(e=>{if(this.epoch===epoch)this.fail(e)});
      if(epoch!==this.epoch){gpu.dispose();return}
      this.gpu=gpu;
      this.starting=false;
    }catch(e){if(epoch===this.epoch)this.fail(e)}
  }
  private async monitor(now:number){
    // Switching movie sources must not cancel a display change. Drop stale
    // responses if a second monitor event arrives during the native query.
    const epoch=this.displayEpoch;
    this.polling=true;
    let info=null;
    try{info=await refreshDisplay()}catch{}
    this.polling=false;
    if(this.displayEpoch===epoch){
      if(info){
        const changed=(info.displayId??info.device)!==(this.display?.displayId??this.display?.device);
        if(changed){this.watch.reset();this.checkSignal=0}
        if(changed || this.display?.active!==info.active || this.display?.white!==info.white)this.retryVideo();
        this.adjustOverlay(info);
        this.display=info;this.resolved=undefined;
        selectDisplay(info.displayId??info.device,info.device,displayCalibration(info).autoWhite);
        this.updateBlock(hdrBlock(info,visualCheck()==='gray')||this.watch.reason);
        if(info.device)this.room?.display(info.device,info.active);
      }
      this.checkDisplay=now+3500;
    }
  }
  private submitRtx(frame:VideoFrame,version:number,profile:HdrOutput,target?:readonly [number,number]){
    if(this.processing)return;
    this.processing=true;
    const source=frame.clone(),epoch=this.rtxEpoch,started=performance.now();
    const {displayWidth:w,displayHeight:h}=source;
    void (async()=>{
      try{
        if(!this.rtx){
          // Prepare the fallback before the native session starts accepting frames.
          this.gpu!.warmSdr();
          const {RtxHdrPass}=await import('./hdrRtx');
          if(epoch!==this.rtxEpoch)return;
          this.rtx=new RtxHdrPass();
        }
        const data=await this.rtx.process(source,profile.peak,target);
        if(epoch!==this.rtxEpoch)return;
        if(!this.gpu!.inputScRgb(data,target?.[0]??w,target?.[1]??h,version))throw Error('RTX HDR upload');
        this.combined=!!target;
        this.version=version;
        if(started>this.measureAt){
          this.budget.sample(performance.now()-started,performance.now());
          if(this.budget.level){
            // A slow native transfer does not imply a saturated WebGPU queue.
            if(target)this.combinedBlocked=true;
            else this.rtxFailed=true;
            this.budget=new EnhanceBudget();
          }
          this.measureAt=started+400;
        }
      }catch(e){
        if(epoch===this.rtxEpoch){
          if(target && !String(e).includes('RTX_HDR_INACTIVE')){
            this.combinedBlocked=true;
            this.rtx?.close();this.rtx=undefined;
            this.version=-1;
            return;
          }
          console.warn('RTX HDR 未就绪，切换为智能增强',e);
          this.rtxFailed=true;
          // Keep the FP16 surface for the next built-in pass. Recreating
          // the device here incurs a second cold start on driver fallback.
          this.rtx?.close();this.rtx=undefined;
          this.combined=false;
          this.version=-1;
        }
      }finally{
        source.close();
        if(epoch===this.rtxEpoch)this.processing=false;
      }
    })();
  }
  update(now:number,camera:THREE.PerspectiveCamera,mesh:THREE.Mesh<THREE.PlaneGeometry>,
     texture:THREE.Texture|null,video:HTMLVideoElement|null,raw:VideoFrame|undefined,active:boolean,native=false,
     reduceFlashes=false,compare=false,sample?:ScreenSample,decodedSdr=false){
    cinemaBusy(active);
    const src=video?.currentSrc??'';
    const id=texture?.id??-1;
    if(id!==this.id||src!==this.src){this.reset();this.id=id;this.src=src}
    const host=window.syncstageDesktop?.viewerDisplay;
    // HDR reference white can change while the projection is idle, while
    // publishing or with movie enhancement disabled. Reuse the existing poll.
    if(host&&!this.polling&&now>=this.checkDisplay&&(!this.checkDisplay||!this.display||this.display.active||
       (active&&texture&&(this.detected||getEnhancement()!=='off'))))void this.monitor(now);
    if(!texture||!active){
      reportPresentation('none');
      if(this.detected)this.reset();
      else hdrTrace.clear();
      return false;
    }
    const mode=getHdrMode();
    const extended=!!this.range?.matches;
    const outputMode=this.block&&mode==='auto'?'sdr':mode;
    if(!this.resolved||this.resolvedExtended!==extended||this.resolvedMode!==outputMode){
      this.resolved=outputFor(outputMode,this.display,extended);
      this.resolvedExtended=extended;this.resolvedMode=outputMode;
    }
    if(outputMode==='auto'){
      const issue=this.watch.check(now,this.display,extended,this.resolved.hdr);
      if(issue)this.updateBlock(issue);
    }
    const profile=this.resolved;
    hdrTrace.input=video?'video':raw?'frame':'none';
    hdrTrace.active=!!this.display?.active;
    hdrTrace.extended=!!this.range?.matches;
    hdrTrace.white=this.display?.white;
    hdrTrace.peak=profile.hdr?profile.peak:this.display?.peak;
    hdrTrace.panel=this.display?.panelHdr;
    hdrTrace.visual=visualCheck();
    hdrTrace.film=null;
    const request=this.block?'off':getEnhancement();
    if(request!==this.lastRequest){
      this.lastRequest=request;this.rtxFailed=this.combinedBlocked=false;this.budget=new EnhanceBudget();
      this.checkSignal=0;
    }
    if(this.failed&&(mode==='system'||now>=this.retryAt))this.failed=false;
    const fallback=mode==='system'||this.failed||!host;
    if(fallback)hdrTrace.state=this.failed?'设备回退':'系统处理';
    // The decoder deliberately keeps no extra VideoFrame for ordinary SDR.
    // Use its transfer flag so switching away from PQ also releases a lease.
    if(decodedSdr&&!video&&!raw){
      if(this.signal){this.release();this.signal=null;reportHdr('')}
      if(request==='off')this.room?.ordinary();
    }
    // The opaque WebGL movie covers the FP16 layer while comparing.
    // Keep the device and worker warm so releasing the button is immediate.
    if(compare&&this.sdr&&request!=='off'&&!fallback&&profile.hdr){
      this.scale.pause();this.scaled='';hdrTrace.state='原画对比';
      return false;
    }
    const calibrate=getHdrManagement().calibrate;
    const trim=pictureTrim();
    const paperWhite=Math.min(203,Math.round(getPaperWhite()*(trim>0?1.2:trim<0?.8:1)));
    // A paused video won't advance its texture version. Re-import its current
    // frame when display, calibration or flash protection changes.
    const curve=this.budget.level?'spline':request==='rtx'&&(this.rtxFailed||profile.peak<400||reduceFlashes)?'smart':request;
    const recipe=request==='off'?'':[request,curve,calibrate,paperWhite,profile.peak,
      profile.white,reduceFlashes,profile.sustained].join('|');
    const enhance=request!=='off'&&!fallback&&profile.hdr&&(calibrate||profile.peak>profile.white)&&!compare;
    if(this.sdr&&(!enhance||(!video&&!raw))){
      this.release();reportHdr('');
      if(!fallback)hdrTrace.state='保留原片';
    }
    if(!raw&&!video&&!this.signal)return false;
    if(!fallback&&this.signal&&video&&requestFor(mode,this.block,'native',false))this.room?.demand();
    let owned:VideoFrame|undefined;
    try{
      if(video&&!this.detected&&!enhance&&now<this.checkSignal)return false;
      if(video&&(!this.detected||(fallback?now>=this.checkSignal:this.probedVersion!==texture.version)||this.sdr&&
        this.recipe!==recipe)){
        this.checkSignal=now+(this.firstProbe?100:1500);
        this.firstProbe=false;
        try{owned=new VideoFrame(video,{timestamp:Math.round(now*1000)})}catch{
          if(this.detected)this.reset();
          hdrTrace.input='video';hdrTrace.state='不可读取';
          if(enhance)reportHdr('无法读取视频色彩 · 保留原片');
          return false;
        }
        this.probedVersion=texture.version;
      }
      const frame=owned??raw;
      if(frame||!video){
        if(frame)hdrTrace.frame(frame);
        const cs=frame?.colorSpace,kind=hdrKind(cs?.transfer);
        if(kind&&String(cs?.primaries)==='bt2020'){
          if(this.sdr)this.release();
          this.signal=kind;
          if(!fallback&&requestFor(mode,this.block,'native',false))this.room?.demand();
        }else{
          if(this.signal){this.release();this.signal=null;reportHdr('')}
          if(!fallback&&knownSdr(cs)){
            if(requestFor(mode,this.block,'sdr',request!=='off'))this.room?.demand();
            else this.room?.ordinary();
          }
          if(!enhance||!knownSdr(cs)||!this.budget.allowed(now)){
            if(this.sdr){this.release();reportHdr('')}
            if(!fallback)hdrTrace.state=!knownSdr(cs)?'色彩标记不完整':enhance?'性能保护':'保留原片';
            if(enhance)reportHdr(this.budget.level===2?'GPU 繁忙 · 暂时保留原片':'色彩信息不完整 · 保留原片');
            return false;
          }
          this.sdr=true;
        }
      }
      if(fallback){
        if(this.gpu||this.starting)this.release();
        reportHdr(this.signal+' · 系统处理');
        return false;
      }
      if(this.sdr&&this.recipe&&this.recipe!==recipe){
        if(curve!=='rtx'){
          this.rtxEpoch++;this.rtx?.close();this.rtx=undefined;
          this.processing=this.combined=this.lastCandidate=false;
          this.jointTarget=undefined;this.targetKey='';
        }
        this.ai?.reset();this.ai=undefined;
        this.cadence=new RtxCadence();
        this.version=-1;
      }
      if(this.sdr&&this.recipe!==recipe){
        this.recipe=recipe;
        this.filmWhite=calibrate?calibrationFor(profile,profile.sustained,paperWhite).white:null;
      }
      hdrTrace.state='正在准备';
      if(!this.gpu){
        if(!this.starting)void this.start();
        return false;
      }
      const gpu=this.gpu;
      const joint=this.sdr&&curve!=='rtx';
      this.scale.choose(now,camera,mesh,this.front,texture,this.version,
        video?.currentTime??(frame?.timestamp??0)/1e6,profile.hdr&&!compare&&!this.budget.level,joint,sample);
      const prefs=getPicture();
      const wantRtx=this.sdr&&curve==='rtx';
      const candidate=wantRtx&&this.scale.spatial&&!this.combinedBlocked&&
        (prefs.mode==='rtx'||(prefs.smartRtx!==false&&(prefs.mode==='quality'||prefs.mode==='smart'&&this.scale.fit>=1.45)));
      if(candidate!==this.lastCandidate){
        this.lastCandidate=candidate;this.enlargementSince=now;
      }
      if(wantRtx&&frame){
        const key=[frame.displayWidth,frame.displayHeight,prefs.mode,prefs.smartRtx].join('/');
        if(key!==this.targetKey){
          this.targetKey=key;
          this.jointTarget=candidate?combinedSize(frame.displayWidth,frame.displayHeight,this.scale.fit):undefined;
          this.version=-1;
        }else if(this.combinedBlocked || now-this.enlargementSince>=900 && !!this.jointTarget!==candidate){
          const next=candidate?combinedSize(frame.displayWidth,frame.displayHeight,this.scale.fit):undefined;
          if(!!next!==!!this.jointTarget)this.jointTarget=next
        }
      }
      const label=wantRtx&&this.combined?'RTX VSR':this.scale.label;
      const source=this.scale.frame??frame;
      const revision=this.scale.version;
      if(!this.scale.waiting&&source&&(this.version!==revision||joint&&label!==this.scaled)){
        if(this.sdr&&curve==='rtx'){
          this.submitRtx(source,texture.version,profile,this.jointTarget);
        }else if(this.sdr&&curve!=='rtx'){
          if(curve==='smart')this.ai??=new HdrAiAnalyzer();
          const aiGain=this.ai&&gpu.sdrLuma?this.ai.update(gpu.sdrLuma,32,18,now):1;
          if(!gpu.inputSdr(source,revision,profile,{curve,calibrate,paperWhite,reduceFlashes,aiGain,
            analyze:curve==='smart',sustained:profile.sustained,time:this.scale.time})){
            hdrTrace.state='设备回退';
            reportFilmWhite(null);
            reportHdr('增强输入不可用 · 保留原片');
            return false;
          }
          this.version=revision;
        }else if(gpu.input(source,this.signal==='HLG',texture.version))this.version=texture.version;
      }
      // While the first processed frame is pending, use the ordinary
      // projection instead of relabelling a previous SDR frame as RTX.
      if(wantRtx&&this.version<0)return false;
      this.scaled=label;
      this.params[25]=Number(this.scale.spatial&&!this.combined);
      this.params[26]=wantRtx?this.filmWhite??0:0;
      this.params[27]=profile.hdr&&(!this.sdr||!calibrate)?trim:0;
      if(joint)gpu.path='SDR '+curve+(label?' · '+label:'');
      camera.updateMatrixWorld();
      mesh.updateMatrixWorld();
      const {width,height}=mesh.geometry.parameters;
      this.mvp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
        .multiply(mesh.matrixWorld).scale(this.size.set(width,height,1));
      this.params.set(this.mvp.elements);
      this.params.set([texture.repeat.x,texture.repeat.y,texture.offset.x,texture.offset.y],16);
      this.params[22]=mesh.scale.x;this.params[23]=mesh.scale.y;
      if(!gpu.present(this.front.width,this.front.height,this.params,profile))return false;
      hdrTrace.state=this.sdr?(curve==='rtx'?'RTX HDR':'SDR 高光增强'):profile.hdr?'原生 HDR':'HDR 转 SDR';
      hdrTrace.film=this.sdr?(this.filmWhite??profile.white):null;
      if(profile.hdr)this.room?.presented();
      reportPresentation(!profile.hdr?'none':this.sdr?'enhanced':'native');
      if(!gpu.canvas.parentNode){
        this.position=this.front.style.position;
        this.front.style.position='relative';
        this.front.before(gpu.canvas);
      }
      if(this.sdr){
        reportFilmWhite(this.filmWhite);
        if(curve==='rtx'&&this.cadence.late(texture.version,gpu.version)){
          if(this.combined)this.combinedBlocked=true;
          else this.rtxFailed=true;
          this.cadence=new RtxCadence();
        }
        const label=curve==='rtx'?'RTX Video HDR':curve==='smart'?(this.ai?.mode==='model'?'智能 · 模型调光':'智能 · 场景分析'):
          curve==='bt2446a'?'鲜明':'柔和';
        reportHdr('SDR 高光增强 · '+label+' · '+Math.round(profile.peak)+' nit'+(this.scaled?' · '+this.scaled:'')+
          (this.budget.level?' · 性能保护':request==='rtx'&&curve!=='rtx'?' · RTX 已回退':profile.peak/(this.filmWhite??profile.white)<1.1?' · 高光余量较小':''));
      }else reportHdr(this.signal+' · '+(profile.hdr?'HDR '+Math.round(profile.peak)+' nit':'SDR 映射')+' · '+(native?'原生硬解 10 位':gpu.path)+' · FP16'+(label?' · '+label:''));
      if(now>=this.measureAt&&(joint||!this.sdr&&this.scale.spatial)){
        this.measureAt=now+400;
        const start=performance.now();
        void gpu.submitted().then(()=>{
          if(this.gpu!==gpu||this.scaled!==label)return;
          const elapsed=performance.now()-start;
          if(label)this.scale.observe(elapsed,performance.now());
          else this.budget.sample(elapsed,performance.now());
        }).catch(()=>{});
      }
      this.failures=0;
      recordUpload(texture,gpu.version);
      return true;
    }catch(e){this.fail(e);return false}
    finally{owned?.close()}
  }
}
