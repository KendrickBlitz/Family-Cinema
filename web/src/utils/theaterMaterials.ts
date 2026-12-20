import * as THREE from 'three';
import { seatBend, tierHalf } from '../types';
import { screenFrame, cols, rows, width, reflectionRow, atlasRows, portal, rearZ } from './screenTransport';
import { walnutPhase } from './theaterSurfaces';
import { makeHallProbes, probeShader } from './theaterProbes';

// Most finishes store tangent-space normals in RGB and roughness variation
// in A. Carpet has a distinct layout described at pileDetail below.
type Grain = 'hide'|'walnut'|'weave'|'pile'|'nap'|'upholstery';
type Finish = [grain:Grain,roughness:number,relief:number,repeatX:number,repeatY:number];
const finishes:Record<string,Finish> = {
  ash:     ['walnut',.47,.48,1,1],
  panel:   ['weave',.87,.42,3,3],
  vault:   ['weave',.92,.25,2,2],
  booth:   ['weave',.84,.33,24,15],
  apron:   ['pile',.89,.68,1,1],
  row:     ['pile',.89,.68,1,1],
  tread:   ['pile',.89,.68,1,1],
  steps:   ['weave',.92,.32,1,1],
  seat:    ['upholstery',.815,.67,3.36,4.48],
  curtain: ['nap',.88,.36,7,6],
};

// Load only on entering a detailed scene. All three carpet batches share
// the same source, including when the 1x1 stand-in is replaced.
function wovenMap(ready:(loaded:THREE.Texture)=>void,pile=false){
  const fallback=document.createElement('canvas');
  fallback.width=fallback.height=1;
  const ctx=fallback.getContext('2d')!;
  ctx.fillStyle=pile?'rgba(128,128,128,.565)':'rgba(128,128,255,.588)';
  ctx.fillRect(0,0,1,1);
  const map=new THREE.Texture(fallback);
  map.name=pile?'carpet-pile':'seat-weave';
  map.wrapS=map.wrapT=THREE.RepeatWrapping;
  map.minFilter=THREE.LinearMipmapLinearFilter;
  map.needsUpdate=true;
  if(typeof Image!=='undefined'){
    const image=new Image();
    image.onload=()=>{
      // Immutable GL storage cannot grow from the one-pixel placeholder.
      const loaded=new THREE.Texture(image);
      loaded.name=map.name;
      loaded.flipY=!pile;
      loaded.wrapS=loaded.wrapT=THREE.RepeatWrapping;
      loaded.repeat.copy(map.repeat);
      loaded.anisotropy=map.anisotropy;
      loaded.needsUpdate=true;
      ready(loaded);
      map.dispose();
    };
    map.addEventListener('dispose',()=>{image.onload=null;});
    image.src=pile?new URL('../assets/carpet-pile.png',import.meta.url).href:
      new URL('../assets/seat-weave.png',import.meta.url).href;
  }
  return map;
}

// Soft pebble leather. Build a seamless, irregular field only once when
// detailed materials are first enabled. No procedural noise per fragment.
function hideHeight(noise:()=>number){
  const cols=29,rows=24;
  const seeds=Array.from({length:cols*rows},()=>[.5+.88*noise(),.5+.88*noise()]);
  return (u:number,v:number)=>{
    const x=u*cols/(2*Math.PI)+.22*Math.sin(5*v+2*u)+.09*Math.sin(12*v+u);
    const y=v*rows/(2*Math.PI)+.24*Math.sin(4*u-3*v)+.07*Math.cos(13*u);
    const bx=Math.floor(x),by=Math.floor(y);
    let first=10,second=10;
    for(let j=by-1;j<=by+1;j++)for(let i=bx-1;i<=bx+1;i++){
      const seed=seeds[((j+rows)%rows)*cols+(i+cols)%cols];
      const d=(x-i-seed[0])**2+(y-j-seed[1])**2;
      if(d<first){second=first;first=d;}
      else if(d<second)second=d;
    }
    const gap=Math.sqrt(second)-Math.sqrt(first);
    // Rounded, compressed grain with a second, much finer pore scale.
    // Both feed the same mip chain and the same roughness lookup.
    return .147*THREE.MathUtils.smoothstep(gap,0,.32)-.085*first-.066+.054*noise()
      +.018*Math.sin(57*u+15*v+Math.sin(18*v))*Math.sin(49*v-11*u);
  };
}

