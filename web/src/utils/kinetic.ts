import * as THREE from 'three';

// Screen-height coordinates. The same capsule endpoints drive the visible
// fins and both polar shadow maps. No camera, room light or video sampling.
const TAU=2*Math.PI, N=2048, maxParts=240;
const {sin,cos,abs,sqrt,atan2,min,max}=Math;
const dirX=new Float32Array(N),dirY=new Float32Array(N);
for(let i=0;i<N;i++){
  dirX[i]=cos(TAU*(i+.5)/N);
  dirY[i]=sin(TAU*(i+.5)/N);
}
const ease=(x:number)=>{const v=max(0,min(x,1));return v*v*(3-2*v)};

export class ShadowRows {
  depth=new Float32Array(N*2);
  clear(){this.depth.fill(3)}
  // Project the convex hull of two end discs. Only visit the angular span
  // they cover, then intersect the front face and both rounded caps exactly.
  trace(row:number,ax:number,ay:number,bx:number,by:number,r:number){
    const aa=ax*ax+ay*ay,bb=bx*bx+by*by;
    const dx=bx-ax,dy=by-ay;
    const length=sqrt(dx*dx+dy*dy);
    const tx=length>1e-7?dx/length:1,ty=length>1e-7?dy/length:0;
    const offset=ay*tx-ax*ty,along=ax*tx+ay*ty;
    const rr=r*r;
    if(min(aa,bb)<=rr || (abs(offset)<r && along<0 && along+length>0))return;
    const edge=offset-Math.sign(offset)*r;
    const angle=atan2(ay,ax),delta=atan2(ax*by-ay*bx,ax*bx+ay*by);
    const a=Math.asin(r/sqrt(aa)),b=Math.asin(r/sqrt(bb));
    const first=Math.floor((angle+min(-a,delta-b))*N/TAU);
    const end=Math.ceil((angle+max(a,delta+b))*N/TAU);
    for(let i=first;i<end;++i){
      const k=i&(N-1),u=dirX[k],v=dirY[k],idx=row*N+k;
      let z=this.depth[idx];
      if(length>1e-7){
        const t=edge/(v*tx-u*ty);
        const s=t*(u*tx+v*ty)-along;
        if(t>0 && t<z && s>=0 && s<=length)z=t;
      }
      const ca=u*ay-v*ax,cb=u*by-v*bx;
      if(abs(ca)<r && u*ax+v*ay>0)z=min(z,u*ax+v*ay-sqrt(rr-ca*ca));
      if(abs(cb)<r && u*bx+v*by>0)z=min(z,u*bx+v*by-sqrt(rr-cb*cb));
      this.depth[idx]=z;
    }
  }
}

