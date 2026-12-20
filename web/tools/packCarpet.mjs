// node web/tools/packCarpet.mjs from the repository root. No scene or
// lightmap input. Rasterise the tops of irregular yarn bundles on a torus.
import {execFileSync} from 'node:child_process';

const size=1024, mask=size-1, tau=2*Math.PI;
const heights=new Float32Array(size*size), groom=new Float32Array(size*size);
const index=(x,y)=>(x&mask)+size*(y&mask);
let seed=26141;
const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
const signed=()=>2*rand()-1;
const byte=x=>Math.round(Math.min(255,Math.max(0,x)));

// Periodic smooth patches of brushed pile. The renderer reads this field
// on a different scale from the individual tufts.
for(const n of [8,16,32]){
  const knots=Float32Array.from({length:n*n},signed);
  const at=(x,y)=>knots[(x%n)+n*(y%n)];
  const blend=x=>x*x*(3-2*x);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const u=x*n/size,v=y*n/size,i=Math.floor(u),j=Math.floor(v);
    const a=blend(u-i),b=blend(v-j);
    groom[index(x,y)]+=Math.sqrt(8/n)*((1-b)*((1-a)*at(i,j)+a*at(i+1,j))
      +b*((1-a)*at(i,j+1)+a*at(i+1,j+1)));
  }
}

// A dense, low bed and bent yarn tips. Keep the upper envelope of the
// fibres, including the parts that fall over the tile boundary.
function crown(x,y,r,h){
  const inv=1/(r*r);
  for(let v=Math.ceil(y-r);v<=y+r;v++)for(let u=Math.ceil(x-r);u<=x+r;u++){
    const d=((x-u)**2+(y-v)**2)*inv;
    if(d>=1)continue;
    const k=index(u,v);
    heights[k]=Math.max(heights[k],h*Math.sqrt(1-d));
  }
}
// Select the least crowded of several random root locations. Avoid a
// regular stitch pitch which would beat against the screen pixel grid.
const cells=64, buckets=Array.from({length:cells*cells},()=>[]);
const bucket=(x,y)=>buckets[(x&(cells-1))+cells*(y&(cells-1))];
const fibres=new Float32Array(size*size);
for(let i=0;i<14300;i++){
  let x,y,best=-1;
  for(let j=0;j<9;j++){
    const u=rand()*size,v=rand()*size;
    let gap=256;
    for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++){
      for(const [p,q] of bucket((u>>4)+a,(v>>4)+b)){
        const dx=Math.abs(p-u),dy=Math.abs(q-v);
        gap=Math.min(gap,Math.min(dx,size-dx)**2+Math.min(dy,size-dy)**2);
      }
    }
    if(gap>best){best=gap;x=u;y=v;}
  }
  bucket(x>>4,y>>4).push([x,y]);
  const angle=.9+1.1*groom[index(x,y)]+.74*signed();
  const r=4.2+.65*signed(),h=2.8+.42*signed();
  crown(x,y,1.71*r,.78*h);
  for(let f=0;f<13;f++){
    const t=rand()*tau,d=r*Math.sqrt(rand());
    const cx=x+d*Math.cos(t),cy=y+d*Math.sin(t);
    const lean=angle+.53*signed(),curl=.51*signed(),length=3.8+2.8*rand();
    const top=h*(1-.23*(d/r)**2)+.41*signed();
    const strength=.6+.4*signed();
    for(let s=0;s<=12;s++){
      const u=s/12;
      const px=cx+length*(u-.45)*Math.cos(lean+curl*u);
      const py=cy+length*(u-.45)*Math.sin(lean+curl*u);
      const arc=Math.sin(Math.PI*u);
      crown(px,py,1.16-.31*u,top*(.76+.27*arc));
      // Soft, tapered filament ridges bridge the round bundles. Resolve
      // these into the same swatch so they filter away with the slopes.
      for(let a=Math.floor(px);a<=px+1;a++)for(let b=Math.floor(py);b<=py+1;b++){
        const k=index(a,b);
        fibres[k]=Math.max(fibres[k],arc*strength*(1-((a-px)**2+(b-py)**2)));
      }
    }
  }
}
const pixels=Buffer.alloc(size*size*4);
let average=0;
for(let i=0;i<heights.length;i++){
  heights[i]+=.99*fibres[i];
  average+=heights[i]/heights.length;
}
const height=(x,y)=>heights[index(x,y)];
for(let y=0;y<size;y++)for(let x=0;x<size;x++){
  const i=index(x,y);
  const dx=(height(x-1,y)-height(x+1,y))*.68;
  const dy=(height(x,y-1)-height(x,y+1))*.68;
  const norm=127/Math.hypot(dx,dy,1);
  pixels[i*4]=byte(128+dx*norm);
  pixels[i*4+1]=byte(128+dy*norm);
  pixels[i*4+2]=byte(128+75*groom[i]);
  // Never encode zero alpha. Preserve normal precision on image decoders
  // which internally store premultiplied colours.
  pixels[i*4+3]=Math.max(48,byte(144+(heights[i]-average)*92));
}
execFileSync('ffmpeg',['-v','error','-f','rawvideo','-pix_fmt','rgba','-s',size+'x'+size,
  '-i','pipe:0','-frames:v','1','-compression_level','9','-y','web/src/assets/carpet-pile.png'],{input:pixels});
