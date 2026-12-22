// Isolated WebView2 HDR canvas. WGC cross-checks the composed window externally.
window.runHDR=async()=>{
  const info={high:matchMedia('(dynamic-range: high)').matches,gamut:matchMedia('(color-gamut: p3)').matches};
  if(!navigator.gpu)return {...info,error:'No WebGPU'};
  const adapter=await navigator.gpu.requestAdapter();
  if(!adapter)return {...info,error:'No adapter'};
  const device=await adapter.requestDevice();
  device.pushErrorScope('validation');
  const canvas=document.createElement('canvas');
  canvas.width=640;canvas.height=360;
  document.body.replaceChildren(canvas);
  canvas.style.cssText='position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483647';
  const ctx=canvas.getContext('webgpu');
  const config={device,format:'rgba16float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC,
    toneMapping:{mode:'extended'},colorSpace:'srgb-linear'};
  try{ctx.configure(config)}catch{
    config.colorSpace='srgb';ctx.configure(config);
  }
  const pipeline=device.createRenderPipeline({layout:'auto',vertex:{module:device.createShaderModule({code:`
    @vertex fn vert(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
      return vec4f(array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3))[i],0,1);
    }`}),entryPoint:'vert'},fragment:{module:device.createShaderModule({code:`
    @fragment fn frag(@builtin(position) pos: vec4f)->@location(0) vec4f{
      let l=array<f32,8>(0,.18,.75,1,2,4,8,12)[u32(pos.x/80)];
      return vec4f(vec3f(select(0.03,l,abs(pos.y-180)<36)),1);
    }`}),entryPoint:'frag',targets:[{format:config.format}]}});
  const buffer=device.createBuffer({size:5120,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  function render(read){
    const out=ctx.getCurrentTexture(),encoder=device.createCommandEncoder();
    const pass=encoder.beginRenderPass({colorAttachments:[{view:out.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]}]});
    pass.setPipeline(pipeline);pass.draw(3);pass.end();
    if(read)encoder.copyTextureToBuffer({texture:out,origin:[0,180,0]},{buffer,bytesPerRow:5120},[640,1,1]);
    device.queue.submit([encoder.finish()]);
  }
  render(true);
  await buffer.mapAsync(GPUMapMode.READ);
  const row=new Float16Array(buffer.getMappedRange());
  const linear=Array.from({length:8},(_,i)=>row[(i*80+40)*4]);
  buffer.unmap();
  const error=await device.popErrorScope();
  if(error)throw Error(error.message);
  setInterval(()=>render(false),60);
  return {...info,linear,format:config.format,mode:ctx.getConfiguration?.()?.toneMapping?.mode,space:config.colorSpace};
};
