/// <reference types="@webgpu/types" />
import {HdrLight} from './hdrLight';
import {externalHDR, planarHDR, presentHDR} from './hdrShader';
import {hdrKind,type HdrOutput} from './hdrOutput';
import {SdrPass} from './hdrSdrPass';
import type {SdrEnhance} from './hdrSdrCurve';
export type {SdrEnhance} from './hdrSdrCurve';

const linearSpace='srgb-linear' as PredefinedColorSpace;
const fp16='rgba16float';
export async function createHdrRenderer(fail:(error:unknown)=>void){
  const adapter=await navigator.gpu?.requestAdapter();
  if(!adapter)throw Error('WebGPU unavailable');
  const device=await adapter.requestDevice();
  try{
    device.pushErrorScope('validation');
    const pipeline=(code:string,present=false)=>{
      const module=device.createShaderModule({code});
      return device.createRenderPipelineAsync({layout:'auto',
        vertex:{module,entryPoint:present?'screen':'quad'},
        fragment:{module,entryPoint:present?'show':'decode',targets:[{format:fp16}]},
        primitive:{topology:present?'triangle-strip':'triangle-list'}});
    };
    const [decode,planes,show]=await Promise.all([pipeline(externalHDR),pipeline(planarHDR),pipeline(presentHDR,true)]);
    const error=await device.popErrorScope();
    if(error)throw Error(error.message);
    return new HdrRenderer(device,decode,planes,show,fail);
  }catch(error){device.destroy();throw error}
}

