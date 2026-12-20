// Run from the repo root to regenerate the two seamless data textures.
import {execFileSync} from 'node:child_process';
import {makeSample} from './fabrics.mjs';
for(const name of ['twill','nap']){
  const tex=makeSample(name==='twill',512);
  execFileSync('ffmpeg',['-v','error','-f','rawvideo','-pix_fmt','rgba','-s','512x512',
    '-i','pipe:0','-frames:v','1','-compression_level','9','-y','web/src/assets/seat-'+name+'.png'],
    {input:tex.image.data});
  tex.dispose();
}
