import {
  Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial,
  ShaderChunk, Vector2, Vector3, Vector4, WebGLRenderTarget, type Texture, type WebGLRenderer
} from 'three';
import { pictureSize, type PictureOptions } from './picture';

// Read and write display-referred RGB. Only the final screen material decodes
// sRGB, just like the unfiltered video and WebCodecs canvas paths.
const fragment = `
uniform sampler2D map;
uniform vec2 pixel;
uniform vec4 bounds;
uniform vec2 footprint;
uniform vec3 amount;
uniform bool reconstruct;
varying vec2 coord;
const vec3 Y = vec3(.2126,.7152,.0722);
vec3 readAt(vec2 uv){ return texture2D(map, clamp(uv,bounds.xy,bounds.zw)).rgb; }

// Four cubic weights per axis. Combine the inner pair in the linear sampler
// to evaluate a separable Catmull-Rom filter with nine lookups.
vec3 cubic(vec2 uv){
  vec2 st=uv/pixel-.5;
  vec2 f=fract(st);
  vec2 base=(floor(st)+.5)*pixel;
  vec2 a=-.5*f*(1.-f)*(1.-f);
  vec2 d=-.5*f*f*(1.-f);
  vec2 c=f*(.5+f*(2.-1.5*f));
  vec2 m=1.-a-d;
  vec2 lo=base-pixel, hi=base+2.*pixel, mid=base+pixel*c/m;
  return a.y*(a.x*readAt(lo)+m.x*readAt(vec2(mid.x,lo.y))+d.x*readAt(vec2(hi.x,lo.y)))
       + m.y*(a.x*readAt(vec2(lo.x,mid.y))+m.x*readAt(mid)+d.x*readAt(vec2(hi.x,mid.y)))
       + d.y*(a.x*readAt(vec2(lo.x,hi.y))+m.x*readAt(vec2(mid.x,hi.y))+d.x*readAt(hi));
}

float rangeGate(vec3 delta,float edge){
  vec3 v=abs(delta);
  return 1.-smoothstep(edge*.35,edge,max(max(v.r,v.g),v.b));
}

void main(){
  vec2 uv=coord;
  vec2 stride=pixel*max(vec2(1.),footprint);
  vec2 dx=vec2(stride.x,0.),dy=vec2(0.,stride.y);
  vec3 center=readAt(uv);
  vec3 left=readAt(uv-dx),right=readAt(uv+dx);
  vec3 top=readAt(uv+dy),bottom=readAt(uv-dy);
  vec3 lo=min(center,min(min(left,right),min(top,bottom)));
  vec3 hi=max(center,max(max(left,right),max(top,bottom)));
  vec3 color=center;
  if(footprint.x<.99){
    color=clamp(cubic(uv),lo,hi);
  }else if(footprint.x>1.08){
    vec2 q=.25*stride;
    vec3 box=.25*(readAt(uv+q)+readAt(uv-q)+readAt(uv+vec2(q.x,-q.y))+readAt(uv-vec2(q.x,-q.y)));
    color=mix(center,box,smoothstep(1.08,1.85,footprint.x));
    if(footprint.x>2.15){
      int n=footprint.x>3.2 ? 4 : 3;
      color=vec3(0.);
      for(int j=0;j<n;j++) for(int i=0;i<n;i++){
        vec2 p=(vec2(float(i),float(j))+.5)/float(n)-.5;
        color+=readAt(uv+p*stride);
      }
      color/=float(n*n);
    }
  }

  float contrast=dot(hi-lo,Y);
  if(reconstruct){
    // Work in the source neighbourhood. Estimate orientation from opposing
    // pairs, smooth along edges, and retain the stronger across-edge detail.
    vec4 l=vec4(dot(left,Y),dot(right,Y),dot(top,Y),dot(bottom,Y));
    float y=dot(center,Y);
    vec2 slope=abs(l.xz-l.yw);
    vec2 curvature=vec2(y)-.5*(l.xz+l.yw);
    vec2 cost=slope+abs(curvature);
    vec2 across=(cost+.02)/(cost.x+cost.y+.04);
    float detail=dot(curvature,across);
    float noise=dot(curvature,across.yx);
    float edge=smoothstep(.025,.13,contrast);
    float gain=amount.x*mix(.6,1.,1.-smoothstep(.55,.95,contrast));
    // Isolated impulses and high-contrast HUD strokes need little sharpening.
    float line=abs(curvature.x-curvature.y);
    gain*=1.-.7*smoothstep(.16,.42,line);
    float correction=mix(-noise*amount.y,detail*gain,edge);
    float limit=min(.068,contrast*.22);
    float yy=dot(color,Y);
    float bounded=clamp(yy+clamp(correction,-limit,limit),dot(lo,Y),dot(hi,Y));
    gl_FragColor=vec4(clamp(color+vec3(bounded-yy),0.,1.),1.);
    return;
  }
  // Bilateral smoothing in flat areas. Protect text, outlines and colour edges.
  if(amount.y>0. && contrast<.19){
    vec4 w=vec4(rangeGate(left-center,.095),rangeGate(right-center,.095),
                rangeGate(top-center,.095),rangeGate(bottom-center,.095));
    vec3 mean=(center+left*w.x+right*w.y+top*w.z+bottom*w.w)/(1.+dot(w,vec4(1.)));
    color=mix(color,mean,amount.y*(1.-smoothstep(.035,.19,contrast)));
  }

  if(amount.z>0. && contrast<.09){
    // Symmetric distant samples bridge shallow steps. Screen-space noise
    // stays stable on still frames and never enters the ambient light pass.
    float seed=fract(52.982*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))));
    vec2 offset=pixel*vec2(2.+seed*10.,10.-seed*7.);
    vec3 a=readAt(uv+offset), b=readAt(uv-offset);
    offset=vec2(-offset.y,offset.x);
    vec3 c=readAt(uv+offset), d=readAt(uv-offset);
    float weight=amount.z*(1.-smoothstep(.024,.09,contrast));
    vec3 delta=(a+b-2.*center)*rangeGate(a-b,.06)*rangeGate(a-center,.05)
              +(c+d-2.*center)*rangeGate(c-d,.06)*rangeGate(c-center,.05);
    color+=weight*(.22*delta+vec3((seed-.5)/255.));
  }

  // Limit luminance correction to the local neighbourhood to prevent halos.
  vec3 mean=.25*(left+right+top+bottom);
  float band=dot(center-mean,Y);
  float gain=amount.x*smoothstep(.024,.12,contrast)*(1.-.55*smoothstep(.4,1.,contrast));
  // Native and downscaled content already has strong edges.
  gain*=(1.-.78*smoothstep(.55,1.,footprint.x))*(1.-smoothstep(1.1,1.8,footprint.x));
  float detail=clamp(band*gain,-.085,.085);
  color=clamp(color+vec3(detail),min(color,lo),max(color,hi));
  gl_FragColor=vec4(clamp(color,0.,1.),1.);
}`;

