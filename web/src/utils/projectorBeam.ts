import * as THREE from 'three';
import type { ScreenLight } from './screenLight';
import { port, screenFrame, vault } from './screenTransport';

// Place the lens just inside the reveal so the sill cannot cut it in half
// when viewed from the aisle. The glass behind it stays in shadow.
const lensZ=vault.back+port.depth*.17;
const length=lensZ-screenFrame.z;
const radius=port.height*.32;
const {smoothstep}=THREE.MathUtils;

// Normal seated views (including the two outermost seats) skip both draws.
// The high side camera may face the movie while looking across the light path.
export function projectorAngle(camera:THREE.PerspectiveCamera){
  const {x,z}=camera.position,q=camera.quaternion;
  const fx=-2*(q.x*q.z+q.w*q.y),fz=2*(q.x*q.x+q.y*q.y)-1;
  const dz=screenFrame.z-z;
  const facing=(dz*fz-x*fx)/Math.max(.001,Math.hypot(x,dz));
  return Math.max(1-smoothstep(facing,.40,.91),smoothstep(Math.abs(x),4.28,5.62));
}

// Coordinates inside a rectangular frustum. z is the fraction of the
// distance from the projection port to the screen, not camera depth.
const common=`
  uniform sampler2D screenPatches;
  uniform vec2 patchExtent;
  uniform float screenGain, visibility;
  const vec3 lens=vec3(0.,${port.y},${lensZ});
  const vec3 axis=vec3(0.,${screenFrame.y-port.y},-${length});
  const vec2 halfFrame=vec2(${screenFrame.width/2},${screenFrame.height/2});
  vec2 span(float t){return mix(vec2(${radius}),halfFrame*patchExtent,t);}
  vec3 world(vec3 p){return lens+axis*p.z+vec3(p.xy,0.);}
  vec3 local(vec3 p){
    float t=(p.z-lens.z)/axis.z;
    return vec3(p.xy-lens.xy-axis.xy*t,t);
  }
  vec3 patchEnergy(vec2 uv){
    vec3 c=texture2D(screenPatches,.5+patchExtent*uv).rgb;
    return c*c;
  }
`;

// Suppress every ray that would hit the physical aperture, even when
// looking obliquely across it. Include the black bars and an AA margin.
const finish=`
  float apertureMask(vec3 ray){
    if(ray.z>=-.0001)return 1.;
    float d=(${screenFrame.z}-cameraPosition.z)/ray.z;
    vec2 offset=abs(cameraPosition.xy+d*ray.xy-vec2(0.,${screenFrame.y}))-halfFrame;
    return smoothstep(.045,.45,max(offset.x,offset.y));
  }
  vec4 scatter(vec3 energy){
    // Native drawing adds in display space. The separate scene pass adds
    // in linear space on the sRGB target. Keep the native glow restrained.
    #ifdef TONE_MAPPING
      energy*=toneMappingExposure;
    #endif
    vec4 encoded=linearToOutputTexel(vec4(energy,0.));
    float native=step(.03,linearToOutputTexel(vec4(.01)).r);
    return encoded*mix(1.,.59,native);
  }
`;

const vertexShader=common+`
  varying vec3 exitPoint, lamp;
  void main(){
    float t=.5-position.z;
    exitPoint=vec3(2.*position.xy*span(t),t);
    gl_Position=projectionMatrix*viewMatrix*vec4(world(exitPoint),1.);
    // Shared broad colour and brightness. A black movie emits zero light.
    vec3 sum=vec3(0.);
    for(int i=-2;i<=2;i++)for(int j=-1;j<=1;j++)
      sum+=patchEnergy(vec2(float(i)*.19,float(j)*.30));
    lamp=sum/15.;
  }
`;

const fragmentShader=common+finish+`
  varying vec3 exitPoint, lamp;
  // Fraction of the eye-to-exit segment inside a pair of opposing planes.
  float clipPair(vec2 eye,vec2 end){
    vec2 d=max(end,vec2(0.));
    vec2 f=(d+.000001)/(d+.000001-min(eye,vec2(0.)));
    return min(f.x,f.y);
  }
  void main(){
    vec3 eye=local(cameraPosition),p=exitPoint;
    vec3 ray=world(p)-cameraPosition;
    float mask=apertureMask(ray);
    if(mask<=0.)discard;
    vec2 a=span(eye.z),b=span(p.z);
    float path=clipPair(vec2(eye.z,1.-eye.z),vec2(p.z,1.-p.z));
    path=min(path,clipPair(a-eye.xy,b-p.xy));
    path=min(path,clipPair(a+eye.xy,b+p.xy));
    vec3 mid=mix(p,eye,path*.5);
    vec2 uv=mid.xy/span(mid.z);
    float edge=1.-smoothstep(.36,1.,max(abs(uv.x),abs(uv.y)));
    float depth=length(ray)*path;
    float falloff=1.-smoothstep(.06,.87,mid.z);
    float volume=depth/(depth+2.8)*edge*(.035+1.55*falloff*falloff);
    // A soft point at the actual lens. No sprite on the screen or
    // post-process bloom. The port remains behind the depth-tested trim.
    float spot=length(cross(lens-cameraPosition,normalize(ray)));
    float core=(1.-smoothstep(.055,.13,spot))*.00062/(.00062+spot*spot);
    vec3 radiance=mix(lamp,patchEnergy(uv*.39),.22);
    float y=dot(radiance,vec3(.2126,.7152,.0722));
    vec3 tint=mix(vec3(y),radiance,.42);
    float power=visibility*min(1.25,screenGain)*mask*smoothstep(.001,.036,y);
    gl_FragColor=scatter(power*tint*(.071*volume+2.54*core)/(1.+2.*y));
  }
`;

