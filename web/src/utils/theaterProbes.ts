import * as THREE from 'three';
import { bearingZ, frameRake, port, portal, rearZ, roofPitch, screenFrame, vault } from './screenTransport';
import { canopyHeight } from './theaterSurfaces';

// A symmetric pair of angular maps at each depth: centre and aisle.
// RGB is the local house-light reflection. Alpha is visibility of the
// surrounding surfaces for reflected movie spill, not a picture of the film.
const columns=128, rows=64, aisle=5.75;
const washLevels=[.025,.32,.92,.55,.18];
const stations=[[-1.8,1.12],[2.5,1.96],[6.65,2.35]] as const;
const {smoothstep,clamp}=THREE.MathUtils;
const lobe=(d:number,w:number)=>Math.exp(-(d*d)/(w*w));

export function makeHallProbes(){
  const values=new Uint8Array(columns*rows*4*stations.length*2);
  let offset=0;
  function write(r:number,g:number,b:number,visibility:number){
    values[offset++]=Math.round(255*clamp(r,0,1));
    values[offset++]=Math.round(255*clamp(g,0,1));
    values[offset++]=Math.round(255*clamp(b,0,1));
    values[offset++]=Math.round(255*clamp(visibility,0,1));
  }
  // A coarse shell is sufficient for brushed metal. Intersect the sloped
  // roof and curved rear, then place the washes in the raised beam frames.
  for(const [z,y] of stations)for(const x of [0,aisle]){
    const floor=y-(z<0?vault.base:.86);
    for(let j=0;j<rows;j++){
      const angle=Math.PI*((j+.5)/rows-.5);
      const dy=Math.sin(angle),radial=Math.cos(angle);
      for(let i=0;i<columns;i++){
        const azimuth=2*Math.PI*((i+.5)/columns-.5);
        const dx=radial*Math.sin(azimuth),dz=radial*Math.cos(azimuth);
        const side=(vault.half-Math.sign(dx)*x)/Math.abs(dx);
        const up=dy-roofPitch*dz;
        const roof=up>0?(vault.base+vault.frontHeight+roofPitch*(z-vault.start)-y)/up:Infinity;
        const ground=dy<0?-floor/dy:Infinity;
        const end=dz<0?(screenFrame.z-z)/dz:(vault.back-z)/dz;
        let t=Math.min(side,roof,ground,end);
        const back=dz>0 && z+dz*t>rearZ(x+dx*t);
        if(back){
          let lo=0,hi=t;
          for(let k=0;k<7;k++){
            const m=.5*(lo+hi);
            if(z+dz*m>rearZ(x+dx*m))hi=m;
            else lo=m;
          }
          t=.5*(lo+hi);
        }
        const px=Math.abs(x+t*dx),h=y+t*dy,depth=z+t*dz;
        if(back){
          const canopy=lobe(h-canopyHeight(px),.34);
          const lintel=lobe(px-portal.x,1.04)*lobe(h-portal.top,.31);
          const inset=px<port.half && Math.abs(h-port.y)<port.height/2;
          const pool=inset?0:.53*canopy+.39*lintel;
          write(.024+pool,.045+.87*pool,.057+.68*pool,inset?0:.34+pool*.4);
        }else if(t===ground){
          const stairs=lobe(px-6.1,.55)*(.5+.5*Math.cos(depth*8.8));
          write(.012+.16*stairs,.026+.12*stairs,.037+.07*stairs,.12);
        }else if(t===end){
          // The real aperture is evaluated separately in filmReflectionAt.
          const trim=smoothstep(Math.max(px-screenFrame.width/2,Math.abs(h-screenFrame.y)-screenFrame.height/2),0,.6);
          write(.016*trim,.031*trim,.045*trim,.16*trim);
        }else{
          const shoulder=lobe(px-6.8,2.65)*smoothstep(h,1.1,4.6);
          const zFrame=depth+frameRake*(h-vault.base);
          let pool=0;
          for(let k=0;k<bearingZ.length;k++){
            pool+=(washLevels[k]??0)*lobe(zFrame-bearingZ[k]-.18,.44);
          }
          const light=pool*(.19+.79*shoulder);
          const blue=.32+.68*smoothstep(h,1,5);
          write(.037*blue+light,.084*blue+.86*light,.128*blue+.66*light,.17+.38*blue+.35*shoulder);
        }
      }
    }
  }
  const texture=new THREE.DataArrayTexture(values,columns,rows,stations.length*2);
  texture.name='Theater local reflections';
  texture.wrapS=THREE.RepeatWrapping;
  texture.minFilter=THREE.LinearMipmapLinearFilter;
  texture.magFilter=THREE.LinearFilter;
  texture.generateMipmaps=true;
  texture.needsUpdate=true;
  return texture;
}

export const probeShader=`
  uniform highp sampler2DArray hallProbes;
  vec4 probePair(vec2 uv,float layer,float lateral,float mip){
    vec4 centre=textureLod(hallProbes,vec3(uv,layer),mip);
    vec4 aisle=textureLod(hallProbes,vec3(uv,layer+1.),mip);
    return mix(centre,aisle,lateral);
  }
  vec4 localEnvironment(vec3 viewPos,vec3 N,float rough,float slope){
    vec3 p=cameraPosition-viewPos*mat3(viewMatrix);
    vec3 dir=reflect(-normalize(viewPos),N)*mat3(viewMatrix);
    // Mirror both position and direction. The centre maps are symmetric.
    if(p.x<0.)dir.x=-dir.x;
    if(dot(dir.xz,dir.xz)<1e-9)dir.z=.0001;
    vec2 uv=.5+vec2(atan(dir.x,dir.z)*.15915494,asin(clamp(dir.y,-1.,1.))*.31830989);
    float lateral=smoothstep(0.,${aisle},abs(p.x));
    float depth=smoothstep(${stations[0][0]},${stations[1][0]},p.z)
               +smoothstep(${stations[1][0]},${stations[2][0]},p.z);
    float layer=2.*step(1.,depth);
    float mip=clamp(.42+5.8*rough*rough+1.8*slope+.09*length(viewPos),.6,4.);
    return mix(probePair(uv,layer,lateral,mip),probePair(uv,layer+2.,lateral,mip),depth-.5*layer);
  }
`;
