// Offline texture conversion, not part of a client build. Run at repo root.
// Poly Haven Terlenka (CC0), photography colormass, processing Rico Cilliers
// https://polyhaven.com/a/terlenka — 1k OpenGL normal, roughness and displacement.
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';

const dir=process.argv[2] ?? 'data/velour-study';
const size=1024;
function read(channel,format){
  return execFileSync('ffmpeg',['-v','error','-i',join(dir,'terlenka_'+channel+'_1k.png'),
    '-vf','scale=1024:1024:flags=bilinear','-pix_fmt',format,'-f','rawvideo','-'],{maxBuffer:8<<20});
}
const normal=read('nor_gl','rgb48le'),rough=read('rough','gray16le'),disp=read('disp','gray16le');
// Strip low-frequency variations in dye and scanner illumination, keeping
// only yarn relief. Wrap the filter across tile boundaries.
const detail=new Float32Array(size*size),avg=new Float32Array(size*size);
for(let i=0;i<detail.length;i++){
  detail[i]=(121-disp.readUInt16LE(i*2)/257)*.91+(rough.readUInt16LE(i*2)/257-170)*.64;
}
for(let row=0;row<size;row++)for(let col=0;col<size;col++){
  let sum=0;
  for(let x=-10;x<=10;x++)sum+=detail[row*size+((col+x+size)%size)];
  avg[row*size+col]=sum/21;
}
const packed=Buffer.alloc(size*size*4);
for(let i=0;i<size*size;i++){
  // Boost fine slopes once, before mip generation. Filtered vector length
  // then measures how much subpixel normal variation the specular lobe lost.
  const x=(normal.readUInt16LE(i*6)/32767.5-1)*1.90;
  const y=(normal.readUInt16LE(i*6+2)/32767.5-1)*1.90;
  const z=normal.readUInt16LE(i*6+4)/32767.5-1;
  const n=127.5/Math.hypot(x,y,z);
  packed[4*i]=Math.round(127.5+x*n);
  packed[4*i+1]=Math.round(127.5+y*n);
  packed[4*i+2]=Math.round(127.5+z*n);
  let sum=0;
  for(let y=-10;y<=10;y++)sum+=avg[(i+y*size+detail.length)%detail.length];
  packed[4*i+3]=Math.round(Math.max(64,Math.min(236,150+detail[i]-sum/21)));
}
execFileSync('ffmpeg',['-v','error','-f','rawvideo','-s','1024x1024','-pix_fmt','rgba','-i','-',
  '-frames:v','1','-compression_level','9','-y','web/src/assets/seat-weave.png'],{input:packed});
