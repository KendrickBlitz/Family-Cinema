/// <reference types="@webgpu/types" />
import {cols,rows} from './screenTransport';
import {lightHDR} from './hdrShader';

// WebGPU and the existing WebGL room do not share textures. Export only
// 16 x 9 packed light probes. No full-frame readback or synchronous wait.
const bytes=cols*rows*4;
export type HdrPatches={data:Uint8Array<ArrayBuffer>;revision:number};
export class HdrLight{
  readonly patches:HdrPatches={data:new Uint8Array(bytes),revision:0};
  private pipeline:GPUComputePipeline;
  private result:GPUBuffer;
  private staging:GPUBuffer;
  private busy=false;
  private closed=false;
  private lastVersion=-1;
  private lastTime=-Infinity;
  private lastCrop=new Float32Array(11);
  private texture?:GPUTexture;
  private group?:GPUBindGroup;
  constructor(private device:GPUDevice,private params:GPUBuffer,private sampler:GPUSampler){
    this.pipeline=device.createComputePipeline({layout:'auto',compute:{
      module:device.createShaderModule({code:lightHDR(cols,rows)}),entryPoint:'gather'}});
    this.result=device.createBuffer({size:bytes,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
    this.staging=device.createBuffer({size:bytes,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  }
  sample(movie:GPUTexture,version:number,now:number,params:Float32Array){
    if(this.busy||this.closed||now-this.lastTime<8)return;
    if(version===this.lastVersion&&this.lastCrop.every((n,i)=>n===params[16+i]))return;
    if(this.texture!==movie){
      this.group=this.device.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),entries:[
        {binding:0,resource:{buffer:this.params}},{binding:1,resource:movie.createView()},
        {binding:2,resource:this.sampler},{binding:3,resource:{buffer:this.result}}]});
      this.texture=movie;
    }
    this.lastCrop.set(params.subarray(16,27));
    this.lastVersion=version;
    this.lastTime=now;
    const encoder=this.device.createCommandEncoder();
    const pass=encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0,this.group!);
    pass.dispatchWorkgroups(cols,rows);
    pass.end();
    encoder.copyBufferToBuffer(this.result,0,this.staging,0,bytes);
    this.device.queue.submit([encoder.finish()]);
    this.busy=true;
    this.staging.mapAsync(GPUMapMode.READ).then(()=>{
      if(this.closed)return;
      this.patches.data.set(new Uint8Array(this.staging.getMappedRange()));
      this.staging.unmap();
      this.patches.revision++;
    }).catch(()=>this.dispose()).finally(()=>{this.busy=false});
  }
  get current(){return !this.closed && this.patches.revision ? this.patches : undefined}
  dispose(){
    this.closed=true;
    this.result.destroy();
    this.staging.destroy();
  }
}