// Filter the actual local pixel footprint on the silver screen. Unlike a
// full-screen AA pass this cannot soften UI, chat, or the rest of the room.
// The two derivatives follow the projected plane, not the window axes.
const screenFilter = `
uniform vec4 cinemaBounds;
vec4 screenSample(sampler2D movie, vec2 uv) {
  vec2 dx=dFdx(uv), dy=dFdy(uv);
  vec2 size=vec2(textureSize(movie,0));
  float span=max(length(dx*size),length(dy*size));
  if (span<=1.12) return texture2D(movie,uv);
  vec4 sum=vec4(0.);
  int n = span>3.35 ? 4 : (span>2.1 ? 3 : 2);
  for (int i=0;i<n;i++) {
    for (int j=0;j<n;j++) {
      vec2 tap=(vec2(float(i),float(j))+.5)/float(n)-.5;
      vec2 p=clamp(uv+dx*tap.x+dy*tap.y,cinemaBounds.xy,cinemaBounds.zw);
      sum+=textureLod(movie,p,0.);
    }
  }
  sum/=float(n*n);
  if (span>=1.65) return sum;
  return mix(texture2D(movie,uv),sum,smoothstep(1.12,1.65,span));
}`;

export function screenSampler(material:MeshBasicMaterial) {
  const bounds=new Vector4(0,0,1,1);
  material.onBeforeCompile=shader=>{
    shader.uniforms.cinemaBounds={value:bounds};
    shader.fragmentShader=screenFilter+'\n'+shader.fragmentShader.replace('#include <map_fragment>',
      ShaderChunk.map_fragment.replace('texture2D( map, vMapUv )','screenSample( map, vMapUv )'));
  };
  return (texture:Texture,width:number,height:number)=>{
    const {offset,repeat}=texture;
    const x=Math.min(.5/width,repeat.x*.5),y=Math.min(.5/height,repeat.y*.5);
    bounds.set(offset.x+x, offset.y+y,offset.x+repeat.x-x,offset.y+repeat.y-y);
  };
}