function reliefMap(grain:Exclude<Grain,'upholstery'|'pile'>){
  const size=256, mask=size-1, height=new Float32Array(size*size);
  const pixels=new Uint8Array(size*size*4);
  let seed=351;
  const noise=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)-.5;
  const hide=grain==='hide'?hideHeight(noise):null;
  const tau=2*Math.PI;
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const u=x*tau/size,v=y*tau/size;
    let h:number;
    if(hide){
      h=hide(u,v);
    }else if(grain==='walnut'){
      const ring=walnutPhase(u,v);
      h=.24*Math.sin(17*ring)+.14*Math.sin(47*ring+Math.sin(2*u))+.11*noise();
    }else if(grain==='weave'){
      h=.28*Math.sin(48*u)*Math.cos(48*v)+.16*Math.sin(32*(u+v))+.26*noise();
    }else{
      h=.46*noise()+.075*Math.sin(48*u+Math.cos(9*v))+.11*Math.sin(7*u+4*v);
    }
    height[y*size+x]=h;
  }
  const get=(x:number,y:number)=>height[(y&mask)*size+(x&mask)];
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const i=(y*size+x)*4;
    const dx=get(x-1,y)-get(x+1,y),dy=get(x,y-1)-get(x,y+1);
    const n=127/Math.sqrt(1+dx*dx+dy*dy);
    pixels[i]=Math.round(127.5+dx*n);
    pixels[i+1]=Math.round(127.5+dy*n);
    pixels[i+2]=Math.round(127.5+n);
    pixels[i+3]=THREE.MathUtils.clamp(Math.round(128-174*get(x,y)),0,255);
  }
  const map=new THREE.DataTexture(pixels,size,size);
  map.name=grain;
  map.wrapS=map.wrapT=THREE.RepeatWrapping;
  map.generateMipmaps=true;
  map.minFilter=THREE.LinearMipmapLinearFilter;
  map.magFilter=THREE.LinearFilter;
  map.needsUpdate=true;
  return map;
}

type Base=THREE.MeshBasicMaterial|THREE.MeshLambertMaterial;
// Load only when the full fabric is requested. Empty maps use a neutral
// texel until both swatches are ready. Changing scenes cancels callbacks.
function fabricLayer(src:string,changed:()=>void){
  const flat=new THREE.DataTexture(new Uint8Array([128,128,255,128]),1,1);
  flat.needsUpdate=true;
  const uniform:{value:THREE.Texture}={value:flat};
  const image=typeof Image==='undefined'?null:new Image();
  if(image){
    image.onload=()=>{
      const map=new THREE.Texture(image);
      map.wrapS=map.wrapT=THREE.RepeatWrapping;
      map.flipY=false;
      map.anisotropy=uniform.value.anisotropy;
      map.needsUpdate=true;
      uniform.value=map;
      image.onload=null;
      flat.dispose();
      changed();
    };
    image.src=src;
  }
  return {uniform,dispose(){
    if(image)image.onload=null;
    uniform.value.dispose();
  }};
}

// Reflect only the physical aperture. Patches already contain the cropped
// movie, with the inactive part of the aperture black. A reflection must
// still work with the entire screen behind the viewer.
const filmReflection=`
  uniform sampler2D screenPatches;
  uniform vec2 patchExtent;
  uniform bool reflectFilm;
  // Patches store sqrt(radiance). Decode each tap before averaging, so a
  // moving bright patch keeps its energy as the reflected footprint widens.
  vec3 patchLight(vec2 uv,bool soft){
    // Leather samples the 30 ms aperture history. Metal still follows the
    // current frame. Clamp at texel centres so the atlas rows never bleed.
    vec2 dim=vec2(${cols}.,${rows}.);
    vec2 p=clamp(uv*dim,vec2(.5),dim-.5);
    vec3 s=soft ? texture2D(screenField,(p+vec2(0.,${reflectionRow}.))/vec2(${width}.,${atlasRows}.)).rgb
                : texture2D(screenPatches,uv).rgb;
    return s*s;
  }
  vec3 filmLobe(vec2 uv,vec2 r,bool soft){
    vec2 q=vec2(r.x,-r.y);
    return .4*patchLight(uv,soft)+.15*(patchLight(uv+r,soft)+patchLight(uv-r,soft)
                                  +patchLight(uv+q,soft)+patchLight(uv-q,soft));
  }
  vec3 filmReflectionAt(vec3 viewPos,vec3 N,float rough,float metal,float slope){
    vec3 eye=normalize(viewPos);
    vec3 origin=cameraPosition-viewPos*mat3(viewMatrix);
    vec3 ray=reflect(-eye,N)*mat3(viewMatrix);
    float dz=${screenFrame.z}-origin.z;
    if(ray.z>=-.001 || dz>=0.)return vec3(0.);
    vec2 hit=origin.xy+ray.xy*(dz/ray.z);
    vec2 uv=(hit-vec2(0.,${screenFrame.y}))/vec2(${screenFrame.width},${screenFrame.height});
    vec2 edge=.5*patchExtent-abs(uv);
    float graze=1.-clamp(dot(eye,N),0.,1.);
    float blur=.032+mix(.20,.082,metal)*smoothstep(.18,.57,rough)
                    +.04*graze*graze+.12*slope;
    vec2 mask=smoothstep(vec2(-blur),vec2(blur),edge);
    float coverage=mask.x*mask.y;
    if(coverage<=0.)return vec3(0.);
    uv+=.5;
    vec2 r=vec2(.68,1.)*blur;
    vec3 light=filmLobe(uv,r,metal<.5);
    float fresnel=mix(.022+.085*graze*graze,.37+.16*graze,metal);
    return light*(coverage*fresnel*(1.-.72*slope));
  }
`;