const dustVertex=common+`
  uniform float seconds,pixels;
  varying vec3 ray,energy;
  void main(){
    float seed=position.x*29.+position.z*163.;
    vec3 p=vec3(position.xy*span(position.z),position.z);
    p.xy+=vec2(.13*sin(seed+seconds*.31),.11*sin(seed*3.+seconds*.22));
    vec2 uv=p.xy/span(p.z);
    float edge=1.-smoothstep(.64,.98,max(abs(uv.x),abs(uv.y)));
    vec3 loc=world(p);
    ray=loc-cameraPosition;
    float dist=length(ray);
    vec3 c=patchEnergy(uv*.45);
    float y=dot(c,vec3(.2126,.7152,.0722));
    float nearFade=smoothstep(.7,2.3,dist)*(1.-smoothstep(9.,15.,dist));
    energy=mix(vec3(y),c,.31)*(.15+.09*sin(seed))*edge*nearFade*visibility
           *min(screenGain,1.)*smoothstep(.008,.12,y);
    gl_Position=projectionMatrix*viewMatrix*vec4(loc,1.);
    gl_PointSize=clamp((1.9+9./max(dist,1.))*(1.+.26*sin(seed*2.)),1.6,5.)*pixels;
  }
`;
const dustFragment=common+finish+`
  varying vec3 ray,energy;
  void main(){
    vec2 q=2.*gl_PointCoord-1.;
    float f=max(0.,1.-dot(q,q));
    gl_FragColor=scatter(energy*f*f*apertureMask(ray));
  }
`;

export function createProjector(scene:THREE.Scene,field:ScreenLight){
  const uniforms={...field.projector,visibility:{value:0},seconds:{value:0},pixels:{value:1}};
  // Preserve the environment pass's alpha hole for video and captions.
  const options={
    uniforms,depthWrite:false,depthTest:true,transparent:true,
    blending:THREE.CustomBlending,blendSrc:THREE.OneFactor,blendDst:THREE.OneFactor,
    blendSrcAlpha:THREE.ZeroFactor,blendDstAlpha:THREE.OneFactor,
  } as const;
  const shaft=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.ShaderMaterial({
    ...options,vertexShader,fragmentShader,side:THREE.BackSide,
  }));
  // Fixed world positions with bounded drift. Never respawn at the near plane.
  const dust=new THREE.BufferGeometry();
  const xyz:number[]=[];
  let seed=271;
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
  for(let i=0;i<72;i++){
    xyz.push((random()-.5)*1.84,(random()-.5)*1.84,.11+.8*random());
  }
  dust.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3));
  const motes=new THREE.Points(dust,new THREE.ShaderMaterial({
    ...options,vertexShader:dustVertex,fragmentShader:dustFragment,
  }));
  shaft.frustumCulled=motes.frustumCulled=false;
  shaft.visible=motes.visible=false;
  scene.add(shaft,motes);
  let lastRevision=-1,elapsed=0;
  return {
    update(camera:THREE.PerspectiveCamera,enabled:boolean,house:number,dt:number,pixels:number){
      const amount=enabled && uniforms.screenGain.value>0
        ? projectorAngle(camera)*(1-smoothstep(house,.02,.6)) : 0;
      uniforms.visibility.value=amount;
      shaft.visible=motes.visible=amount>.001;
      uniforms.pixels.value=pixels;
      // Animate with the film light. Paused frames remain cacheable.
      elapsed=Math.min(.08,elapsed+dt);
      if(lastRevision!==field.revision){
        if(shaft.visible)uniforms.seconds.value+=elapsed;
        elapsed=0;
      }
      lastRevision=field.revision;
    },
    dispose(){
      scene.remove(shaft,motes);
      shaft.material.dispose();shaft.geometry.dispose();
      motes.material.dispose();motes.geometry.dispose();
    },
  };
}
