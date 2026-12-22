// Compare the projected screen only at the default 1920x1080 aligned cinema view.
// Skip a 5px margin to keep the surround out. Do not use this crop for seat views.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
const tag=process.argv[2]||'quality3';
if(!/^[a-z0-9_-]+$/i.test(tag))throw Error('bad tag');
const root='data/srE';
const scores=[];
function compare(a,b){
  const file=tag+'-'+a+'-vs-'+b;
  const src=mode=>['-framerate','4','-i',tag+'-'+mode+'-%d.png'];
  const zone='crop=1640:920:140:80,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p';
  const filter='[0:v]'+zone+'[a];[1:v]'+zone+'[b];[a][b]libvmaf=n_threads=4:model=version=vmaf_v0.6.1neg:feature=name=psnr|name=float_ssim:log_fmt=json:log_path='+file+'.json';
  execFileSync('ffmpeg',['-loglevel','error',...src(a),...src(b),'-filter_complex',filter,'-frames:v','12','-f','null','-'],{cwd:root,windowsHide:true});
  const data=JSON.parse(fs.readFileSync(root+'/'+file+'.json'));
  if(data.frames.length!==12)throw Error('not aligned');
  const result={a,b,...Object.fromEntries(Object.entries(data.pooled_metrics).map(([k,v])=>[k,v.mean]))};
  scores.push(result);console.log(result);
}
for(const mode of ['original-off','gaming-rgba','gaming-gpu','rtx-rgba','rtx-gpu']) compare(mode,'original-ref');
for(const mode of ['gaming','rtx'])compare(mode+'-gpu',mode+'-rgba');
fs.writeFileSync(root+'/'+tag+'-metrics.json',JSON.stringify(scores,null,2));