// Flatten the tips locally where trim bears on the carpet. All gaps are
// in metres, independent of the lightmap and material repeats.
function pileContact(kind:string){
  if(kind==='apron')return `
    float jamb=abs(abs(pileX)-${portal.x})-${portal.half};
    float mouth=1.-smoothstep(-.012,.012,jamb);
    float saddle=max(max(vPileGap-.088,-vPileGap-.046),jamb-.017);
    float leaf=${rearZ(portal.x)+portal.depth}+carpetUV.y*.40;
    float gap=mix(vPileGap-.039,min(max(-jamb,vPileGap-.016),leaf),mouth);
    float pressure=max(1.-smoothstep(0.,.055,gap),1.-smoothstep(0.,.038,saddle));
  `;
  if(kind==='row')return `
    float pressure=1.-smoothstep(.079,.117,${tierHalf}-abs(pileX));
  `;
  return `
    float sideGap=min(abs(pileX)-${tierHalf},${tierHalf+1.92}-abs(pileX));
    float pressure=max(vPileGap,1.-smoothstep(0.,.027,sideGap));
    pressure=max(pressure,.14*smoothstep(.974,1.,vMapUv.y));
  `;
}

// A single seamless swatch stores slopes in RG, brushing direction in B,
// and fibre height in A. Sample the direction on a larger, rotated grid.
// Both coordinates are in metres, independent of the painted light UVs.
const pileDetail=(kind:string)=>`
  vec2 carpetUV=vNormalMapUv;
  vec2 carpetDx=dFdx(carpetUV),carpetDy=dFdy(carpetUV);
  float pileX=carpetUV.x*.40;
  ${pileContact(kind)}
  pressure*=1.-smoothstep(.024,.088,.4*max(length(carpetDx),length(carpetDy)));
  vec2 tuftDx=carpetDx*1024.,tuftDy=carpetDy*1024.;
  float xx=dot(tuftDx,tuftDx),yy=dot(tuftDy,tuftDy),xy=dot(tuftDx,tuftDy);
  float major=sqrt(max(.00001,.5*(xx+yy+length(vec2(xx-yy,2.*xy)))));
  float minor=abs(tuftDx.x*tuftDy.y-tuftDx.y*tuftDy.x)/major;
  // Keep detail across the short axis at grazing angles. Suppress fine
  // relief once the long footprint exceeds the anisotropic filter.
  float tuftWeight=1.-smoothstep(1.45,5.8,max(minor,.18*major));
  vec2 napUV=mat2(.8,.6,-.6,.8)*carpetUV*.173;
  vec4 swath=texture2D(normalMap,napUV);
  float sweep=swath.b*2.-1.;
  vec4 detail=textureGrad(normalMap,carpetUV+vec2(.016,-.009)*sweep,carpetDx,carpetDy);
  float tips=(detail.a-.565)*tuftWeight*(1.-.64*pressure);
  float clump=(swath.a-.565)*(1.-smoothstep(8.,29.,major));
  vec2 slopes=(detail.rg*2.-1.)*tuftWeight*(1.-.72*pressure);
  vec3 grainNormal=vec3(slopes*normalScale,sqrt(max(.12,1.-dot(slopes,slopes))));
  roughnessFactor=clamp(roughnessFactor-.16*tips-.06*clump-.075*pressure,.78,.96);
  vec3 lookPile=normalize(vViewPosition);
  float edgePile=1.-clamp(dot(lookPile,tbn[2]),0.,1.);
  vec2 direction=normalize(vec2(.26+.68*sweep,1.));
  float alongPile=dot(lookPile,tbn[0]*direction.x+tbn[1]*direction.y);
  float rollPile=dot(slopes,direction);
  float pileShade=clamp(1.+1.07*tips+.36*rollPile+.15*clump
    +.095*sweep*alongPile+edgePile*edgePile*(.07+.10*alongPile),.46,1.58);
  pileShade*=1.-.40*pressure+.26*pressure*(1.-pressure);
  vec3 pileTint=vec3(.94,1.,1.01)+vec3(-.04,.05,.025)*(tips+sweep*.28);
`;

