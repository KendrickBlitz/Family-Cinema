// Run on a Windows NVIDIA test machine with FFmpeg and the compiled
// desktop/experiments/av1_p010.cpp exerciser. Never samples a real window.
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync} from 'node:fs';
import {resolve, join} from 'node:path';
import assert from 'node:assert/strict';
import {sequenceDepth} from '../src/utils/videoProfiles.ts';

const root=resolve('data/hdr38fix');
mkdirSync(root,{recursive:true});
const stream=join(mkdtempSync(join(root,'p010-')),'test.obu');
const run=(tool,args)=>execFileSync(tool,args,{windowsHide:true,maxBuffer:4*1024*1024});
console.log(run(resolve(process.argv[2]||join(root,'av1.exe')),[stream]).toString().trim());
const header=readFileSync(stream);
assert.equal(sequenceDepth('av1',header),10);
const probe=JSON.parse(run('ffprobe',['-v','error','-f','obu','-count_frames','-show_entries',
  'stream=codec_name,width,height,nb_read_frames,profile,pix_fmt,color_space,color_transfer,color_primaries',
  '-of','json',stream]));
assert.equal(probe.streams.length,1);
assert.deepEqual(probe.streams[0],{codec_name:'av1',width:1920,height:1080,nb_read_frames:'180',
  profile:'Main',pix_fmt:'yuv420p10le',color_space:'bt2020nc',color_transfer:'smpte2084',color_primaries:'bt2020'});
const rows=run('ffmpeg',['-v','error','-f','obu','-i',stream,'-vf','crop=1920:2:0:200',
  '-pix_fmt','yuv420p10le','-f','rawvideo','pipe:1']);
const frameSize=1920*2*3;
assert.equal(rows.length,frameSize*180);
for(let frame=0;frame<180;frame++){
  for(let bar=0;bar<10;bar++){
    const sample=rows.readUInt16LE(frame*frameSize+2*(bar*192+96));
    assert.equal(sample,480+bar,'luma mismatch at frame '+frame+' bar '+bar);
  }
}
console.log('AV1 Main 10, PQ BT.2020, 180 frames, all ten adjacent luma levels verified.');