export const kineticDuration=24;
export class KineticScore {
  points=new Float32Array(maxParts*4);
  finish=new Float32Array(maxParts*2);
  count=0;
  lights=[new THREE.Vector2(),new THREE.Vector2()];
  colors=[new THREE.Vector3(),new THREE.Vector3()];
  shadows=new ShadowRows();
  fade=1;
  softness=.012;
  wordmark=0;
  private bar(x:number,y:number,a:number,len:number,r:number,lit=0){
    const i=this.count++,h=.5*len;
    const dx=cos(a)*h,dy=sin(a)*h;
    this.points[i*4]=x-dx;this.points[i*4+1]=y-dy;
    this.points[i*4+2]=x+dx;this.points[i*4+3]=y+dy;
    this.finish[i*2]=r;this.finish[i*2+1]=lit;
  }
  private iris(time:number){
    // Three independent slotted drums around each light. Openings line up
    // briefly, sending a long beam through the opposite drum.
    this.colors[0].set(1.76,.34,.009);
    this.colors[1].set(.004,.56,2.13);
    this.softness=.010;
    for(let j=0;j<2;j++){
      const sign=j?1:-1;
      const x=sign*(.357+.041*cos(time*1.23)),y=sign*.125*sin(time*1.1-1.6);
      this.lights[j].set(x,y);
      for(let ring=0;ring<3;ring++){
        const radius=[.067,.141,.301][ring]*(1+.085*sin(time*1.6+ring));
        const speed=[.69,-.36,.19][ring];
        const phase=sign*(time*speed+.19*sin(time*1.5+ring))+.38*j;
        const blades=ring===2?9:7, segments=ring===0?1:ring===1?2:4;
        const width=[.49,.385,.275][ring]*(1+.17*cos(2*time-ring));
        for(let i=0;i<blades;i++)for(let s=0;s<segments;s++){
          const theta=phase+TAU*(i+width*((s+.5)/segments-.5))/blades;
          this.bar(x+radius*cos(theta),y+radius*sin(theta),theta+Math.PI*.5,
            radius*TAU*width/(blades*segments),[.007,.011,.014][ring],ring>0?-1:0);
        }
      }
    }
  }
  private pendulum(t:number){
    this.softness=.006;
    this.colors[0].set(.43,.6,.89);
    this.colors[1].set(.18,.24,.38);
    const phase=.6-t*1.1+.38*sin(t*1.5);
    const x=.13*sin(t-.8),y=.055*cos(t);
    const u=cos(phase),v=sin(phase);
    this.lights[0].set(x+.278*u,y+.278*v);
    this.lights[1].set(.76*cos(t*.47),.72*sin(t*.47));
    this.bar(x,y,0,0,.021);
    this.bar(x+.13*u,y+.13*v,phase,.244,.005);
    for(let i=0;i<92;i++){
      const a=i*TAU/92+.17*t;
      const wave=.5+.5*cos(a*2+.9*t);
      const h=.039+.199*wave*wave;
      const r=.373+.034*sin(a*3+t);
      const angle=a+.19+.8*wave;
      this.bar(x+r*cos(a)+h*.5*cos(angle),y+r*sin(a)+h*.5*sin(angle),
        angle,h,.0034+.002*wave);
    }
  }
  private tide(t:number){
    this.softness=.018;
    this.colors[0].set(.015,1.68,1.68);
    this.colors[1].set(2.08,.59,.12);
    this.lights[0].set(-.766+.052*sin(t*1.82),.42*cos(t*1.01));
    this.lights[1].set(.77-.051*sin(t*1.46),-.43*cos(t*1.01+.42));
    for(let j=-3;j<=3;j++)for(let i=-6;i<=6;i++){
      const x=i*.107,y=j*.112;
      const wave=sin(i*.49+j*.69-t*2.65);
      const turn=ease((t-.9-.11*i)/2.2)*(1-ease((t-4.3+.1*j)/1.5));
      const radius=(.019+.005*wave)*(1-.824*turn);
      this.bar(x+.014*sin(t*2+j*.4),y+.019*wave,
        .25+1.3*sin(t*1.9-.39*i-.42*j),turn*.041,radius);
    }
  }
  private crown(t:number){
    this.softness=.015;
    this.colors[0].set(1.12,.27,.03);
    this.colors[1].set(.17,.24,.36);
    this.lights[0].set(.78*cos(.92*t-1.6),.6*sin(.92*t-1.6));
    this.lights[1].set(-.79*cos(.7*t),.57*sin(.7*t));
    const progress=ease((t-.24)/4.3);
    for(let i=0;i<66;i++){
      const a=i*TAU/66;
      const distance=min(i,66-i)/33;
      const pulse=progress-distance;
      const turn=ease((pulse+.07)/.15);
      const theta=a-Math.PI*.5;
      const r=.338+.045*sin(theta*3+t*1.5)*(1-turn);
      const length=.117+.072*cos(3*theta+t*1.9)*(1-turn);
      const angle=theta+(i<=33?1:-1)*(.18+1.04*turn);
      const fire=ease((pulse+.082)/.064)*(1-.68*ease((pulse-.012)/.24));
      this.bar(r*cos(theta),r*sin(theta),angle,length,.006,fire);
    }
    this.wordmark=ease((t-3.44)/1.13);
  }
  update(seconds:number){
    this.count=0;this.wordmark=0;
    const beat=(seconds+.9)%kineticDuration;
    const t=beat%6;
    this.fade=ease(min(t,6-t)/.55);
    switch(Math.floor(beat/6)){
      case 0:this.iris(t);break;
      case 1:this.pendulum(t);break;
      case 2:this.tide(t);break;
      default:this.crown(t);
    }
    this.shadows.clear();
    for(let k=0;k<2;k++){
      const {x,y}=this.lights[k];
      for(let i=0;i<this.count;i++){
        const p=this.points,j=4*i;
        this.shadows.trace(k,p[j]-x,p[j+1]-y,p[j+2]-x,p[j+3]-y,this.finish[2*i]);
      }
    }
  }
}

