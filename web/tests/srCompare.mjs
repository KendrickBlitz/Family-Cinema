import fs from 'node:fs';
import path from 'node:path';
import {inflateSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
const mean=a=>a.reduce((x,y)=>x+y,0)/a.length;
const round=v=>Math.round(v*100)/100;
export async function compare({js,root,mode,rates,report,save,samples}){
  const engines=(process.env.SR_ENGINES||'original,smart,gaming,rtx').split(',');
  const protect=process.env.SR_PROTECT!=='0';
  const perf=mode==='srPerf';
  const count=Number(process.argv[4]|| (perf?360:45));
  const info=await js('window.syncstageDesktop.videoEngines()');
  console.log('components',info);
  const run=(exe,args)=>execFileSync(exe,args,{cwd:root,windowsHide:true});
  const ff=['-f','rawvideo','-s','1920x1080','-pix_fmt','yuv420p','-i'];
  const len=1920*1080;
  const neutral=Buffer.alloc(len/2,128);
  const ref=perf?null:fs.readFileSync(path.join(root,'ref.yuv'));
  for(const engine of engines)for(const rate of rates){
    const file='av1-'+rate+'.obu';
    const bytes=fs.readFileSync(path.join(root,file));
    const packets=JSON.parse(run('ffprobe',['-v','error','-f','obu','-show_packets','-show_entries','packet=pos,size,flags','-of','json',file])).packets.map(p=>[+p.size,+p.pos,p.flags.includes('K')]);
    if(packets.length!==180||!packets[0][2])throw Error('Invalid fixture');
    const mbps=bytes.length*8/3e6;
    await js('clip(...'+JSON.stringify([1280,720,bytes.toString('base64'),packets])+')');
    const init=await js('beginSR('+JSON.stringify(engine)+','+protect+')');
    const line={engine,rate,mbps,protect,init:round(init)};
    if(perf){
      for(let repeat=0;repeat<2;repeat++){
        const rows=await js('perfSR('+count+')');
        if(rows.length<count*.3)throw Error('insufficient uploads');
        const gaps=rows.slice(1).map((r,i)=>r[1]-rows[i][1]).sort((a,b)=>a-b);
        const gpu=samples.filter(r=>r[0]>=rows[0][1]&&r[0]<=rows.at(-1)[1]);
        if(!gpu.length)throw Error('missing GPU metrics');
        const avg=i=>round(mean(gpu.map(r=>r[i])));
        // During automatic startup ordinary WebGL draws are not native inference.
        const enhanced=rows.filter(r=>engine.startsWith('auto-')?r[4]:r[2]);
        const out={...line,repeat,gpu:avg(1),decode:avg(2),memory:avg(3),samples:gpu.length,
          fps:round(rows.length*60/count),enhanced:round(enhanced.length*60/count),
          p95:round(gaps[Math.floor(gaps.length*.95)]),max:round(gaps.at(-1)),
          srMs:enhanced.length?round(mean(enhanced.map(r=>r[3]))):0};
        if(engine.startsWith('auto-')){
          out.ai={};
          for(const row of rows)out.ai[row[4]||'filter']=(out.ai[row[4]||'filter']||0)+1;
          const measured=rows.filter(r=>r[5]!=null);
          out.max3D=measured.length?Math.max(...measured.map(r=>r[5])):null;
          out.reason=rows.at(-1)[6];
        }
        console.log(JSON.stringify(out));report.push(out);save();
      }
    }else{
      if(process.env.SR_BLIND==='1'){
        if(!['smart','original','rtx','gaming'].includes(engine))throw Error('Choose a fixed engine');
        const iEnd=120;
        for(let i=0;i<=iEnd;i++){
          const take=i===48||i===iEnd;
          const url=await js('qualitySR('+i+','+(take?'"blind"':'false')+')');
          if(take){
            if(!url.startsWith('data:image/png;base64,'))throw Error('No image');
            fs.writeFileSync(path.join(root,'blind-'+rate+'-'+i+'-'+engine+'.png'),Buffer.from(url.split(',')[1],'base64'));
          }
        }
        console.log('Captured',engine,rate);
        await js('endSR()');
        continue;
      }
      const input=path.join(root,'view.yuv'),reference=path.join(root,'selected.yuv');
      fs.writeFileSync(input,'');fs.writeFileSync(reference,'');
      const take=new Set(Array.from({length:count},(_,i)=>Math.floor(i*180/count)));
      for(let i=0;i<180;i++){
        const result=await js('qualitySR('+i+','+take.has(i)+')');
        if(!take.has(i))continue;
        const y=inflateSync(Buffer.from(result,'base64'));
        if(y.length!==len)throw Error('bad readback');
        fs.appendFileSync(input,y);fs.appendFileSync(input,neutral);
        fs.appendFileSync(reference,ref.subarray(i*len*1.5,i*len*1.5+len));fs.appendFileSync(reference,neutral);
      }
      const log=engine+'-'+rate+'.json';
      run('ffmpeg',['-v','error',...ff,'view.yuv',...ff,'selected.yuv','-filter_complex',
        'libvmaf=n_threads=6:model=version=vmaf_v0.6.1\\\\:name=regular|version=vmaf_v0.6.1neg\\\\:name=neg:feature=name=psnr|name=float_ssim:log_fmt=json:log_path='+log,'-f','null','-']);
      const out=JSON.parse(fs.readFileSync(path.join(root,log)));
      const s=out.pooled_metrics;
      if(out.frames.length!==count)throw Error('count mismatch');
      Object.assign(line,{count,vmaf:s.regular.mean,neg:s.neg.mean,psnr:s.psnr_y.mean,ssim:s.float_ssim.mean});
      console.log(JSON.stringify(line));report.push(line);save();
    }
    await js('endSR()');
  }
}
