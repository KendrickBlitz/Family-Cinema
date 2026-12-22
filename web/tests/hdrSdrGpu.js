import {roomRamp} from './hdrRoomRamp';
import {createHdrRenderer} from '../src/utils/hdrRenderer';

async function test(){
  const errors=[];
  const gpu=await createHdrRenderer(e=>errors.push(String(e)));
  const device=gpu.device;
  device.pushErrorScope('validation');
  const source=document.createElement('canvas');
  source.width=320;source.height=180;
  const ctx=source.getContext('2d');
  ctx.fillStyle='black';ctx.fillRect(0,0,320,180);
  ctx.fillStyle='white';ctx.fillRect(159,89,3,3);ctx.fillRect(100,154,120,6);
  ctx.fillStyle='rgb(128,128,128)';ctx.fillRect(150,50,20,20);
  const profile={hdr:true,peak:507.6,white:203};
  const params=new Float32Array(28);
  params[0]=params[5]=2;params[10]=params[15]=params[16]=params[17]=1;
  const results={};
  let version=0;
  async function read(){
    if(!gpu.present(320,180,params,profile))throw Error('No render');
    const readback=device.createBuffer({size:320*180*8,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
    const enc=device.createCommandEncoder();
    enc.copyTextureToBuffer({texture:gpu.linear},{buffer:readback,bytesPerRow:320*8},[320,180]);
    device.queue.submit([enc.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const data=new Float16Array(readback.getMappedRange()).slice();
    readback.unmap();readback.destroy();
    return (x,y,channel=0)=>data[4*(x+320*y)+channel];
  }
  for(const curve of ['off','bt2446a','spline','smart','flash']){
    if(curve==='flash'){ctx.fillStyle='white';ctx.fillRect(0,0,320,180)}
    const frame=new VideoFrame(source,{timestamp:version*16667});
    gpu.inputSdr(frame,++version,profile,{curve:curve==='flash'?'smart':curve,reduceFlashes:true,
      analyze:true,sustained:455,time:version/60});
    frame.close();
    const sample=await read();
    results[curve]=sample(160,90);
    if(curve==='smart'){
      results.subtitle=sample(160,156);
      results.black=sample(10,10);
      results.gray=sample(160,60);
    }
  }
  results.probes=gpu.sdrLuma?.length;
  profile.white=480;
  ctx.fillStyle='black';ctx.fillRect(0,0,320,180);
  ctx.fillStyle='white';ctx.fillRect(159,89,3,3);ctx.fillRect(100,154,120,6);
  ctx.fillStyle='rgb(128,128,128)';ctx.fillRect(150,50,20,20);
  ctx.fillStyle='rgb(24,24,24)';ctx.fillRect(130,60,10,10);
  for(const calibrate of [false,true]){
    const frame=new VideoFrame(source,{timestamp:++version*16667});
    gpu.inputSdr(frame,version,profile,{curve:'smart',calibrate,sustained:455.5,time:version/60});
    frame.close();
    const sample=await read();
    results[calibrate?'calibrated':'desktop']={
      black:sample(10,10),shadow:sample(135,65),gray:sample(160,60),
      subtitle:sample(160,156),spot:sample(160,90)};
  }
  ctx.fillStyle='white';ctx.fillRect(0,0,320,180);
  const allWhite=new VideoFrame(source,{timestamp:++version*16667});
  gpu.inputSdr(allWhite,version,profile,{curve:'bt2446a',calibrate:true,sustained:455.5,time:version/60});
  allWhite.close();
  const bright=await read();
  results.calibrated.full=bright(160,90);
  results.calibrated.edge=bright(100,155);
  results.styles=[];
  for(const paperWhite of [100,140,203]){
    ctx.fillStyle='#ffffff';ctx.fillRect(0,0,320,180);
    ctx.fillStyle='#808080';ctx.fillRect(0,0,80,180);
    const frame=new VideoFrame(source,{timestamp:++version*16667});
    gpu.inputSdr(frame,version,profile,{curve:'smart',calibrate:true,paperWhite,sustained:455.5,time:version/60});
    frame.close();
    const sample=await read();
    results.styles.push([paperWhite,sample(40,90),sample(210,90)]);
  }
  profile.white=203;
  for(const fullRange of [false,true]){
    const input=new Uint8Array(320*180*1.5).fill(128);
    for(let i=0;i<320*180;i++)input[i]=i%320<100?(fullRange?0:16):
      i%320<200?(fullRange?128:126):(fullRange?255:235);
    const frame=new VideoFrame(input,{format:'I420',codedWidth:320,codedHeight:180,
      colorSpace:{matrix:'bt709',transfer:'bt709',primaries:'bt709',fullRange},timestamp:version*16667});
    gpu.inputSdr(frame,++version,profile,{curve:'off'});
    frame.close();
    const sample=await read();
    results[fullRange?'full':'limited']=[sample(50,90),sample(150,90),sample(250,90)];
    // A warm swatch catches a wrong matrix, swapped chroma, or a duplicate
    // limited-range expansion hidden by neutral-only ramp tests.
    const [y,u,v]=fullRange?[98,108,164]:[100,110,160];
    input.fill(y,0,320*180);
    input.fill(u,320*180,320*180*1.25);
    input.fill(v,320*180*1.25);
    const color=new VideoFrame(input,{format:'I420',codedWidth:320,codedHeight:180,
      colorSpace:{matrix:'bt709',transfer:'bt709',primaries:'bt709',fullRange},timestamp:++version*16667});
    if(!gpu.inputSdr(color,version,profile,{curve:'smart',calibrate:true,time:version/60}))
      throw Error('Valid SDR frame was bypassed');
    color.close();
    const pixel=await read();
    results[fullRange?'warmFull':'warmLimited']=[0,1,2].map(ch=>pixel(160,90,ch));
  }
  const pixels=new Uint16Array(320*180*4).fill(0x3c00);
  gpu.inputScRgb(pixels,320,180,++version);
  results.rtx=(await read())(0,0);
  const error=await device.popErrorScope();
  if(error||errors.length)throw Error(error?.message??errors.join(','));
  gpu.dispose();
  results.ramp=roomRamp();
  return results;
}
test().catch(e=>({error:String(e),stack:e.stack})).then(data=>
  fetch('/result',{method:'POST',body:JSON.stringify(data)}));