const palette=`
  uniform vec2 lights[2];
  uniform vec3 colors[2];
  vec3 displayLight(vec3 linearLight){
    return sqrt(linearLight/(linearLight+vec3(.86)));
  }
`;
const atmosphere=`
  varying vec2 at;
  uniform sampler2D depthMap;
  uniform float blur,beat,chapter;
  // A narrow, tent-weighted arc of shadow tests approximates a finite source.
  float visible(vec2 dir,float row,float range){
    float sampleIndex=atan(dir.y,dir.x)*(2048./6.283185307)-.5;
    float first=floor(sampleIndex);
    float width=blur*326.;
    float sum=0.,total=0.;
    for(int i=-6;i<=7;i++){
      float offset=first+float(i)-sampleIndex;
      float k=max(0.,1.-abs(offset)/(width+1.));
      float z=texture2D(depthMap,vec2((first+float(i)+.5)/2048.,row)).r;
      float shadow=smoothstep(-.003,.003,z-range);
      if(chapter==2.)shadow=max(shadow,.29*smoothstep(.04,.65,range-z));
      sum+=k*shadow;
      total+=k;
    }
    return sum/total;
  }
  float dust(vec2 p){
    vec3 h=fract(p.xyx*vec3(.1031,.103,.0973));
    h+=dot(h,h.yzx+33.33);
    return fract((h.x+h.y)*h.z);
  }
  float noise(vec2 p){
    vec2 u=fract(p);u=u*u*(3.-2.*u);p=floor(p);
    return mix(mix(dust(p),dust(p+vec2(1.,0.)),u.x),
               mix(dust(p+vec2(0.,1.)),dust(p+vec2(1.)),u.x),u.y);
  }
  vec3 lamp(vec2 d,vec3 color,float row){
    float r=length(d);
    float v=visible(d,row,r);
    float inv=1./(1.+r*r*(chapter==0.?17.:10.));
    float halo=1./(1.+r*r*420.);
    float core=1./(1.+r*r*14000.);
    // A colored airlight floor preserves detail in the umbra. Hard shafts
    // soften with distance while the two light cores approach white.
    float ambient=chapter==0.?.009:chapter==2.?.11:.045;
    float power=chapter==0.?1.65:chapter==2.?1.09:.97;
    float fill=chapter==0.?.12:.026;
    return color*((ambient+v*power)*inv+fill*halo+5.*core)+
      vec3(1.,.98,.9)*(20.*core*core+.02*halo);
  }
  void main(){
    vec3 c=vec3(.0008,.0014,.004);
    c+=lamp(at-lights[0],colors[0],.25);
    c+=lamp(at-lights[1],colors[1],.75);
    vec2 drift=vec2(.093,-.19)*beat;
    float fog=noise(at*4.8+drift)+.48*noise(at*10.4-drift*.61)+.18*noise(at*22.+drift);
    c*=.7+.37*fog;
    gl_FragColor=vec4(displayLight(c)+.014*(dust(gl_FragCoord.xy)-.5),1.);
  }
`;
const blades=`
  varying vec2 localPos,at;
  varying vec3 dimension;
  varying vec2 tangent;
  void main(){
    float radius=dimension.y;
    float lit=max(0.,dimension.z);
    vec2 q=localPos;
    q.x-=clamp(q.x,-dimension.x,dimension.x);
    float d=length(q)-radius;
    vec2 n=q/max(.00001,length(q));
    vec2 normal=n.x*tangent+n.y*vec2(-tangent.y,tangent.x);
    vec3 edge=vec3(.008,.014,.028);
    for(int j=0;j<2;j++){
      vec2 delta=lights[j]-at;
      edge+=colors[j]*max(0.,dot(normal,normalize(delta)))/(.67+8.*dot(delta,delta));
    }
    if(dimension.z<0.)edge*=smoothstep(0.,.88,abs(n.y));
    float aa=max(.00054,.65*fwidth(d));
    float body=1.-smoothstep(-aa,aa,d);
    float bevel=smoothstep(-.0021,0.,d);
    float shininess=exp(-abs(d+.0009)*1550.);
    vec3 finish=vec3(.0015,.0022,.0045)+(.024*bevel+.085*shininess)*edge;
    vec3 hot=vec3(1.,.225,.02)*lit;
    float spill=max(0.,d);
    float glow=1./(1.+1300.*spill*spill);
    vec3 filament=(hot*3.+vec3(1.,.69,.23)*lit*lit*1.6)*
      (1.-smoothstep(-radius*.55,-radius*.21,d));
    vec3 rgb=mix(hot*.56*glow,finish+filament,body);
    float alpha=body+(1.-body)*max(.24*exp(-spill*230.),.65*lit*glow);
    gl_FragColor=vec4(displayLight(rgb),alpha);
  }
`;

