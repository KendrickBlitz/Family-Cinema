// Isolated material study. Loaded by preview.mjs only, never by the shipping app.
import * as THREE from 'three';

export function makeSample(twill,n=1024) {
  const mask=n-1, h=new Float32Array(n*n), rgba=new Uint8Array(n*n*4);
  let seed=103;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)-.5;
  const smooth=t=>t*t*(3-2*t);
  function noise(size) {
    const table=Float32Array.from({length:size*size},random);
    const at=(x,y)=>table[(y&(size-1))*size+(x&(size-1))];
    return (x,y)=>{
      const a=x*size/n,b=y*size/n,i=Math.floor(a),j=Math.floor(b);
      const u=smooth(a-i),v=smooth(b-j);
      return (at(i,j)*(1-u)+at(i+1,j)*u)*(1-v)+(at(i,j+1)*(1-u)+at(i+1,j+1)*u)*v;
    };
  }
  const warp=noise(n/128),weft=noise(n/128),brush=noise(n/16),fleck=noise(n/4);
  const yarn=(t)=>Math.sqrt(Math.max(0,1-(2*(t-Math.floor(t)) -1)**2));
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const fibre=fleck(x,y), mid=brush(x,y);
    if(twill){
      // Two over, two under. Move the crossover by one yarn per row.
      // Drift the strands together so that a long diagonal is not a ruler.
      const u=x/8+.8*warp(x,y)+.119*mid+.065*fibre;
      const v=y/8+.8*weft(x,y)+.119*brush(y,x)+.065*fibre;
      const phase=(Math.floor(u)-Math.floor(v))&3;
      const top=phase<2?yarn(u):yarn(v),cross=phase<2?yarn(v):yarn(u);
      const bend=Math.sin((u-v-.5)*Math.PI*.5);
      h[y*n+x]=.58*(top-.765)+.12*(cross-.77)+.054*bend+.072*mid+.16*fibre+.11*random();
    }else{
      // Dense, short pile without a warp grid or broad, cloudy colour patches.
      h[y*n+x]=.23*random()+.31*fibre+.18*fleck(x*2,y)+.15*mid+.058*brush(x*2,y);
    }
  }
  const get=(x,y)=>h[(y&mask)*n+(x&mask)];
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const i=(y*n+x)*4;
    const dx=get(x-1,y)-get(x+1,y),dy=get(x,y-1)-get(x,y+1);
    const s=127.5/Math.hypot(dx,dy,1);
    rgba[i]=Math.round(127.5+dx*s);
    rgba[i+1]=Math.round(127.5+dy*s);
    rgba[i+2]=Math.round(127.5+s);
    rgba[i+3]=THREE.MathUtils.clamp(Math.round(128+get(x,y)*195),0,255);
  }
  const map=new THREE.DataTexture(rgba,n,n);
  map.wrapS=map.wrapT=THREE.RepeatWrapping;
  map.generateMipmaps=true;
  map.magFilter=THREE.LinearFilter;
  map.minFilter=THREE.LinearMipmapLinearFilter;
  map.anisotropy=8;
  map.needsUpdate=true;
  return map;
}

const mode={value:0};
// Only the comparison build exposes A/B/C/D. C uses the production shader
// and maps unchanged. Keep the swatch control out of the shipping app.
export function applyStudy(shader){
  window.__seatMode=mode;
  shader.uniforms.sampleMode=mode;
  const source=shader.fragmentShader;
  const anchor='float clothRelief=1.;';
  if(!source.includes(anchor))throw Error('Missing fabric hook');
  shader.fragmentShader='uniform int sampleMode;\n'+source
    .replace(anchor,anchor+`
      float weave=sampleMode==1?1.:sampleMode==3?.76:0.;
      float fuzz=sampleMode==2?1.:sampleMode==3?.48:0.;
      if(seatFinish>.5 && sampleMode==0)diffuseColor.rgb=diffuse*vColor.rgb*vec3(.636,.644,.676);
    `)
    .replaceAll('*.76*clarity','*weave*clarity')
    .replaceAll('*.48*nap','*fuzz*nap')
    .replace('+.76*lost','+weave*lost')
    .replaceAll('.8202','.765+.115*fuzz')
    .replace('float lobe=.48*','float lobe=fuzz*')
    .replace('+.76*(.21*rim','+weave*(.21*rim')
    .replace('finishLight*.48*','finishLight*fuzz*');
}