function physical(base:Base,kind:string,map:THREE.Texture,layers:ReturnType<typeof fabricLayer>[],probes:THREE.DataArrayTexture){
  const [,roughness,relief,x,y]=finishes[kind];
  map.repeat.set(x,y);
  const mat=new THREE.MeshStandardMaterial({
    map:base.map,vertexColors:base.vertexColors,normalMap:map,roughness,
    normalScale:new THREE.Vector2(relief,relief),
  });
  // Share the animated tint instead of copying each finish every frame.
  mat.color=base.color;
  if(kind==='seat')mat.defines.CINEMA_SEAT_FABRIC=1;
  mat.customProgramCacheKey=()=>base.customProgramCacheKey()+'-finish-'+kind;
  mat.onBeforeCompile=(shader,renderer)=>{
    const seat=kind==='seat',trim=kind==='ash'||kind==='steps',pile=finishes[kind][0]==='pile';
    if(pile){
      const roll=kind==='tread',wall=kind==='apron';
      const varying=roll||wall?'varying float vPileGap;\n':'';
      shader.vertexShader=varying+(roll?'attribute vec2 pileRoll;\n':wall?'attribute float wallGap;\n':'')+
        shader.vertexShader.replace('#include <uv_vertex>',`
          #include <uv_vertex>
          vNormalMapUv=vec2(position.x,-position.z)/.40;
          ${roll?'vNormalMapUv.y+=pileRoll.x/.40; vPileGap=pileRoll.y;':wall?'vPileGap=wallGap;':''}
        `);
      shader.fragmentShader=varying+shader.fragmentShader;
    }
    if(trim){
      shader.vertexShader='attribute float brassMask; varying float vBrass;\n'+shader.vertexShader
        .replace('#include <begin_vertex>','#include <begin_vertex>\nvBrass=brassMask;');
      shader.fragmentShader='varying float vBrass;\n'+shader.fragmentShader;
    }
    if(seat)shader.vertexShader='attribute vec2 grainUV; attribute vec4 seatShift,seatShade; varying vec3 vWelt;\n'+shader.vertexShader.replace('#include <uv_vertex>',`
      #include <uv_vertex>
      vWelt=vec3(grainUV.x,.06+.94*smoothstep(.42,.747,position.y),grainUV.y);
      vNormalMapUv=(normalMapTransform*vec3(finish< -1.5 ? uv : grainUV,1.)).xy;
      float seatBlend=0.;
      // Use row distance exactly as in chairs.updateLod. The entire blend
      // finishes before either side of the hysteresis interval is reached.
      #ifdef USE_INSTANCING
        vec3 seatOrigin=instanceMatrix[3].xyz;
        vNormalMapUv+=fract(seatOrigin.xz*vec2(.417,.657));
        seatOrigin.z+=${seatBend}*seatOrigin.x*seatOrigin.x;
        seatOrigin.x=clamp(cameraPosition.x,-4.05,4.05);
        float rowDistance=distance(cameraPosition,seatOrigin);
        vWelt.y*=1.-smoothstep(9.4,11.08,rowDistance);
        if(seatShift.w>3.5)seatBlend=smoothstep(1.62,2.42,rowDistance);
        else if(seatShift.w>2.5)seatBlend=smoothstep(2.36,3.44,rowDistance);
        else if(seatShift.w>1.5)seatBlend=smoothstep(5.5,7.48,rowDistance);
        else if(seatShift.w>.5)seatBlend=smoothstep(9.4,11.08,rowDistance);
      #endif
    `).replace('#include <color_vertex>',`
      #include <color_vertex>
      vColor.rgb*=1.+2.*seatShade.w*seatBlend;
    `).replace('#include <beginnormal_vertex>',`
      #include <beginnormal_vertex>
      objectNormal+=seatShade.xyz*(2.*seatBlend);
    `).replace('#include <begin_vertex>',`
      #include <begin_vertex>
      transformed+=seatShift.xyz*seatBlend;
    `);
    shader.fragmentShader=shader.fragmentShader.replace('#include <normal_fragment_maps>',pile?pileDetail(kind)+`
      normal=normalize(tbn*grainNormal);
    `:`
      vec4 detail = texture2D(normalMap,vNormalMapUv);
      vec3 grainNormal = detail.xyz * 2. - 1.;
      grainNormal.xy *= normalScale;
      ${kind==='booth'?`
        // Keep felt relief off the projection window and door leaves.
        if (vMapUv.x > .5) {
          grainNormal.xy *= .26;
          roughnessFactor=.61;
        } else if (vMapUv.y < .5) {
          grainNormal=vec3(0.,0.,1.);
          roughnessFactor=.29;
          detail.a=.5;
        }`:''}
      ${seat?`
        // Width in cross-section coordinates per pixel, including at
        // oblique angles. Evaluate derivatives outside finish branches.
        float weltPixel=max(.001,fwidth(vWelt.x));
        // Keep the fine nap near the viewer. At a grazing angle or at a
        // distance, transition to the broad, resolved shape of the cushion.
        vec2 texels=vNormalMapUv*vec2(textureSize(normalMap,0));
        float footprint=max(length(dFdx(texels)),length(dFdy(texels)));
        // Fade the diagonal twill before an individual repeat becomes
        // subpixel. A slightly longer falloff preserves folds at midrange.
        float resolved=1.-smoothstep(1.45,4.65,footprint);
        grainNormal.xy*=seatFinish>.5 ? .05+.95*resolved : .32;
        float variance=max(0.,1.-length(detail.rgb*2.-1.));
        float grain=detail.a-.588235;

        // Match the preview's 1024-pixel thread pitch on a smaller
        // repeating tile. Use the long axis of the pixel footprint.
        vec2 yarnUV=vNormalMapUv*2.72;
        vec2 dx=dFdx(yarnUV)*512., dy=dFdy(yarnUV)*512.;
        float xx=dot(dx,dx), yy=dot(dy,dy), xy=dot(dx,dy);
        float pixel=sqrt(.5*(xx+yy+length(vec2(xx-yy,2.*xy))));
        float alignment=clamp(length(cross(tbn[0],tbn[1])),0.,1.);
        float clarity=(1.-smoothstep(1.65,4.05,pixel))*smoothstep(.14,.68,alignment);
        float nap=1.-smoothstep(1.3,5.6,pixel);
        float clothRelief=1.;
        if(seatFinish<-.5){
          grainNormal.xy*=vec2(.045,.26);
          roughnessFactor=clamp(.33+grain*.14,.30,.38);
          metalnessFactor=.68;
        }else if(seatFinish>.32 && seatFinish<.5){
          // Moulded shell: very little nap or reflected light.
          grainNormal.xy*=.09;
          roughnessFactor=.74;
        }else if(seatFinish<.5){
          // Explicit gradients keep seams and distant highlights stable.
          const float hideScale=6.44;
          const float ratio=hideScale/(2.72*512.);
          vec4 hide=textureGrad(seatHide,vNormalMapUv*hideScale,dx*ratio,dy*ratio);
          float pores=(1.-smoothstep(1.55,4.6,pixel))*smoothstep(.1,.52,alignment);
          grainNormal=vec3((hide.xy*2.-1.)*.78*pores,1.);
          grain=(hide.a-.502)*pores;
          variance=max(0.,1.-length(hide.xyz*2.-1.));
          // The hand rest is softer and less glossy than the bolster.
          float hideBase=seatFinish>.12 ? .535 : .465;
          roughnessFactor=clamp(hideBase+grain*.57+.042*(1.-pores),.425,.60);
        }else{
          grainNormal=vec3(0.,0.,1.);
          roughnessFactor=.87;
          if(nap>0.){
            vec4 yarn=textureGrad(seatTwill,yarnUV,dx/512.,dy/512.);
            vec4 pile=textureGrad(seatNap,vNormalMapUv*1.94,dx*(1.94/2.72/512.),dy*(1.94/2.72/512.));
            vec2 slope=(yarn.xy*2.-1.)*.76*clarity*.88+(pile.xy*2.-1.)*.48*nap*.79;
            grainNormal=vec3(slope,1.);
            float depression=(yarn.a-.502)*.76*clarity;
            float tip=(pile.a-.502)*.48*nap;
            clothRelief=clamp(1.+1.48*depression+1.06*tip,.54,1.45);
            float lost=max(0.,1.-length(yarn.rgb*2.-1.));
            roughnessFactor=clamp(.85-.16*depression-.12*tip+.43*lost*nap,.82,.91);
          }
        }
        // Compensate for lost microfacet variance in the filtered normal.
        if(seatFinish<.5)roughnessFactor=sqrt(min(.98,roughnessFactor*roughnessFactor+min(.115,variance*2.5)));
      `:`
        roughnessFactor=clamp(roughnessFactor+(detail.a-.5)*.34,.24,1.);
      `}
      ${trim?`
        float inlay=smoothstep(.16,.84,vBrass);
        // Attenuate the texture across the brushing direction. The mask is
        // part of the existing mesh, including the narrow returns.
        grainNormal.xy*=mix(vec2(1.),vec2(.055,.32),inlay);
        roughnessFactor=mix(roughnessFactor,clamp(.34+.1*(detail.a-.5),.30,.38),inlay);
        metalnessFactor=.68*inlay;
      `:''}
      normal=normalize(tbn*grainNormal);
      ${seat||trim?`
        // Filter the geometric normal independently of texture mipmaps.
        // Widen the lobe on small curved bevels, not on flat brushed faces.
        vec3 nx=dFdx(tbn[2]),ny=dFdy(tbn[2]);
        float slope=smoothstep(.025,.46,sqrt(dot(nx,nx)+dot(ny,ny)));
        roughnessFactor=sqrt(min(1.,roughnessFactor*roughnessFactor+.16*slope));
      `:''}
    `).replace('#include <opaque_fragment>',`
      ${base instanceof THREE.MeshBasicMaterial?`
        // Preserve the architectural wash painted into the base colour.
        outgoingLight=mix(totalDiffuse,diffuseColor.rgb,.76)+totalSpecular*.65;`:''}
      ${kind==='steps'||kind==='panel'||kind==='vault'?`
        // Short felt fibres catch light at oblique angles. Modulate only
        // the room finish, before the separate movie light is applied.
        float nap=1.-clamp(dot(normal,normalize(vViewPosition)),0.,1.);
        outgoingLight*=mix(.92+.29*nap*nap+.39*(detail.a-.5),1.,${trim?'inlay':'0.'});`:''}
      ${seat?`
        if(seatFinish>.5)outgoingLight*=clothRelief;
        else if(seatFinish>=-.5 && seatFinish<.32){
          // Broad grazing sheen on hide, feathered over the leather grain.
          // The matte shell and cloth do not inherit this highlight.
          vec3 eye=normalize(vViewPosition);
          vec3 smoothN=normalize(mix(tbn[2],normal,.54));
          float edge=1.-clamp(dot(smoothN,eye),0.,1.);
          // A long, soft cove on either side of the hall. Their highlights
          // roll over the curved hide and break up along the grain.
          vec3 reflected=reflect(-eye,smoothN)*mat3(viewMatrix);
          float gloss=1.-smoothstep(.43,.61,roughnessFactor);
          float spread=mix(.64,.37,gloss);
          float band=abs(abs(reflected.x)*.64-reflected.y*.768);
          float roll=(1.-smoothstep(.0,spread,band))*smoothstep(.0,.52,reflected.y);
          float rim=edge*edge;
          outgoingLight*=1.-grain*.46+.095*rim;
          vec3 reflection=mix(diffuseColor.rgb,vec3(.092,.099,.096),.42);
          outgoingLight+=finishLight*reflection*((.13+.28*gloss+.20*rim)*roll+.19*rim);
        }
      `:''}
      ${seat||trim?`
        // Keep the long brushed glint and blend in the nearby architecture.
        float satin=${seat?'step(-1.5,seatFinish)*step(seatFinish,-.5)':'inlay'};
        if(satin>0.){
          vec3 reflected=reflect(-normalize(vViewPosition),normal);
          vec3 roomDir=reflected*mat3(viewMatrix);
          float r=dot(roomDir,vec3(.772,.512,-.377));
          float spread=mix(.094,.178,smoothstep(.30,.42,roughnessFactor))+.25*slope;
          float key=1.-smoothstep(.01,spread,abs(r-.23));
          float fill=1.-smoothstep(.012,spread*1.6,abs(r+.63));
          float glint=.035+.79*key+.21*fill+.075*max(roomDir.y,0.);
          vec3 tint=mix(diffuseColor.rgb,sqrt(max(diffuseColor.rgb,vec3(0.))),.28*key);
          outgoingLight+=satin*tint*finishLight*glint*(1.-.53*slope);
        }
        // Avoid isolated bright pixels when metal bevels become subpixel.
        float resolvedFilm=1.-smoothstep(${seat?'3.2,8.5':'2.8,7.6'},length(vViewPosition));
        float probeWeight=resolvedFilm*${seat?'(seatFinish>=-.5 && seatFinish<.32 ? .22 : satin)':'satin'};
        if(reflectFilm && probeWeight>.001 && (finishLight>0. || screenGain>0.)){
          vec3 probeN=normalize(mix(tbn[2],normal,.16));
          vec4 env=localEnvironment(vViewPosition,probeN,roughnessFactor,slope);
          float graze=1.-clamp(dot(normalize(vViewPosition),probeN),0.,1.);
          vec3 tint=mix(vec3(.92,.99,1.),vec3(1.,.93,.79),satin);
          vec3 room=env.rgb*finishLight*.46;
          if(screenGain>0.){
            // Only the existing low-frequency receiver may light a dark
            // hall. Do not repeat the direct aperture, lamps or captions.
            vec3 bounce=texture2D(screenField,screenUV).rgb;
            room+=bounce*bounce*min(1.25,screenGain)*env.a*.29;
          }
          outgoingLight+=tint*room*probeWeight*(.58+.72*graze*graze)*(1.-.55*slope);
        }
        if(reflectFilm && screenGain>0. && resolvedFilm>0. && (satin>.01 ${seat?'|| (seatFinish>=-.5 && seatFinish<.32)':''})){
          vec3 specN=normalize(mix(tbn[2],normal,.27));
          vec3 reflectedFilm=filmReflectionAt(vViewPosition,specN,roughnessFactor,satin,slope);
          vec3 tint=mix(vec3(1.),vec3(1.,.91,.73),.68*satin);
          outgoingLight+=tint*reflectedFilm*min(1.4,screenGain)*resolvedFilm*${seat?'1.':'.64*satin'};
        }
      `:''}
      ${seat?`
        if(seatFinish< -1.5){
          // Integrate a strip over the pixel instead of relying on a
          // single specular sample hitting the crest of the bevel.
          float s=vWelt.x;
          float halfPixel=.5*weltPixel;
          float coverage=clamp((min(1.,s+halfPixel)-max(-1.,s-halfPixel))/weltPixel,0.,1.);
          float faceDetail=1.-smoothstep(.35,1.65,weltPixel);
          vec3 worldEye=normalize(vViewPosition)*mat3(viewMatrix);
          vec3 worldP=cameraPosition-vViewPosition*mat3(viewMatrix);
          float crest=1.-smoothstep(.01,.55,abs(s-.36+.38*worldEye.y));
          float bevel=1.-smoothstep(.03,.28,abs(s+.74));
          float satinFace=mix(.42,.16+.90*crest+.16*bevel,faceDetail)*coverage;
          float sweep=clamp(.56*vWelt.z-.37*worldEye.x,-1.,1.);
          float wrap=vWelt.y*(1.-.66*sweep*sweep);
          // The arch rolls across the satin as one wide reflection. No
          // per-facet reflected rays on this very narrow curved surface.
          vec3 band=vec3(.22,.199,.161)*finishLight*(.27+.73*wrap);
          if(reflectFilm && screenGain>0.){
            vec2 uv=.5+patchExtent*clamp(vec2(worldP.x*.036+.44*sweep,
                                               .06-.22*worldEye.y),vec2(-.36),vec2(.36));
            vec2 spread=patchExtent*mix(vec2(.16,.14),vec2(.083,.11),faceDetail);
            band+=filmLobe(uv,spread,false)*vec3(.14,.13,.117)*min(1.4,screenGain)*wrap;
          }
          outgoingLight=outgoingLight*(.024+.066*faceDetail)+band*satinFace;
        }
      `:''}
      #include <opaque_fragment>
    `);
    // Run the existing screen / static light composition last. In
    // particular, don't tint or attenuate the movie's light twice.
    base.onBeforeCompile(shader,renderer);
    // Modulate reflected light only. No self-light on black frames.
    if(pile)shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
      outgoingLight*=pileShade*pileTint;
      #include <opaque_fragment>
    `);
    if(seat||trim){
      shader.uniforms.finishLight=shader.uniforms.houseMix;
      shader.uniforms.hallProbes={value:probes};
      shader.fragmentShader=shader.fragmentShader.replace('#include <common>',
        '#include <common>\nuniform float finishLight;\n'+filmReflection+probeShader);
    }
    if(seat){
      shader.uniforms.seatTwill=layers[0].uniform;
      shader.uniforms.seatNap=layers[1].uniform;
      shader.uniforms.seatHide=layers[2].uniform;
      shader.fragmentShader='uniform sampler2D seatTwill,seatNap,seatHide; varying vec3 vWelt;\n'+shader.fragmentShader;
    }
  };
  return mat;
}

export function theaterMaterials(root:THREE.Group,seat:Base,curtain:Base){
  const surfaces=new Map<Base,{kind:string,meshes:THREE.Mesh[],material?:THREE.MeshStandardMaterial}>();
  root.traverse(mesh=>{
    if(!(mesh instanceof THREE.Mesh))return;
    const base=mesh.material;
    const kind=base===seat?'seat':base===curtain?'curtain':mesh.name;
    if(!Object.hasOwn(finishes,kind))return;
    if(!surfaces.has(base))surfaces.set(base,{kind,meshes:[]});
    surfaces.get(base)!.meshes.push(mesh);
  });
  const maps=new Map<Grain,THREE.Texture>();
  const layers:ReturnType<typeof fabricLayer>[]=[];
  let probes:THREE.DataArrayTexture|undefined;
  let revision=0,filter=4;
  let enabled=false;
  function setMaterials(next:boolean){
    if(enabled===next)return;
    enabled=next;
    revision++;
    for(const [base,group] of surfaces){
      if(next && !group.material){
        const [grain]=finishes[group.kind];
        // Different UV transforms share one GPU texture per grain.
        const shared=maps.get(grain);
        const map=shared?shared.clone():grain==='upholstery'||grain==='pile'?wovenMap(loaded=>{
          for(const target of surfaces.values()){
            if(!target.material || finishes[target.kind][0]!==grain)continue;
            if(target!==group)target.material.normalMap?.dispose();
            target.material.normalMap=target===group?loaded:loaded.clone();
          }
          maps.set(grain,loaded);
          revision++;
        },grain==='pile'):reliefMap(grain);
        if(grain==='pile')map.anisotropy=8;
        if(grain==='upholstery'){
          map.anisotropy=filter;
          layers.push(fabricLayer(new URL('../assets/seat-twill.png',import.meta.url).href,()=>revision++),
            fabricLayer(new URL('../assets/seat-nap.png',import.meta.url).href,()=>revision++));
          const hide=reliefMap('hide');
          layers.push({uniform:{value:hide},dispose(){hide.dispose();}});
          for(const layer of layers)layer.uniform.value.anisotropy=filter;
        }
        if(!shared)maps.set(grain,map);
        probes??=makeHallProbes();
        group.material=physical(base,group.kind,map,layers,probes);
      }
      for(const mesh of group.meshes)mesh.material=next?group.material!:base;
    }
  }
  return {
    setMaterials,
    get revision(){return revision;},
    setFiltering(level:number){
      filter=Math.max(1,Math.min(8,level||4));
      for(const layer of layers){
        if(layer.uniform.value.anisotropy===filter)continue;
        layer.uniform.value.anisotropy=filter;
        layer.uniform.value.needsUpdate=true;
      }
      const map=maps.get('upholstery');
      if(map && map.anisotropy!==filter){
        map.anisotropy=filter;
        map.needsUpdate=true;
        revision++;
      }
    },
    dispose(){
      setMaterials(false);
      for(const {material} of surfaces.values()){
        material?.normalMap?.dispose();
        material?.dispose();
      }
      layers.forEach(layer=>layer.dispose());
      probes?.dispose();
      maps.clear();
      surfaces.clear();
    },
  };
}