export function createKinetic(poster:THREE.Texture){
  const score=new KineticScore();
  const depth=new THREE.DataTexture(score.shadows.depth,N,2,THREE.RedFormat,THREE.FloatType);
  depth.wrapS=THREE.RepeatWrapping;
  const common={lights:{value:score.lights},colors:{value:score.colors},
    depthMap:{value:depth},blur:{value:0},chapter:{value:0},beat:{value:0}};
  const scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(-1,1,1,-1,0,1);
  const sky=new THREE.Mesh(new THREE.PlaneGeometry(2,2),new THREE.ShaderMaterial({
    uniforms:common,depthTest:false,depthWrite:false,
    vertexShader:`varying vec2 at;
      void main(){at=position.xy*vec2(.888888889,.5);gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader:palette+atmosphere,
  }));
  const geo=new THREE.InstancedBufferGeometry();
  geo.setAttribute('position',sky.geometry.attributes.position);
  geo.setIndex(sky.geometry.index);
  const endpoints=new THREE.InstancedBufferAttribute(score.points,4).setUsage(THREE.DynamicDrawUsage);
  const properties=new THREE.InstancedBufferAttribute(score.finish,2).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('endpoints',endpoints);
  geo.setAttribute('properties',properties);
  const parts=new THREE.Mesh(geo,new THREE.ShaderMaterial({
    uniforms:common,transparent:true,depthTest:false,depthWrite:false,
    vertexShader:`
      attribute vec4 endpoints;
      attribute vec2 properties;
      varying vec2 localPos,at;
      varying vec3 dimension;
      varying vec2 tangent;
      void main(){
        vec2 axis=endpoints.zw-endpoints.xy;
        float len=length(axis);
        tangent=len>.000001?axis/len:vec2(1.,0.);
        dimension=vec3(.5*len,properties);
        float border=properties.x+mix(.016,.085,max(properties.y,0.));
        localPos=position.xy*vec2(.5*len+border,border);
        at=.5*(endpoints.xy+endpoints.zw)+tangent*localPos.x+vec2(-tangent.y,tangent.x)*localPos.y;
        gl_Position=vec4(at*vec2(1.125,2.),0.,1.);
      }`,
    fragmentShader:palette+blades,
  }));
  sky.frustumCulled=parts.frustumCulled=false;
  scene.add(sky,parts);
  // One reusable, square-root encoded target. No MSAA, depth, mip chain,
  // CPU readback, or secondary animation loop.
  const target=new THREE.WebGLRenderTarget(1280,720,{depthBuffer:false});
  const material=new THREE.ShaderMaterial({
    uniforms:{art:{value:target.texture},poster:{value:poster},gain:{value:0},wordmark:{value:0}},
    vertexShader:`varying vec2 tex;
      void main(){tex=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`
      varying vec2 tex;
      uniform sampler2D art,poster;
      uniform float gain,wordmark;
      void main(){
        vec3 c=texture2D(art,tex).rgb;
        float r=length((tex-.5)*vec2(1.6,1.24));
        float falloff=1.-.67*smoothstep(.47,1.07,r);
        vec3 rgb=c*c*falloff;
        if(wordmark>0.){
          rgb*=1.-wordmark*.9*(1.-smoothstep(.13,.31,r));
          rgb+=texture2D(poster,tex).r*wordmark*vec3(.98,.88,.74);
        }
        gl_FragColor=vec4(rgb*gain,1.);
        #include <colorspace_fragment>
      }`,
  });
  return {
    material,
    render(renderer:THREE.WebGLRenderer,seconds:number,brightness:number){
      score.update(seconds);
      common.blur.value=score.softness;
      common.beat.value=(seconds+.9)%6;
      common.chapter.value=Math.floor((seconds+.9)%kineticDuration/6);
      depth.needsUpdate=true;
      endpoints.needsUpdate=properties.needsUpdate=true;
      geo.instanceCount=score.count;
      material.uniforms.gain.value=brightness*.01*score.fade;
      material.uniforms.wordmark.value=score.wordmark;
      const previous=renderer.getRenderTarget();
      try{
        renderer.setRenderTarget(target);
        renderer.render(scene,camera);
      }finally{renderer.setRenderTarget(previous)}
      return material;
    },
    dispose(){
      depth.dispose();target.dispose();material.dispose();
      sky.material.dispose();parts.material.dispose();geo.dispose();sky.geometry.dispose();
    }
  };
}
