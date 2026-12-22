/// <reference types="@webgpu/types" />
import {analyzeSdr,expandSdr} from './hdrSdrShader';
import {highlightLut,sdrLevels,type SdrEnhance} from './hdrSdrCurve';
import type {HdrOutput} from './hdrOutput';

const lumaBytes=32*18*4;
export class SdrPass {
  private config:GPUBuffer;
  private values=new Float32Array(8);
  private history:GPUBuffer;
  private lut:GPUBuffer;
  private staging?:GPUBuffer;
  private analyze:GPUComputePipeline;
  private expand:GPURenderPipeline;
  private previous?:GPUTexture;
  private curve?:SdrEnhance['curve'];
  private last=-1;
  private lastSample=-Infinity;
  private busy=false;
  private seq=0;
  luma?:Float32Array;

  constructor(private device:GPUDevice){
    this.config=device.createBuffer({size:this.values.byteLength,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    this.history=device.createBuffer({size:16+lumaBytes,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
    this.lut=device.createBuffer({size:4096,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
    this.analyze=device.createComputePipeline({layout:'auto',
      compute:{module:device.createShaderModule({code:analyzeSdr}),entryPoint:'analyze'}});
    const module=device.createShaderModule({code:expandSdr});
    this.expand=device.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'quad'},
      fragment:{module,entryPoint:'decode',targets:[{format:'rgba16float'}]}});
  }
  reset(){
    this.seq++;
    this.luma=undefined;
    this.lastSample=-Infinity;
    this.previous=undefined;
  }
  filmWhite=0;
  run(frame:VideoFrame,output:GPUTexture,profile:HdrOutput,o:SdrEnhance){
    const {device,values}=this;
    const now=performance.now();
    const time=Number.isFinite(o.time)?o.time!:now/1000;
    const dt=time-this.last;
    const {white,headroom,full,ai}=sdrLevels(profile,o);
    this.filmWhite=white;
    const reset=this.curve!==o.curve||this.previous!==output||dt<0||dt>.35||
      values[0]!==Math.fround(white)||values[1]!==Math.fround(headroom)||
      values[2]!==Math.fround(full);
    if(reset||(!o.analyze&&this.luma))this.reset();
    if(this.curve!==o.curve){
      device.queue.writeBuffer(this.lut,0,highlightLut(o.curve));
      this.curve=o.curve;
    }
    this.previous=output;
    this.last=time;
    values.set([white,headroom,full,ai,+reset,1-Math.exp(-Math.max(0,dt)/.22),
      Number(o.curve==='smart'),Number(!!o.reduceFlashes)]);
    device.queue.writeBuffer(this.config,0,values);
    const view=device.importExternalTexture({source:frame,colorSpace:'srgb'});
    const bindings:GPUBindGroupEntry[]=[{binding:0,resource:{buffer:this.config}},
      {binding:1,resource:view},{binding:2,resource:{buffer:this.history}}];
    const encoder=device.createCommandEncoder();
    const compute=encoder.beginComputePass();
    compute.setPipeline(this.analyze);
    compute.setBindGroup(0,device.createBindGroup({layout:this.analyze.getBindGroupLayout(0),entries:bindings}));
    compute.dispatchWorkgroups(1);
    compute.end();
    const pass=encoder.beginRenderPass({colorAttachments:[{view:output.createView(),
      loadOp:'clear',storeOp:'store'}]});
    bindings.push({binding:3,resource:{buffer:this.lut}});
    pass.setPipeline(this.expand);
    pass.setBindGroup(0,device.createBindGroup({layout:this.expand.getBindGroupLayout(0),entries:bindings}));
    pass.draw(3);
    pass.end();
    const collect=o.analyze&&!this.busy&&now-this.lastSample>=100;
    if(collect){
      this.staging??=device.createBuffer({size:lumaBytes,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyBufferToBuffer(this.history,16,this.staging,0,lumaBytes);
      this.lastSample=now;
    }
    device.queue.submit([encoder.finish()]);
    if(collect)this.sample(this.staging!,this.seq);
  }
  private sample(buffer:GPUBuffer,seq:number){
    this.busy=true;
    buffer.mapAsync(GPUMapMode.READ).then(()=>{
      try{
        if(this.seq===seq)this.luma=new Float32Array(buffer.getMappedRange()).slice();
      }finally{buffer.unmap()}
    }).catch(()=>{this.luma=undefined}).finally(()=>{this.busy=false});
  }
}