export function createPicturePass(renderer:WebGLRenderer){
  const scene=new Scene();
  const camera=new OrthographicCamera(-1,1,1,-1,0,1);
  const uniforms={
    map:{value:null as Texture|null},pixel:{value:new Vector2()},bounds:{value:new Vector4()},
    reconstruct:{value:false},footprint:{value:new Vector2()},amount:{value:new Vector3()}
  };
  const filter=new ShaderMaterial({uniforms,depthWrite:false,depthTest:false,
    vertexShader:'varying vec2 coord; void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:fragment});
  const geometry=new PlaneGeometry(2,2);
  const quad=new Mesh(geometry,filter);
  quad.frustumCulled=false;
  scene.add(quad);
  const material=new MeshBasicMaterial({fog:false,toneMapped:false});
  material.defines={DECODE_VIDEO_TEXTURE:''};
  // The close-up view uses the original single texture fetch.
  const filtered = new MeshBasicMaterial({fog:false,toneMapped:false});
  filtered.defines={DECODE_VIDEO_TEXTURE:''};
  const updateSampling=screenSampler(filtered);
  let current=material;
  let target:WebGLRenderTarget|undefined;
  let lastVersion=-1, lastOptions:PictureOptions|undefined;
  let sourceW=0,sourceH=0,viewW=0,viewH=0;
  // Compile against the offscreen colour space, without blocking the first
  // compressed frame on shader linking. Keep the input visible until ready.
  let warming=false, ready=false, disposed=false, compileFailed=false;
  function prepare(){
    if(compileFailed)throw new Error('Picture filter unavailable');
    if(ready || warming || disposed)return ready;
    if(!renderer.compileAsync)return true;
    const prior=renderer.getRenderTarget();
    const scratch=new WebGLRenderTarget(1,1,{depthBuffer:false,stencilBuffer:false});
    try{
      renderer.setRenderTarget(scratch);
      const task=renderer.compileAsync(scene,camera);
      warming=true;
      task.then(()=>{ready=true},()=>{compileFailed=true}).finally(()=>{
        warming=false;
        if(disposed)filter.dispose();
      });
    }finally{
      renderer.setRenderTarget(prior);
      scratch.dispose();
    }
    return false;
  }
  function release(){
    if(!target)return;
    target.dispose();target=undefined;
    filtered.map=material.map=null;uniforms.map.value=null;
    lastOptions=undefined;lastVersion=-1;
  }
  return {
    release,
    prepare,
    held:()=>target?current:null,
    draw(input:Texture,w:number,h:number,prefs:PictureOptions,area:{width:number;height:number}=renderer.domElement){
      const {width,height}=area;
      const resize=sourceW!==w || sourceH!==h || viewW!==width || viewH!==height || lastOptions?.scale!==prefs.scale;
      if(!target || resize){
        // Use integer pre-reduction where possible. A second fractional
        // bilinear resize before projection would erase small lettering.
        const fit=Math.min(width/w,height/h);
        const divisor=Math.max(1,Math.min(4,Math.floor(.55/fit)));
        const reduce=prefs.scale && fit<1;
        const [x,y]=pictureSize(w,h,reduce?w/divisor:width,reduce?h/divisor:height,
          prefs.scale,renderer.capabilities.maxTextureSize);
        if(!target){
          target=new WebGLRenderTarget(x,y,{depthBuffer:false,stencilBuffer:false,generateMipmaps:false});
          filtered.map=material.map=target.texture;
          filtered.needsUpdate=material.needsUpdate=true;
        }else target.setSize(x,y);
        sourceW=w;sourceH=h;viewW=width;viewH=height;
        uniforms.pixel.value.set(1/w,1/h);
        uniforms.footprint.value.set(w/x,h/y);
      }
      const cropChanged=!target.texture.repeat.equals(input.repeat) || !target.texture.offset.equals(input.offset);
      if(resize || cropChanged || uniforms.map.value!==input || input.version!==lastVersion || prefs!==lastOptions){
        // Never borrow samples outside the selected crop for the filter taps.
        const {offset,repeat}=input;
        const x=Math.min(.5/w,repeat.x*.5), y=Math.min(.5/h,repeat.y*.5);
        uniforms.bounds.value.set(offset.x+x,offset.y+y,offset.x+repeat.x-x,offset.y+repeat.y-y);
        uniforms.map.value=input;
        uniforms.reconstruct.value=!!prefs.reconstruct;
        uniforms.amount.value.set(prefs.sharpness*.01,prefs.noise*.01,prefs.deband*.01);
        const prior=renderer.getRenderTarget();
        try{
          renderer.setRenderTarget(target);
          renderer.render(scene,camera);
        }finally{ renderer.setRenderTarget(prior); }
        lastVersion=input.version;lastOptions=prefs;
      }
      current=prefs.scale && width<target.width*.89 ? filtered : material;
      if (current===filtered) updateSampling(input,target.width,target.height);
      target.texture.repeat.copy(input.repeat);
      target.texture.offset.copy(input.offset);
      return current;
    },
    dispose(){disposed=true;release();geometry.dispose();if(!warming)filter.dispose();filtered.dispose();material.dispose()}
  };
}
