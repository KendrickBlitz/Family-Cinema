import * as THREE from 'three';

// Visible letters and their shadow mask always share the same instance
// positions, glyph selection and opacity. No pixel readback per frame.
export function glyphField(width:number,height:number){
  const target=new THREE.WebGLRenderTarget(width,height,{
    depthBuffer:false,minFilter:THREE.LinearMipmapLinearFilter,generateMipmaps:true
  });
  target.texture.name='ASCII coverage';
  return target;
}

export function maskScene(geometry:THREE.InstancedBufferGeometry,vertexShader:string,
  uniforms:Record<string,THREE.IUniform>){
  const scene=new THREE.Scene();
  const material=new THREE.ShaderMaterial({
    defines:{COVERAGE_PASS:1},uniforms,
    transparent:true,blending:THREE.AdditiveBlending,depthTest:false,depthWrite:false,
    vertexShader,
    fragmentShader:`uniform sampler2D atlas;
      varying vec2 tex;
      varying float density;
      void main(){
        float a=texture2D(atlas,tex).a*density;
        // R = combined coverage, G = glyphs, B = solid aperture only.
        gl_FragColor=vec4(1.,1.,0.,a);
      }`
  });
  const mesh=new THREE.Mesh(geometry,material);
  mesh.frustumCulled=false;
  scene.add(mesh);
  return {scene,material};
}

// Trace each light once per direction. Three coverage crossings preserve
// thin strokes and give a continuous penumbra as glyphs move across pixels.
export function glyphShadowRays(coverage:THREE.Texture,width=2048,slits=false){
  const target=new THREE.WebGLRenderTarget(width,2,{
    depthBuffer:false,minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter,wrapS:THREE.RepeatWrapping
  });
  const sources=[new THREE.Vector2(),new THREE.Vector2()];
  const scene=new THREE.Scene(),geometry=new THREE.PlaneGeometry(2,2);
  const material=new THREE.ShaderMaterial({
    defines:slits?{SLIT_PASS:1}:{},
    uniforms:{coverage:{value:coverage},sources:{value:sources}},
    depthTest:false,depthWrite:false,
    vertexShader:`void main(){gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader:`
      uniform sampler2D coverage;
      uniform vec2 sources[2];
      void main(){
        vec2 origin=sources[int(gl_FragCoord.y)];
        float a=6.2831853*gl_FragCoord.x/float(${width});
        vec2 dir=vec2(cos(a),sin(a));
        vec2 edge=(step(vec2(0.),dir)-origin)/dir;
        float endAt=min(edge.x,edge.y);
        vec3 hit=vec3(1.5);
        float depth=0.;
        float entry=1.5;
        #ifdef SLIT_PASS
          // March at sub-texel spacing. The coarse footprint tags the start
          // of a slit, never an occluder: only covered pixels absorb light.
          float ds=.9/length(dir*vec2(textureSize(coverage,0)));
          for(int i=0;i<2048;i++){
            float z=.003+float(i)*ds;
            if(z>endAt)break;
            vec2 uv=origin+z*dir;
            vec2 footprint=textureLod(coverage,uv,2.).rg;
            // Stay on the same sampling lattice when skipping empty cells.
            if(footprint.r==0.){i+=2;continue;}
            if(entry>1.45 && footprint.g>.055)entry=z;
            // Combined coverage saturates where glyphs cross a blade.
            // Read the two independent masks even on a fully inked pixel.
            vec3 mask=textureLod(coverage,uv,0.).rgb;
            float blade=smoothstep(.025,.63,mask.b);
            float ink=max(0.,mask.g-.025);
            float opacity=1.-(1.-blade)*exp(-.24*ink);
            depth+=(1.-depth)*opacity;
            hit=min(hit,mix(vec3(1.5),vec3(z),step(vec3(.155,.52,.865),vec3(depth))));
            if(depth>=.865)break;
          }
        #else
          for(int i=0;i<880;i++){
            float z=.003+float(i)*.0016;
            if(z>endAt)break;
            float amount=textureLod(coverage,origin+z*dir,0.).r;
            depth+=amount;
            hit=min(hit,mix(vec3(1.5),vec3(z),step(vec3(.09,.23,.46),vec3(depth))));
            if(depth>=.46)break;
          }
        #endif
        gl_FragColor=vec4(hit,entry)/1.5;
      }`
  });
  const mesh=new THREE.Mesh(geometry,material);
  mesh.frustumCulled=false;scene.add(mesh);
  return {
    texture:target.texture,
    draw(renderer:THREE.WebGLRenderer,camera:THREE.Camera,a:THREE.Vector2,b:THREE.Vector2,x:number,y:number){
      sources[0].set(.5+a.x*x,.5+a.y*y);
      sources[1].set(.5+b.x*x,.5+b.y*y);
      renderer.setRenderTarget(target);renderer.render(scene,camera);
    },
    dispose(){geometry.dispose();material.dispose();target.dispose()}
  };
}

export const glyphTransport=`
  uniform sampler2D glyphs;
  uniform sampler2D glyphDepth;
  float glyphPass(vec2 ray,float row){
    float z=length(ray);
    if(z<.006)return 1.;
    float angle=atan(ray.y,ray.x)/6.2831853;
    float pitch=1./float(textureSize(glyphDepth,0).x);
    float sum=0.;
    for(int i=-2;i<=2;i++){
      vec2 uv=vec2(angle+float(i)*pitch,.25+.5*row);
      vec3 hit=1.5*texture2D(glyphDepth,uv).rgb;
      vec3 pass=smoothstep(vec3(-.006),vec3(.003),hit-z);
      sum+=(3.-abs(float(i)))*dot(pass,vec3(.31,.42,.27));
    }
    return sum/9.;
  }
`;

// Avoid opaque background contamination from a renderer shared with
// the auditorium or another theme. Restore the incoming clear settings.
export function renderMask(renderer:THREE.WebGLRenderer,target:THREE.WebGLRenderTarget,
  scene:THREE.Scene,camera:THREE.Camera,previous:THREE.Color){
  renderer.getClearColor(previous);
  const alpha=renderer.getClearAlpha();
  try{
    renderer.setClearColor(0,0);
    renderer.setRenderTarget(target);
    renderer.render(scene,camera);
  }finally{renderer.setClearColor(previous,alpha)}
}