export class HdrRenderer {
  readonly canvas=document.createElement('canvas');
  private ctx=this.canvas.getContext('webgpu')!;
  private params:GPUBuffer;
  private sampler:GPUSampler;
  private linear?:GPUTexture;
  private output?:GPUBindGroup;
  private raw:GPUTexture[]=[];
  private bytes=new Uint8Array(0);
  private extended?:boolean;
  private last=new Float32Array(28);
  private dirty=false;
  private dead=false;
  private copying=false;
  private valid=false;
  private light?:HdrLight;
  private lightFailed=false;
  private sdr?:SdrPass;
  private mapped=0; // 0 native BT.2020, 1 display-mapped BT.2020, 2 display-mapped scRGB
  get sdrLuma(){return this.sdr?.luma}
  version=-1;
  path='';
  constructor(private device:GPUDevice,private decode:GPURenderPipeline,
      private planes:GPURenderPipeline,private show:GPURenderPipeline,private fail:(error:unknown)=>void){
    if(!this.ctx)throw Error('WebGPU canvas unavailable');
    this.canvas.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
    this.params=device.createBuffer({size:112,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    this.sampler=device.createSampler({minFilter:'linear',magFilter:'linear'});
    device.lost.then(info=>{if(!this.dead)fail(info.message)});
    device.onuncapturederror=e=>{if(!this.dead)fail(e.error.message)};
  }
  // Sample completion asynchronously. Never put a GPU fence on the render loop.
  submitted(){return this.device.queue.onSubmittedWorkDone()}
  private bind(pipeline:GPURenderPipeline,...resources:GPUBindingResource[]){
    return this.device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
      entries:[{buffer:this.params},...resources].map((resource,binding)=>({binding,resource}))});
  }
  private pass(pipe:GPURenderPipeline,group:GPUBindGroup,texture:GPUTexture,count:number){
    const encoder=this.device.createCommandEncoder();
    const pass=encoder.beginRenderPass({colorAttachments:[{view:texture.createView(),
      loadOp:'clear',clearValue:[0,0,0,1],storeOp:'store'}]});
    pass.setPipeline(pipe);
    pass.setBindGroup(0,group);
    pass.draw(count);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }
  private target(w:number,h:number){
    if(this.linear?.width!==w||this.linear.height!==h){
      this.linear?.destroy();
      this.linear=this.device.createTexture({format:fp16,size:[w,h],
        usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST});
      this.output=this.bind(this.show,this.linear.createView(),this.sampler);
    }
    return this.linear;
  }
  warmSdr(){this.sdr??=new SdrPass(this.device)}
  inputSdr(frame:VideoFrame,version:number,profile:HdrOutput,options:SdrEnhance){
    if(this.copying||this.dead||!profile.hdr||!frame.visibleRect)return false;
    // Recheck the actual surface after a native SR exchange. Its metadata
    // can differ from the frame inspected by the player. Never expand an
    // already HDR signal or guess a missing YUV range. Shared RGB surfaces
    // can omit range metadata because there is no YUV normalization step.
    const cs=frame.colorSpace;
    if(hdrKind(cs.transfer)||String(cs.primaries)==='bt2020'||
       (cs.matrix==='bt709'&&cs.fullRange==null))return false;
    const {width,height}=frame.visibleRect;
    this.sdr??=new SdrPass(this.device);
    this.sdr.run(frame,this.target(width,height),profile,options);
    this.mapped=1;
    this.path='SDR '+options.curve;
    this.version=version;
    this.dirty=this.valid=true;
    return true;
  }
  // Optional RTX output has already been tone-mapped by the native backend.
  // Keep the original scRGB values and convert 1.0 to 80 nits at presentation.
  inputScRgb(data:Uint16Array<ArrayBuffer>,width:number,height:number,version:number){
    if(this.copying||this.dead||!Number.isInteger(width)||!Number.isInteger(height)||
      width<=0||height<=0||data.length!==width*height*4)return false;
    if(this.mapped===1)this.sdr?.reset();
    this.device.queue.writeTexture({texture:this.target(width,height)},data,
      {bytesPerRow:width*8},[width,height]);
    this.mapped=2;
    this.path='RTX HDR';
    this.version=version;
    this.dirty=this.valid=true;
    return true;
  }
  private convert(frame:VideoFrame,hlg:boolean,planar:boolean,version:number){
    if(this.mapped===1)this.sdr?.reset();
    this.mapped=0;
    const linear=this.target(frame.visibleRect!.width,frame.visibleRect!.height);
    this.device.queue.writeBuffer(this.params,96,new Float32Array([+hlg,Number(!!frame.colorSpace.fullRange),0,0]));
    if(planar){
      this.pass(this.planes,this.bind(this.planes,...this.raw.map(t=>t.createView())),linear,3);
    }else{
      const view=this.device.importExternalTexture({source:frame,colorSpace:linearSpace});
      this.pass(this.decode,this.bind(this.decode,view),linear,3);
    }
    this.path=planar?'10 位平面':'硬解兼容';
    this.version=version;
    this.dirty=this.valid=true;
  }
  // Only one copy can be pending. A superseded frame is never queued behind it.
  input(frame:VideoFrame,hlg:boolean,version:number){
    if(this.copying)return false;
    if(String(frame.format)==='I420P10' && String(frame.colorSpace.matrix)==='bt2020-ncl'){
      this.copying=true;
      void this.upload(frame.clone(),hlg,version);
    }else this.convert(frame,hlg,false,version);
    return true;
  }
  private async upload(frame:VideoFrame,hlg:boolean,version:number){
    try{
      const size=frame.allocationSize();
      if(this.bytes.length<size)this.bytes=new Uint8Array(size);
      const layout=await frame.copyTo(this.bytes);
      if(this.dead)return;
      for(let i=0;i<3;i++){
        const w=Math.ceil(frame.visibleRect!.width/(i?2:1)),h=Math.ceil(frame.visibleRect!.height/(i?2:1));
        if(this.raw[i]?.width!==w||this.raw[i].height!==h){
          this.raw[i]?.destroy();
          this.raw[i]=this.device.createTexture({format:'r16uint',size:[w,h],
            usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
        }
        this.device.queue.writeTexture({texture:this.raw[i]},this.bytes,
          {offset:layout[i].offset,bytesPerRow:layout[i].stride},[w,h]);
      }
      this.convert(frame,hlg,true,version);
    }catch(e){if(!this.dead)this.fail(e)}
    finally{frame.close();this.copying=false}
  }
  present(width:number,height:number,params:Float32Array<ArrayBuffer>,profile:HdrOutput){
    if(!this.valid||!width||!height)return false;
    if(this.canvas.width!==width||this.canvas.height!==height){
      this.canvas.width=width;this.canvas.height=height;this.dirty=true;
    }
    if(this.extended!==profile.hdr){
      this.ctx.configure({device:this.device,format:fp16,colorSpace:linearSpace,alphaMode:'opaque',
        toneMapping:{mode:profile.hdr?'extended':'standard'}});
      this.extended=profile.hdr;
      this.dirty=true;
    }
    params[20]=profile.peak;params[21]=profile.white;
    params[24]=this.mapped;
    if(this.mapped!==2)params[26]=this.mapped===1 ? this.sdr?.filmWhite ?? 0 : 0;
    if(this.dirty||this.last.some((n,i)=>n!==params[i])){
      this.device.queue.writeBuffer(this.params,0,params);
      this.pass(this.show,this.output!,this.ctx.getCurrentTexture(),4);
      this.last.set(params);
      this.dirty=false;
    }
    return true;
  }
  sampleLight(now:number,enabled:boolean){
    if(!enabled||!this.linear||this.lightFailed){
      this.light?.dispose();
      this.light=undefined;
      return;
    }
    try{
      this.light??=new HdrLight(this.device,this.params,this.sampler);
      this.light.sample(this.linear,this.version,now,this.last);
      return this.light.current;
    }catch{
      this.light?.dispose();
      this.light=undefined;
      this.lightFailed=true;
    }
  }
  dispose(){
    this.light?.dispose();
    this.sdr?.reset();
    this.dead=true;
    this.canvas.remove();
    this.ctx.unconfigure();
    this.device.destroy();
  }
}
