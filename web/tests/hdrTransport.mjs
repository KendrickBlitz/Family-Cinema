// Standalone HDR transport probe. Synthetic code values only. Does not switch the display.
import {execFileSync} from 'node:child_process';
const width=1280,height=720;
const levels=[64,128,256,512,700,850,940,500,500,500];
const chroma=[[420,720],[640,380],[720,480]];
const fixture=new Uint16Array(width*height*3/2);
for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
  const stripe=x>>7;
  fixture[y*width+x]=levels[stripe]<<6;
  if(y<height/2)fixture[width*height+y*width+x]=(chroma[stripe-7]?.[x%2]??512)<<6;
}
const bits=Buffer.from(fixture.buffer);
export function encodeHDR(encoder,format,transfer,gradient=false){
  let input=bits;
  if(gradient){
    const ramp=new Uint16Array(fixture.length).fill(512<<6);
    for(let i=0;i<width*height;i++)ramp[i]=(480+((i%width)>>7))<<6;
    input=Buffer.from(ramp.buffer);
  }
  const raw=execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','rawvideo','-pix_fmt','p010le','-s','1280x720','-r','60','-colorspace','bt2020nc','-color_primaries','bt2020','-color_trc',transfer,'-color_range','tv','-i','pipe:0','-frames:v','1','-c:v',encoder,'-preset','p4','-tune','ll','-rc','constqp','-qp','8','-bf','0','-colorspace','bt2020nc','-color_primaries','bt2020','-color_trc',transfer,'-color_range','tv','-f',format,'pipe:1'],{input,windowsHide:true});
  const bsf=(format==='obu'?'av1_metadata=color_primaries=9':'hevc_metadata=colour_primaries=9')+
    ':matrix_coefficients=9:transfer_characteristics='+(transfer==='smpte2084'?16:18);
  return execFileSync('ffmpeg',['-loglevel','error','-f',format,'-i','pipe:0','-c:v','copy','-bsf:v',bsf,'-f',format,'pipe:1'],{input:raw,windowsHide:true});
}
async function inspect(bytes,codec,width,height,transfer){
  let out,err;
  const config={codec,codedWidth:width,codedHeight:height,hardwareAcceleration:'prefer-hardware',optimizeForLatency:true};
  if(transfer)config.colorSpace={matrix:'bt2020-ncl',primaries:'bt2020',transfer,fullRange:false};
  try{if(!(await VideoDecoder.isConfigSupported(config)).supported)return {supported:false}}catch(e){return {error:String(e)}}
  const dec=new VideoDecoder({output:f=>{out=f},error:e=>{err=String(e)}});
  try{
    dec.configure(config);
    dec.decode(new EncodedVideoChunk({timestamp:0,type:'key',data:Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))}));
    await dec.flush();
    if(!out)return {error:err||'No decoded frame'};
    const result={format:out.format,color:out.colorSpace.toJSON(),width:out.displayWidth,height:out.displayHeight};
    try{
      const buf=new Uint8Array(out.allocationSize());
      const layout=await out.copyTo(buf);
      if(out.format==='I420P10'){
        const plane=(idx,n)=>{
          const {offset,stride}=layout[idx],div=idx===0?1:2;
          return new DataView(buf.buffer).getUint16(offset+stride*(360/div)+(128*n+64)*2/div,true);
        };
        result.luma=Array.from({length:10},(_,i)=>plane(0,i));
        result.colors=[7,8,9].map(i=>[plane(1,i),plane(2,i)]);
      }
    }catch(e){result.readback=String(e)}
    return result;
  }catch(e){return {error:String(e)}}finally{out?.close();if(dec.state!=='closed')dec.close()}
}
export async function checkHDR(js){
  const report=[];
  for(const [encoder,format,codec] of [['av1_nvenc','obu','av01.0.09M.10'],['hevc_nvenc','hevc','hvc1.2.4.L123.B0']]){
    for(const transfer of ['smpte2084','arib-std-b67']){
      const data=encodeHDR(encoder,format,transfer);
      const pixels=execFileSync('ffmpeg',['-loglevel','error','-f',format,'-i','pipe:0','-pix_fmt','p010le','-f','rawvideo','pipe:1'],{input:data,windowsHide:true,maxBuffer:width*height*4});
      const probe=(col,channel)=>pixels.readUInt16LE(2*((channel?width*height+180*width:360*width)+col*128+64+(channel===2?1:0)))>>6;
      const gray=levels.map((v,i)=>probe(i,0)),uv=chroma.map((_,i)=>[probe(i+7,1),probe(i+7,2)]);
      const cpuError=Math.max(...levels.map((v,i)=>Math.abs(v-probe(i,0))),...chroma.flatMap((uv,i)=>uv.map((v,j)=>Math.abs(v-probe(i+7,j+1)))));
      const [stream]=JSON.parse(execFileSync('ffprobe',['-v','error','-f',format,'-show_entries','stream=pix_fmt,color_transfer,color_primaries,color_space,color_range','-of','json','pipe:0'],{input:data,windowsHide:true})).streams;
      const view=await js('('+inspect.toString()+')(...'+JSON.stringify([data.toString('base64'),codec,width,height])+')');
      const signal=transfer==='smpte2084'?'pq':'hlg';
      const explicit=await js('('+inspect.toString()+')(...'+JSON.stringify([data.toString('base64'),codec,width,height,signal])+')');
      const metadata=stream.pix_fmt==='yuv420p10le' && stream.color_transfer===transfer &&
        view.color?.transfer===signal && view.color?.primaries==='bt2020' && view.color?.matrix==='bt2020-ncl' && view.color?.fullRange===false;
      const sampleError=view.luma?Math.max(...levels.map((v,i)=>Math.abs(v-view.luma[i])),
        ...chroma.flatMap((uv,i)=>uv.map((v,j)=>Math.abs(v-view.colors[i][j])))):null;
      report.push({encoder,transfer,stream,view,explicit,metadata,sampleError,cpuError,gray,uv});
    }
  }
  return report;
}
