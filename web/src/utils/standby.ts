import type {TheaterMember} from '../types';
import {StandbyBudget} from './resonanceLight';
import {createResonance,resonanceDuration} from './resonance';
import {createKinetic,kineticDuration} from './kinetic';
import * as THREE from 'three';
import {idleSurface,receiverSurface} from './theaterSurfaces';
import type {MotionOptions} from './animationSettings';

// Each slice is the incident light for a single emitter behind a slotted iris.
// Linear interpolation within slices, quadratic B-spline across lamp positions.
// Interpolate irradiance AFTER decoding each sqrt-compressed R8 texel.
export function createStandby(){
  const uniforms={
    poster:{value:idleSurface()},
    field:{value:null as THREE.DataTexture|null},
    arc:{value:new THREE.Vector3()},
    weights:{value:new THREE.Vector3()},
    axis:{value:new THREE.Vector2()},
    exposure:{value:0},
    atmosphere:{value:0},
  };
  const idle=new THREE.ShaderMaterial({
    uniforms,
    vertexShader:`
      varying vec2 tex;
      void main(){
        tex=uv;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader:`
      varying vec2 tex;
      uniform sampler2D poster,field;
      uniform vec3 arc,weights;
      uniform vec2 axis;
      uniform float exposure,atmosphere;
      float lamp(vec2 p,float i){
        float s=texture2D(field,vec2(p.x,(p.y+i)/12.)).r;
        return s*s;
      }
      float lightAt(vec2 p,vec3 i){
        return dot(weights,vec3(lamp(p,i.x),lamp(p,i.y),lamp(p,i.z)));
      }
      void main(){
        vec2 uv=vec2(tex.x,1.-tex.y);
        vec2 p=(uv-.5)*vec2(256.,144.);
        float r=length(p);
        float d=r-49.;
        float w=max(.09,fwidth(r));
        float disc=smoothstep(-w,w,d);
        float side=clamp(dot(p,axis)/max(r,.01),-1.,1.);
        float hot=max(0.,side), cold=max(0.,-side);
        float rim=1./(1.+d*d*(9./(1.+w*w)));
        float haze=1./(1.+.012*d*d);
        vec2 sampleAt=clamp(uv,vec2(.002,.0035),vec2(.998,.9965));
        float a=lightAt(sampleAt,arc);
        float b=lightAt(sampleAt,mod(arc+6.,12.));
        vec3 ivory=vec3(1.,.68,.39);
        vec3 ice=vec3(.12,.68,1.);
        vec3 light=ivory*a+ice*b*.81;
        vec3 glow=ivory*pow(hot,10.)+ice*pow(cold,7.)*.81;
        vec3 ink=texture2D(poster,tex).rgb;
        float vignette=1.-smoothstep(.66,1.13,length((uv-.5)*vec2(1.85,1.64)));
        // The dark pupil, polished edge and typographic layer stay sharp
        // even at focus distance. All projected shadows come from the atlas.
        vec3 rgb=vec3(.0014,.0029,.0075)*(.48+.52*disc);
        rgb+=haze*(vec3(.0018,.006,.012)+glow*.03)*(.19+.81*disc);
        rgb+=disc*light*atmosphere*(1.12+ink.g*4.);
        rgb+=rim*(vec3(.024,.059,.083)+.63*glow);
        rgb+=glow*(.67*rim+.043*haze)/(1.+155.*(1.-abs(side)));
        rgb+=ink.g*(.008+.08*glow)+ink.b*(vec3(.14,.22,.31)+glow*.32);
        rgb=(rgb*vignette+ink.r*vec3(.74,.84,.94))*exposure;
        gl_FragColor=vec4(rgb/(1.+.38*rgb),1.);
        #include <colorspace_fragment>
      }`,
  });
  let controller:AbortController|undefined, disposed=false, seconds=0;
  const waiting=new THREE.MeshBasicMaterial({color:0,fog:false,toneMapped:false});
  async function load(){
    controller=new AbortController();
    try{
      const res=await fetch('./standby/arc-v1.bin',{signal:controller.signal});
      if(!res.ok)return;
      const data=new Uint8Array(await res.arrayBuffer());
      if(disposed||data.length!==256*144*12)return;
      const map=new THREE.DataTexture(data,256,144*12,THREE.RedFormat);
      map.minFilter=map.magFilter=THREE.LinearFilter;
      map.needsUpdate=true;
      uniforms.field.value=map;
    }catch{ /* A missing optional atlas leaves the clean static poster. */ }
  }
  let lastPhase=-1, lastReduced=false;
  let kinetic:ReturnType<typeof createResonance>|undefined;
  let theme:MotionOptions['theme']|undefined;
  let kineticTime=0, nextDraw=0;
  let budget=new StandbyBudget(),sleeping=0;
  function sleep(dt:number){
    if(!kinetic)return;
    sleeping+=dt;
    if(sleeping>15){
      kinetic.dispose();kinetic=undefined;nextDraw=0;
      budget=new StandbyBudget();
    }
  }
  function present(dt:number, prefs:MotionOptions, quiet:boolean, reduceFlashes:boolean, renderer:THREE.WebGLRenderer,
    members:readonly TheaterMember[]=[],speaking:readonly string[]=[]){
    sleeping=0;
    if(prefs.theme!=='arc' && prefs.standby && !quiet && !reduceFlashes){
      if(theme!==prefs.theme){
        kinetic?.dispose();kinetic=undefined;theme=prefs.theme;
        kineticTime=nextDraw=0;budget=new StandbyBudget();
      }
      if(theme==='resonance')budget.observe(dt);
      const duration=theme==='resonance'?resonanceDuration:kineticDuration;
      const elapsed=Math.min(dt,.1);
      kineticTime=(kineticTime+elapsed*prefs.speed)%duration;
      nextDraw-=elapsed;
      if(kinetic && nextDraw>.0038)return kinetic.material;
      nextDraw=Math.max(0,nextDraw+1/(budget.level===2?30:60));
      kinetic??=theme==='resonance'?createResonance():createKinetic(uniforms.poster.value);
      return kinetic.render(renderer,kineticTime,prefs.brightness,members,speaking,budget.level,prefs.speed);
    }
    if(kinetic){
      kinetic.dispose();kinetic=undefined;
    }
    if(!controller)void load();
    const moving=prefs.standby && !quiet && !!uniforms.field.value;
    if(moving)seconds=(seconds+Math.min(dt,.1)*prefs.speed)%18;
    const t=moving?seconds/18:0;
    uniforms.exposure.value=prefs.brightness*.01;
    if(t===lastPhase && lastReduced===reduceFlashes)return idle;
    lastReduced=reduceFlashes;
    lastPhase=t;
    const turn=2*Math.PI*t;
    const lamp=10.5+12*t-1.03*Math.sin(turn);
    const k=Math.floor(lamp+.5), f=lamp-k;
    uniforms.arc.value.set((k+11)%12,k%12,(k+1)%12);
    uniforms.weights.value.set(.5*(.5-f)**2,.75-f*f,.5*(.5+f)**2);
    uniforms.axis.value.set(Math.cos(lamp*Math.PI/6),Math.sin(lamp*Math.PI/6));
    uniforms.atmosphere.value=reduceFlashes ? .76 : 1-.29*Math.cos(turn);
    return idle;
  }
  const receiverScreens=new Map<string,THREE.MeshBasicMaterial>();
  function receiver(mode:'audio'|'off'){
    let material=receiverScreens.get(mode);
    if(!material){
      material=new THREE.MeshBasicMaterial({map:receiverSurface(mode==='audio'),fog:false,toneMapped:false});
      receiverScreens.set(mode,material);
    }
    return material;
  }
  return {idle,waiting,present,sleep,receiver,
    get kineticMaterial(){return kinetic?.material},
    get phase(){return kinetic?kineticTime:seconds},
    dispose(){
      disposed=true;
      kinetic?.dispose();
      controller?.abort();
      uniforms.field.value?.dispose();
      uniforms.poster.value.dispose();
      idle.dispose();
      waiting.dispose();
      for(const screen of receiverScreens.values()){
        screen.map?.dispose();
        screen.dispose();
      }
      receiverScreens.clear();
    }
  };
}
