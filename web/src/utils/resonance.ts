import {glyphShadowRays,glyphField,glyphTransport,maskScene,renderMask} from './asciiLight';
import * as THREE from 'three';
import {ReciprocalField,fieldSize} from './resonanceLight';
import {Audience,capacity} from './resonanceRoom';
import {heartbeatAt,archDepth,resonanceGlyphs,seatCenter,seatColumns} from './resonanceMotion';
import type {TheaterMember} from '../types';
import {ShadowRows} from './kinetic';

// Screen coordinates in units of screen height. A strip keeps the same id
// from the first mote to the aperture, vault, seat and illuminated type.
const {sin,cos,min,max,exp,PI,sqrt}=Math;
const tau=2*PI, count=300, samples=7, rays=2048;
// Wall time, choreography phase and velocity. Cubic interpolation keeps
// speed continuous across the marks, including the wrap to the first frame.
const keys=[
  [0,0,.90],[5,4.7,.84],[9,7.5,.74],[12,10,.80],[16,13,.82],
  [21,18,.88],[25,21,.71],[29,23.8,.70],[35,28.8,.27],
  [43,30.6,.29],[48,33,.58],[52,36,.90]
];
export const resonanceDuration=52;
export function scorePhase(time:number){
  for(let i=1;i<keys.length;i++){
    const [end,b,vb]=keys[i];
    if(time>end)continue;
    const [start,a,va]=keys[i-1],span=end-start,u=(time-start)/span;
    return a+(b-a)*u*u*(3-2*u)+span*u*(1-u)*(va*(1-u)-vb*u);
  }
  return 36;
}
const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
function smooth(x:number){
  const v=min(1,max(0,x));
  return v*v*v*(10+v*(6*v-15));
}
// Analytic response to a step for a damped spring. Taper the tiny residual
// at rest so seeking, slow frames and loop boundaries are deterministic.
function spring(x:number){
  if(x<=0)return 0;
  if(x>=1)return 1;
  return 1-(1-smooth((x-.65)/.35))*exp(-7.5*x)*(cos(7.6*x)+7.5/7.6*sin(7.6*x));
}
function seed(i:number){
  let v=Math.imul(i+329,0x9e3779b1);
  v=Math.imul(v^(v>>>16),0x85ebca6b);
  return ((v^(v>>>13))>>>0)/4294967296;
}
function pulse(x:number){return exp(-x*x)}
// Periodic multi-octave flow. No frame-to-frame random numbers.
function drift(x:number,y:number,p:number){
  return .55*sin(x*4.7+p+.7*cos(y*3.8-p*2))+.3*sin(y*7.1+p*3+x)+.15*cos(x*12.9-y*6-p*5);
}

function seatEdge(t:number,flat:number,r:number,high:number,turn:number,out:{x:number;y:number}){
  const d=Math.abs(t)-flat,a=min(PI*.5,max(0,d/r));
  out.x=d<=0?t:Math.sign(t)*(flat+r*sin(a));
  out.y=high-r*(1-cos(a))-max(0,d-turn);
  return out;
}

export class ResonanceScore {
  cells?:Float32Array;
  ends=new Float32Array(count*4);
  // half width, emission, colour temperature, silhouette strength
  finish=new Float32Array(count*4);
  lights=[new THREE.Vector2(),new THREE.Vector2()];
  areas=Array.from({length:samples},()=>new ShadowRows());
  field=new Float32Array(samples*2*rays);
  state=new THREE.Vector4();
  sweep=new THREE.Vector4();
  time=0;
  phase=0;
  heartbeat=0;
  lampSpan=.006;
  private center={x:0,y:0};
  private left={x:0,y:0};
  private right={x:0,y:0};
  update(seconds:number){
    this.time=seconds%resonanceDuration;
    const t=this.phase=scorePhase(this.time),p=t*tau/36;
    const iris=smooth((t-3.5)/3.9),hall=smooth((t-10.4)/3.6);
    const rows=smooth((t-18.1)/3.7),logo=smooth((t-24.2)/4);
    this.state.set(iris*(1-hall),hall*(1-rows),rows*(1-logo),logo*(1-smooth((t-31)/4)));
    this.heartbeat=.032*heartbeatAt(this.time-36.4)+.021*heartbeatAt(this.time-41.1);
    const yaw=.22*sin(2*p+.74)+.057*sin(5*p),lift=.045*sin(p*2+.2);
    const forward=smooth((t-12.9)/5.8);
    this.sweep.set(yaw,lift,forward,this.heartbeat);
    const orbit=.6+4.3*smooth((t-2)/5.7)+3.6*smooth((t-6.2)/5.2);
    const drums=smooth((t-3.35)/2.93)*(1-smooth((t-10.02)/2.78));
    const tracks=smooth((t-16.7)/3.65)*(1-smooth((t-30.9)/3.4));
    this.lampSpan=.008-.0025*drums+.003*tracks;
    const gather=smooth((t-1.4)/4.7)*(1-smooth((t-30)/5.9));
    for(let k=0;k<2;k++){
      const sign=k?1:-1;
      const a=orbit+sign*.18*cos(4*p);
      const dist=.107+.052*sin(t*1.26);
      let x=mix(sign*.49+.11*sin(p*3+sign),sign*dist*cos(a)+yaw*.38,gather);
      let y=mix(-sign*.135+.075*sin(p*5+sign),sign*dist*sin(a)+lift,gather);
      const depth=.32+.68*smooth((t-13-k*.53)/4.45);
      x=mix(x,yaw*(1-depth)+sign*depth*(.23+.23*sin(1.14*t+k)),hall);
      y=mix(y,lift-.022+depth*(.065+.12*cos(t*1.32-k)),hall);
      x=mix(x,sign*(.355+.042*sin(t*.93))+.019*sin(1.44*t+k),drums);
      y=mix(y,sign*.108*cos(t*1.13)+.041*sin(1.27*t+k),drums);
      // A short luminous segment travels up and down each edge rail.
      x=mix(x,sign*.863,tracks);
      y=mix(y,.26*sin((t-19)*.84+k*2.46)+.063*cos(t*1.73+k),tracks);
      const end=smooth((t-30.8)/4.6);
      this.lights[k].set(mix(x,sign*.49+.11*sin(p*3+sign),end),mix(y,-sign*.135+.075*sin(p*5+sign),end));
    }
    for(let i=0;i<count;i++){
      const j=4*i,layer=Math.floor(i/60),col=i%60,q=(col+.5)/60;
      const phase=seed(i)*tau,bias=seed(i+400);
      const looseX=(bias-.5)*1.69,looseY=(seed(i+800)-.5)*.94;
      const homeX=looseX+.091*drift(looseY,looseX,p);
      const homeY=looseY+.073*drift(looseX,looseY,p);
      const a0=phase+.55*sin(2*p+phase);
      const inRing=spring((t-2.5-.25*layer-.95*bias)/4.6);
      const toVault=smooth((t-11.32-.13*(4-layer)-.31*Math.abs(2*q-1))/2.78);
      const toSeat=smooth((t-17.65-.126*layer-.34*q)/2.64);
      const toWord=spring((t-23.8-.18*layer-1.12*q-.56*bias)/4);
      const release=smooth((t-30.6-.92*q-.64*bias)/3.72);
      // Each concentric layer winds up at a different rate. Its nearest
      // slats flex as a light passes under them.
      const spin=(layer%2?-1:1)*(.34-.04*layer)*(t+.78*sin(t*.96+layer))+.06*sin(phase+p*4);
      const a=tau*q+spin+.065*sin(q*4*PI+2*p+layer);
      const resonance=pulse((t-7.75-.18*layer)*1.22);
      const rad=.194+layer*.055+.023*cos(2*a+p*4+layer*.65)+.025*resonance;
      const pull=cos(a-orbit+layer*.11);
      const tilt=a+1.09+.52*sin(2*a-1.2*t+layer*.3)+.4*pull;
      const ringX=yaw*.38+rad*cos(a)*1.22,ringY=lift+rad*sin(a)*.92;
      const wind=sin(PI*inRing)*.18;
      let x=mix(homeX,ringX,inRing)+wind*cos(a0+inRing*3);
      let y=mix(homeY,ringY,inRing)+wind*sin(a0+inRing*3);
      const len=.012+.002*layer+.018*pull*pull;
      let dx=mix(.005*cos(a0),len*cos(tilt),inRing);
      let dy=mix(.005*sin(a0),len*sin(tilt),inRing);
      let r=mix(.00077,.0024+.0012*bias,inRing);
      let glow=mix(.25+.49*bias,.038+.35*pulse(4*sin(a-orbit-layer*.28))+.16*resonance,inRing);
      let tint=mix(seed(i+17),.5+.46*cos(a-orbit),inRing);
      // Slots in two counterrotating drums. The opaque arcs are exactly
      // the segments tested by shade(), including when the drums open.
      if(drums>0){
        const side=i<150?-1:1;
        const ring=Math.floor((i%150)/50),n=i%50;
        const group=ring===2?5:10;
        const center=(Math.floor(n/group)+.5)*group;
        const spin=side*(ring===1?-.39:.44-ring*.11)*(t+.39*sin(t*1.56+ring));
        const offset=n%group+.5-group/2;
        // Pull into tangential alignment before growing the ends. Reverse
        // that order on release so that the arc never tears into beads.
        const aligned=smooth((drums-.01)/.55);
        const seal=smooth((drums-.46-.15*Math.abs(offset)/group)/.46);
        const phi=spin+tau*(center+offset*mix(.84,.449,seal))/50;
        const cx=side*(.355+.042*sin(.93*t)),cy=side*.108*cos(t*1.13);
        const radius=.087+.072*ring+.008*sin(t*1.87+ring);
        const arc=radius*tau*mix(.34,.462,seal)/100;
        x=mix(x,cx+radius*cos(phi),aligned);
        y=mix(y,cy+radius*sin(phi),aligned);
        dx=mix(dx,-arc*sin(phi),aligned);dy=mix(dy,arc*cos(phi),aligned);
        r=mix(r,mix(.00195,(.0085+.0018*ring),seal),aligned);
        glow=mix(glow,.015,drums);
      }
      // Five nested architectural ribs, perspectively projected around a
      // shared vanishing point. A pulse travels from the far rib to the eye.
      const z=archDepth(layer,forward);
      const theta=(q-.5)*PI;
      const wave=t-13.55-(4-layer)*.86-.64*Math.abs(2*q-1);
      const impact=pulse(wave*2.35);
      const recoil=wave>0?.024*exp(-3*wave)*sin(9*wave):0;
      const vx=.703*sin(theta)*z+yaw*(1-z);
      const vy=lift+(.725*cos(theta)-.326+recoil)*z;
      const bend=.15*sin(PI*toVault);
      x=mix(x,vx,toVault)+bend*sin(2*theta);
      y=mix(y,vy,toVault)+bend*cos(theta);
      dx=mix(dx,.0168*cos(theta)*z,toVault);
      dy=mix(dy,-.0173*sin(theta)*z,toVault);
      r=mix(r,(.0057+.0016*impact)*z,toVault);
      glow=mix(glow,.14+.56*impact+.24*pulse((wave-.38)*.9)+.063*cos(theta*4+t),toVault);
      tint=mix(tint,.13+.69*impact+.12*layer,toVault);
      // Allocate the 300 strips along 21 continuous rounded chair backs.
      // Integer partitioning consumes the remainder without phantom seats.
      const slot=Math.floor(i*capacity/count),first=Math.ceil(slot*count/capacity);
      const segments=Math.ceil((slot+1)*count/capacity)-first;
      const row=Math.floor(slot/seatColumns),seat=slot%seatColumns;
      seatCenter(slot,this.center);
      const v=.88+.06*row;
      const fold=.74+.26*cos((t-20.5)*1.65-.47*seat+.64*row);
      const span=.059*v,high=.059*v*fold,low=-.041*v*fold,corner=.024*v;
      // Parameterise the top, two quarter turns and the straight sides
      // by arc length. Adjacent pieces share their exact endpoints.
      const wall=high-low-corner,turn=PI*corner*.5,flat=span-corner;
      const length=2*(wall+turn+flat);
      const start=length*((i-first)/segments-.5),end=start+length/segments;
      const edgeA=seatEdge(start,flat,corner,high,turn,this.left);
      const edgeB=seatEdge(end,flat,corner,high,turn,this.right);
      const lit=pulse((t-20.26-1.75*seat/6-.31*row)*2.2)+.62*pulse((t-23.36+.27*row)*2.1);
      x=mix(x,this.center.x+(edgeA.x+edgeB.x)*.5,toSeat);
      y=mix(y,this.center.y+(edgeA.y+edgeB.y)*.5,toSeat)+.062*sin(PI*toSeat)*cos(theta);
      dx=mix(dx,(edgeB.x-edgeA.x)*.5,toSeat);
      dy=mix(dy,(edgeB.y-edgeA.y)*.5,toSeat);
      r=mix(r,.0083*v,toSeat);
      glow=mix(glow,.14+.39*lit,toSeat);
      tint=mix(tint,.39+.33*sin(.73*seat-.82*row)+.19*lit,toSeat);
      // The same strips fragment into type cells before drifting home.
      const u=sin(PI*toWord);
      const target=(i*137)%count;
      const cell=4*Math.floor(target*(this.cells?.length??0)/(4*count));
      const wordX=(this.cells?.[cell]??0)*(1+this.heartbeat);
      const wordY=(this.cells?.[cell+1]??0)*(1+this.heartbeat);
      x=mix(x,wordX,toWord)+.115*u*sin(phase+toWord*2.1);
      y=mix(y,wordY,toWord)+.2*u*cos(phase+toWord*1.9);
      dx=mix(dx,.001*cos(a0),toWord);dy=mix(dy,.001*sin(a0),toWord);
      r=mix(r,.00074,toWord);
      glow=mix(glow,.022,toWord);tint=mix(tint,seed(i+17),toWord);
      // Thirty seat fragments unfurl as two banks of swivelling vanes.
      // Keep the middle clear for the lettering; the slots remain open
      // through the entire reveal and form the only source of shafts.
      const wing=i%10===3?smooth((t-23.42-.64*q)/2.1)*(1-smooth((t-30.8)/2.6)):0;
      if(wing>0){
        const side=i<150?-1:1,rank=Math.floor(i%150/10)-7;
        const beat=.94*(t-23)+rank*.38+(side>0?.55:0);
        const tilt=.57*sin(beat)+.13*cos(beat*1.42);
        const cx=side*(.649+.044*cos(beat*.87)+.031*cos(rank*.31));
        const cy=.068*rank+.023*sin(.82*beat);
        const len=.062+.026*cos(beat*.74);
        x=mix(x,cx,wing);y=mix(y,cy,wing);
        dx=mix(dx,side*len*cos(tilt),wing);
        dy=mix(dy,len*sin(tilt),wing);
        r=mix(r,.0098,wing);glow=mix(glow,.007,wing);
      }
      x=mix(x,homeX,release);y=mix(y,homeY,release);
      dx=mix(dx,.005*cos(a0),release);dy=mix(dy,.005*sin(a0),release);
      glow=mix(glow,.25+.49*bias,release);
      r=mix(r,.00077,release);
      this.ends[j]=x-dx;this.ends[j+1]=y-dy;
      this.ends[j+2]=x+dx;this.ends[j+3]=y+dy;
      this.finish[j]=max(.00045,r);this.finish[j+1]=max(0,glow);
      this.finish[j+2]=min(1,max(0,tint));
      this.finish[j+3]=max(smooth(inRing)*(1-smooth(toWord)),wing*(1-release));
    }
    this.shade();
  }
  private shade(){
    for(let s=0;s<samples;s++){
      const map=this.areas[s];map.clear();
      for(let k=0;k<2;k++){
        const origin=this.lights[k];
        const x=origin.x,y=origin.y+(s-3)*this.lampSpan/3;
        for(let j=0;j<4*count;j+=4){
          const r=this.finish[j]*this.finish[j+3];
          if(r<.00024)continue;
          const ax=this.ends[j]-x,ay=this.ends[j+1]-y;
          const bx=this.ends[j+2]-x,by=this.ends[j+3]-y;
          // Feather contact as the emitter passes through the plane of the blade.
          const d=min(ax*ax+ay*ay,bx*bx+by*by);
          const width=r*smooth((sqrt(d)-.021)/.022);
          if(width>.0001)map.trace(k,ax,ay,bx,by,width);
        }
      }
      this.field.set(map.depth,s*2*rays);
    }
  }
}

const palette=`
  uniform float clock;
  uniform vec4 state,sweep;
  uniform float lampSpan;
  uniform vec2 lamps[2];
  const float tau=6.28318530718;
  const vec3 ice=vec3(.31,.87,1.);
  const vec3 gold=vec3(1.,.68,.39);
  const vec3 violet=vec3(.51,.38,.85);
  vec3 tint(float h){return mix(ice,gold,smoothstep(.24,.78,h));}
`;

// Integrate an extended light across its length. Each source sample has
// its own ray origin both here and in the CPU visibility pass. Test depth
// before filtering so silhouettes never acquire a bright outline.
const atmosphere=palette+glyphTransport+`
  uniform sampler2D polar,bounce;
  uniform float shadowWeight;

  varying vec2 at;
  float visibility(vec2 v,float row){
    float sum=0.;
    for(int i=0;i<7;i++){
      vec2 d=v-vec2(0.,(float(i)-3.)*lampSpan/3.);
      float z=length(d);
      float angle=atan(d.y,d.x)/tau;
      float n=angle*2048.-.5;
      float u=(floor(n)+.5)/2048.;
      float y=(row+float(i)*2.+.5)/14.;
      float a=texture2D(polar,vec2(u,y)).r;
      float b=texture2D(polar,vec2(u+1./2048.,y)).r;
      float edge=.0015+.004*z;
      vec2 pass=smoothstep(vec2(z-edge),vec2(z+edge),vec2(a,b));
      sum+=mix(pass.x,pass.y,fract(n));
    }
    return sum/7.;
  }
  float hash(vec2 p){
    vec3 h=fract(p.xyx*vec3(.1031,.11369,.13787));
    h+=dot(h,h.yzx+19.19);
    return fract((h.x+h.y)*h.z);
  }
  float fog(vec2 v){
    vec2 b=floor(v),f=fract(v);
    f=f*f*(3.-2.*f);
    return mix(mix(hash(b),hash(b+vec2(1,0)),f.x),mix(hash(b+vec2(0,1)),hash(b+1.),f.x),f.y);
  }
  float stage(){
    return smoothstep(4.,6.,clock)*(1.-smoothstep(10.6,13.,clock))+
      smoothstep(16.9,19.9,clock)*(1.-smoothstep(31.,34.3,clock));
  }
  // Near-orthographic air slab. Approximate single scattering at three
  // heights above a matte receiver. Tall vanes occlude the entire slab.
  // The distance term and medium extinction are evaluated in linear light.
  vec3 lightAt(vec2 d,float row,vec3 colour,float mist){
    float z=length(d);
    float activeStage=stage();
    float vis=visibility(d,row);
    if(shadowWeight>.001 && vis>.01){
      vec2 units=vec2(.5625,1.);
      vis*=mix(1.,glyphPass(d*units,row),.99*shadowWeight);
    }
    float h=max(abs(d.y)-lampSpan,0.);
    float source=length(vec2(d.x,h));
    float dotLight=.85/(1.+21400.*source*source);
    vec3 old=colour*(.46/(1.+149.*z*z)+.2/(1.+19.*z*z))*(.2+.8*vis)*mist;
    vec3 spectrum=row<.5?vec3(.019,.39,1.):vec3(1.,.274,.034);
    float flux=0.;
    for(int i=0;i<3;i++){
      float depth=.035+.122*float(i);
      float r=sqrt(z*z+depth*depth);
      flux+=exp(-.84*r)/(r*r+.015);
    }
    float rail=smoothstep(16.9,20.,clock);
    float direct=flux*mix(.030,.065,rail)*vis*mist;
    float surround=exp(-z*3.5)*.055*mist;
    vec3 energy=spectrum*(direct+surround);
    vec3 scatter=sqrt(energy/(1.+energy));
    return mix(old,scatter,activeStage)+(colour+vec3(.82))*dotLight;
  }
  void main(){
    float p=clock*tau/36.;
    vec2 flow=vec2(cos(p),sin(p));
    vec2 v=at*vec2(3.7,5.6)+1.2*flow;
    float cloud=.6*fog(v)+.28*fog(v*2.1+flow*1.7)+.12*fog(v*5.-flow*2.);
    float mist=.34+1.19*cloud;
    float weight=stage();
    vec3 base=vec3(.014,.022,.044)+violet*(.027+.115*cloud*cloud);
    vec3 l=lightAt(at-lamps[0],0.,ice,mist);
    vec3 r=lightAt(at-lamps[1],1.,gold,mist);
    vec3 c=base*(1.-.55*weight)+sqrt(l*l+r*r);
    vec2 indirect=texture2D(bounce,.5+at*.5625).rg;
    c+=mist*(ice*indirect.x+gold*indirect.y)*(.19+.135*state.z);
    // Low-power edge strip behind the moving light. Only its small
    // travelling hot spot projects a sharply defined shadow.
    float rail=smoothstep(19.2,20.45,clock)*(1.-smoothstep(31.,33.,clock));
    float edge=abs(abs(at.x)-.863);
    c+=rail*(at.x<0.?ice:gold)*(.24*exp(-670.*edge)+.045*exp(-46.*edge));
    // Luminous filament connecting the two sources before the iris opens.
    vec2 axis=lamps[1]-lamps[0];
    float x=dot(at-lamps[0],axis)/max(dot(axis,axis),.0001);
    float y=dot(at-lamps[0],vec2(-axis.y,axis.x))/max(length(axis),.001);
    float m=smoothstep(0.,.08,x)*(1.-smoothstep(.92,1.,x));
    float amp=sin(clamp(x,0.,1.)*3.14159);
    float intro=(1.-smoothstep(2.2,4.8,clock))+smoothstep(32.,35.8,clock);
    for(int i=0;i<5;i++){
      float h=float(i)-2.;
      float arc=amp*(.17*sin(tau*x+2.*p+.18*h)+.029*h*cos(13.*x-3.*p));
      float d=abs(y-arc);
      c+=mix(ice,gold,clamp(x,0.,1.))*intro*m*(.16*exp(-d*565.)+.035*exp(-d*48.));
    }
    vec2 view=at-sweep.xy;
    float floorGlow=exp(-abs(view.y+.327)*18.);
    c+=state.y*vec3(.047,.087,.115)*floorGlow;
    if(state.y>.001){
      float fade=state.y*smoothstep(12.3,14.1,clock)*(1.-smoothstep(17.9,19.5,clock));
      float depth=-view.y/.326;
      float way=abs(view.x+sweep.x*depth);
      float edge=abs(way-.703*depth);
      float foot=abs(way-.52*depth);
      float floorMask=smoothstep(.32,.42,depth);
      c+=fade*floorMask*(ice*(.16*exp(-180.*edge)+.044*exp(-20.*edge))
        +gold*.14*exp(-225.*foot));
    }

    c*=1.-.24*smoothstep(.38,.99,length(at));
    gl_FragColor=vec4(c,1.);
  }
`;

// Union the actual silhouettes before computing any bevel or highlight.
// A single-channel max blend is the minimum of signed distances, so an
// internal segment cap can never produce a concentric specular ring.
const distancePass=`
  varying vec2 coord;
  varying float halfLen;
  varying vec4 style;
  void main(){
    vec2 q=coord;
    q.x-=clamp(q.x,-halfLen,halfLen);
    float sd=length(q)-style.x;
    gl_FragColor=vec4(.5-sd*28.,0.,0.,1.);
  }`;
const slats=palette+`
  uniform sampler2D contour;
  uniform float unionWeight;
  varying vec2 at,coord;
  varying vec4 style;
  varying float halfLen;
  void main(){
    vec2 q=coord;
    q.x-=clamp(q.x,-halfLen,halfLen);
    float sd=length(q)-style.x;
    vec2 uv=at*vec2(.5625,1.)+.5;
    float own=sd;
    float weld=unionWeight*style.w;
    if(weld>.001){
      float field=(.5-texture2D(contour,uv).r)/28.;
      sd=mix(sd,min(sd,field),weld);
    }
    float aa=max(.00058,.54*fwidth(sd));
    float body=1.-smoothstep(-aa,aa,sd);
    float rim=1.-smoothstep(0.,max(.0012,.44*style.x),abs(sd+.00045));
    float core=1.-smoothstep(.00012,.00145,abs(coord.y+.28*style.x));
    // Limit overdraw to the nearest strip, including along a shared edge.
    float owner=1.-weld*smoothstep(.00015,.0007,own-sd);
    core*=1.-weld;
    float energy=style.y;
    vec3 tone=tint(style.z);
    float l=length(at-lamps[0]),r=length(at-lamps[1]);
    vec3 lit=ice/(1.+31.*l*l)+gold/(1.+31.*r*r);
    float shine=.55+.45*cos(5.*at.x+6.*at.y+clock*.94);
    vec3 metal=vec3(.024,.04,.065)+lit*.32+violet*.074*shine;
    vec3 face=metal+(.32+rim*.74+core*.65)*energy*tone+lit*rim*.44;
    face+=vec3(.56*energy*energy*core+.13*rim*shine);
    face=mix(face,tone*energy*1.34+vec3(.095),1.-style.w);
    body*=mix(smoothstep(.022,.12,energy),1.,style.w);
    float glow=exp(-max(sd,0.)*155.)*energy;
    float blackout=smoothstep(4.,6.,clock)*(1.-smoothstep(10.6,13.,clock))+
      smoothstep(16.9,19.9,clock)*(1.-smoothstep(31.,34.3,clock));
    vec2 normal=normalize(vec2(dFdx(sd),dFdy(sd))+vec2(.00001));
    float left=max(0.,dot(normal,normalize(lamps[0]-at)));
    float right=max(0.,dot(normal,normalize(lamps[1]-at)));
    vec3 side=ice*left/(1.+24.*l*l)+gold*right/(1.+24.*r*r);
    float edgeLight=mix(.33,.27,state.x);
    vec3 solid=vec3(.009,.014,.027)+(.018+edgeLight*rim)*side+tone*energy*(.09+rim*.38);
    face=mix(face,solid,blackout*style.w);
    gl_FragColor=vec4(mix(tone,face,body),max(body,(.35-.30*blackout)*glow)*owner);
  }
`;


function lettering(){
  const atlas=document.createElement('canvas'),letters=resonanceGlyphs;
  atlas.width=32*letters.length;atlas.height=32;
  const pen=atlas.getContext('2d')!;
  pen.font='bold 28px Consolas, monospace';
  pen.textAlign='center';pen.textBaseline='middle';pen.fillStyle='white';
  for(let i=0;i<letters.length;i++)pen.fillText(letters[i],16+i*32,16);
  const texture=new THREE.CanvasTexture(atlas);
  const glyph=document.createElement('canvas');
  glyph.width=192;glyph.height=48;
  const mask=glyph.getContext('2d')!;
  mask.font='700 32px "Segoe UI", sans-serif';
  mask.textAlign='center';mask.fillText('SyncStage',96,33,186);
  const pixels=mask.getImageData(0,0,192,48).data;
  const grid:number[]=[];
  const scale=1.26/min(186,mask.measureText('SyncStage').width);
  for(let i=0;i<pixels.length/4;i++){
    if(pixels[4*i+3]>99){
      const id=grid.length/4;
      grid.push((i%192-95.5)*scale,(24-Math.floor(i/192))*scale,seed(id+501),seed(id+37));
    }
  }
  return {texture,cells:new Float32Array(grid),scale};
}
const glyphVertex=palette+`
  attribute vec4 cell;
  attribute vec2 origin;
  uniform float scaleCell;
  varying vec2 tex;
  varying vec3 colour;
  varying float density;
  #ifndef COVERAGE_PASS
    uniform sampler2D litField;
  #endif
  void main(){
    float phase=clock*tau/36.;
    float a=cell.z*tau,b=cell.w;
    vec2 target=cell.xy*vec2(.786,.86)*(1.+sweep.w);
    float join=smoothstep(24.+1.45*(cell.x+.63)+.98*b,28.76+.12*b,clock);
    float free=smoothstep(30.65+.74*b+.37*sin(a),35.68,clock);
    vec2 lamp=mix(lamps[0],lamps[1],step(.5,b));
    float rad=.04+.46*fract(cell.z*17.+b*3.);
    float angle=a*4.+phase*(2.+floor(4.*b))+.57*cos(phase*3.+a);
    vec2 orbit=lamp+rad*vec2(cos(angle)*1.2,sin(angle)*.68);
    vec2 scattered=mix(orbit,vec2(1.83*(b-.5),cell.z-.5),.28);
    float follow=smoothstep(2.65+b,6.7+.9*b,clock);
    vec2 trailing=origin+.024*vec2(sin(phase*5.+a),cos(phase*4.+b*19.));
    vec2 loc=mix(scattered,trailing,follow);
    float turn=3.14159265*join;
    loc=mix(loc,target,join)+sin(turn)*(.055+.29*b)*vec2(cos(a+turn),sin(a+turn));
    loc=mix(loc,scattered,free)+sin(3.14159*free)*.13*vec2(sin(a+free),cos(a+free));
    float word=join*(1.-free);
    float glint=exp(-6.*min(length(loc-lamps[0]),length(loc-lamps[1])));
    float loose=1.-follow+free;
    float flicker=.5+.5*sin(a*11.+phase*6.);
    float size=mix(.005+.009*fract(2.*b),scaleCell*1.21,word);
    vec2 xy=loc+position.xy*(size*.5);
    gl_Position=vec4(xy*vec2(1.125,2.),0.,1.);
    float index=floor(4.+fract(cell.z+cell.w)*8.);
    tex=vec2((index+uv.x)/12.,uv.y);
    density=.32+.38*loose+.3*word;
    #ifndef COVERAGE_PASS
      vec2 sampleAt=.5+loc*vec2(.5625,1.);
      vec3 incident=textureLod(litField,sampleAt,1.5).rgb;
      float energy=dot(incident,vec3(.27,.55,.18));
      vec3 hue=mix(ice,gold,step(.5,b));
      vec3 paper=mix(vec3(.57,.77,.83),vec3(.90,.77,.62),smoothstep(-.33,.5,cell.x));
      vec3 looseInk=hue*(.018+.125*loose+.27*loose*flicker+.21*sin(turn)+.22*glint*loose);
      looseInk+=incident*(.46+.65*loose+.74*sin(turn));
      vec3 ink=paper*(.76+.13*b)+incident*1.65+vec3(energy*.37+1.4*sweep.w);
      colour=mix(looseInk*(.82+.43*fract(2.*b)),ink,word);
    #endif
  }
`;

export function createResonance(){
  const atmosphereScene=new THREE.Scene(),scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(-1,1,1,-1,0,2);
  const score=new ResonanceScore();
  const polar=new THREE.DataTexture(score.field,rays,2*samples,THREE.RedFormat,THREE.FloatType);
  polar.wrapS=THREE.RepeatWrapping;
  const type=lettering();
  const room=new Audience(),solver=new ReciprocalField();
  const pixels=new Uint8Array(fieldSize*fieldSize*2);
  const bounce=new THREE.DataTexture(pixels,fieldSize,fieldSize,THREE.RGFormat);
  bounce.magFilter=bounce.minFilter=THREE.LinearFilter;
  bounce.needsUpdate=true;
  let transportIn=0,previousTime=-1;
  score.cells=type.cells;
  const shadow=glyphField(768,432),clearColour=new THREE.Color();
  const ink=glyphShadowRays(shadow.texture);
  const common={glyphDepth:{value:ink.texture},lampSpan:{value:score.lampSpan},bounce:{value:bounce},glyphs:{value:shadow.texture},shadowWeight:{value:0},clock:{value:0},polar:{value:polar},lamps:{value:score.lights},
    state:{value:score.state},sweep:{value:score.sweep}};
  const sky=new THREE.Mesh(new THREE.PlaneGeometry(2,2),new THREE.ShaderMaterial({
    uniforms:common,depthTest:false,depthWrite:false,
    vertexShader:`varying vec2 at;
      void main(){at=position.xy*vec2(.88888889,.5);gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader:atmosphere
  }));
  function instances(n:number){
    const geo=new THREE.InstancedBufferGeometry();
    geo.setIndex(sky.geometry.index);
    geo.setAttribute('position',sky.geometry.attributes.position);
    geo.setAttribute('uv',sky.geometry.attributes.uv);
    geo.instanceCount=n;
    return geo;
  }
  const strips=instances(count);
  const dynamic=(a:Float32Array,n:number)=>new THREE.InstancedBufferAttribute(a,n).setUsage(THREE.DynamicDrawUsage);
  const endpoints=dynamic(score.ends,4),finish=dynamic(score.finish,4);
  strips.setAttribute('ends',endpoints);strips.setAttribute('finish',finish);
  const contour=new THREE.WebGLRenderTarget(1536,864,{format:THREE.RedFormat,depthBuffer:false});
  const unionWeight={value:0};
  const blades=new THREE.Mesh(strips,new THREE.ShaderMaterial({
    uniforms:{...common,contour:{value:contour.texture},unionWeight},transparent:true,depthTest:false,depthWrite:false,
    vertexShader:`
      attribute vec4 ends,finish;
      varying vec4 style;
      varying vec2 at,coord;
      varying float halfLen;
      void main(){
        vec2 d=ends.zw-ends.xy;
        halfLen=.5*length(d);
        vec2 tangent=halfLen>.000001?d/(2.*halfLen):vec2(1.,0.);
        style=finish;
        coord=position.xy*(vec2(halfLen,0.)+finish.x+.022);
        at=.5*(ends.xy+ends.zw)+tangent*coord.x+vec2(-tangent.y,tangent.x)*coord.y;
        gl_Position=vec4(at*vec2(1.125,2.),0.,1.);
      }`,fragmentShader:slats
  }));
  const weldScene=new THREE.Scene();
  const weld=new THREE.Mesh(strips,new THREE.ShaderMaterial({
    vertexShader:blades.material.vertexShader,fragmentShader:distancePass,
    transparent:true,depthTest:false,depthWrite:false,blending:THREE.CustomBlending,
    blendEquation:THREE.MaxEquation,blendSrc:THREE.OneFactor,blendDst:THREE.OneFactor
  }));
  weld.frustumCulled=false;
  weldScene.add(weld);
  const letters=instances(type.cells.length/4);
  const anchors=dynamic(new Float32Array(letters.instanceCount*2),2);
  letters.setAttribute('cell',new THREE.InstancedBufferAttribute(type.cells,4));
  letters.setAttribute('origin',anchors);
  const label={...common,atlas:{value:type.texture},scaleCell:{value:type.scale}};
  const mask=maskScene(letters,glyphVertex,label);
  const text=new THREE.Mesh(letters,new THREE.ShaderMaterial({
    uniforms:label,
    transparent:true,blending:THREE.AdditiveBlending,depthTest:false,depthWrite:false,
    vertexShader:glyphVertex,
    fragmentShader:`varying vec2 tex;
      varying vec3 colour;
      uniform sampler2D atlas;
      void main(){gl_FragColor=vec4(colour,texture2D(atlas,tex).a);}`
  }));
  text.renderOrder=2;blades.renderOrder=1;
  sky.frustumCulled=blades.frustumCulled=text.frustumCulled=false;
  const sparks=instances(capacity);
  const positions=dynamic(room.positions,4),colours=dynamic(room.colours,4);
  sparks.setAttribute('node',positions);
  sparks.setAttribute('ink',colours);
  const audience=new THREE.Mesh(sparks,new THREE.ShaderMaterial({
    depthTest:false,depthWrite:false,transparent:true,blending:THREE.AdditiveBlending,
    vertexShader:`attribute vec4 node,ink;
      varying vec4 light;
      varying vec2 q,life;
      void main(){
        q=position.xy*.16;
        life=node.zw;light=ink;
        gl_Position=vec4((node.xy+q)*vec2(1.125,2.),0.,1.);
      }`,
    fragmentShader:`varying vec4 light;
      varying vec2 q,life;
      void main(){
        float r=length(q);
        float a=life.x;
        float ring=exp(-abs(r-.142*a)*340.)*sin(3.14159*a);
        float core=1.-smoothstep(.002,.006+life.y*.002,r);
        float halo=exp(-r*(58.-life.y*26.));
        float gleam=exp(-abs(q.y)*950.-abs(q.x)*43.);
        gl_FragColor=vec4(light.rgb*(.87*halo+.31*gleam+.49*ring)+vec3(.8*core),
          light.a*(1.-smoothstep(.14,.16,r)));
      }`
  }));
  audience.frustumCulled=false;audience.renderOrder=3;
  // Diffuse the illumination before compositing opaque silhouettes. Two
  // scales of the incident field approximate scattering along the sightline.
  // This also integrates subpixel gaps between the source samples.
  const fogTarget=new THREE.WebGLRenderTarget(768,432,{
    depthBuffer:false,generateMipmaps:true,minFilter:THREE.LinearMipmapLinearFilter
  });
  text.material.uniforms.litField={value:fogTarget.texture};
  const receiver=new THREE.Mesh(sky.geometry,new THREE.ShaderMaterial({
    uniforms:{radiance:{value:fogTarget.texture},clock:common.clock},
    depthTest:false,depthWrite:false,
    vertexShader:`varying vec2 tex;
      void main(){tex=uv;gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader:`varying vec2 tex;
      uniform sampler2D radiance;
      uniform float clock;
      void main(){
        float gates=smoothstep(17.,20.,clock)*(1.-smoothstep(31.,34.,clock));
        vec3 focus=textureLod(radiance,tex,0.).rgb;
        vec3 soft=textureLod(radiance,tex,1.5+.6*gates).rgb;
        vec3 veil=textureLod(radiance,tex,3.8).rgb;
        vec3 c=mix(focus,soft,.38+.28*gates);
        c=sqrt(c*c*.84+.24*veil*veil);
        gl_FragColor=vec4(c,1.);
      }`
  }));
  receiver.frustumCulled=false;
  atmosphereScene.add(sky);
  scene.add(receiver,blades,text,audience);
  const target=new THREE.WebGLRenderTarget(1536,864,{
    depthBuffer:false,generateMipmaps:true,minFilter:THREE.LinearMipmapLinearFilter
  });
  const material=new THREE.ShaderMaterial({
    uniforms:{art:{value:target.texture},gain:{value:0}},
    vertexShader:`varying vec2 tex;
      void main(){tex=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`
      varying vec2 tex;
      uniform sampler2D art;
      uniform float gain;
      void main(){
        vec3 c=texture2D(art,tex).rgb;
        vec3 nearGlow=textureLod(art,tex,2.3).rgb;
        vec3 veil=textureLod(art,tex,4.6).rgb;
        vec3 bright=max(nearGlow-.31,vec3(0.));
        vec3 rgb=c*c+.58*bright*bright+.24*veil*veil;
        gl_FragColor=vec4(rgb*gain,1.);
        #include <colorspace_fragment>
      }`,
  });
  return {
    material,
    render(renderer:THREE.WebGLRenderer,seconds:number,brightness:number,
      members:readonly TheaterMember[]=[],speaking:readonly string[]=[],quality=0,speed=1){
      score.update(seconds);
      const delta=previousTime<0?0:(score.time-previousTime+resonanceDuration)%resonanceDuration;
      const dt=delta>.16||!delta?1/60:delta/speed;
      if(previousTime<0 || delta>.16)transportIn=0;
      previousTime=score.time;
      common.lampSpan.value=score.lampSpan;
      common.clock.value=score.phase;
      const width=quality===0?1536:quality===1?1152:960;
      if(target.width!==width){
        target.setSize(width,width*9/16);
        contour.setSize(width,width*9/16);
        fogTarget.setSize(width/2,width*9/32);
        shadow.setSize(width/2,width*9/32);
      }
      room.update(members,speaking,score.phase,dt);
      sparks.instanceCount=room.count;
      positions.needsUpdate=colours.needsUpdate=true;
      // A low-rate solve with a time-based afterglow. Do not accumulate
      // previous display frames or blur the type and the moving emitters.
      transportIn-=dt;
      if(transportIn<=0){
        if(quality<2 && score.phase>2.45 && score.phase<28.8){
          solver.update(score.ends,score.finish);
        }else solver.result.fill(0);
        transportIn=1/(quality===0?15:8);
      }
      const decay=delta>.16?1:1-exp(-dt*11);
      for(let i=0;i<pixels.length;i++){
        const value=solver.result[i],desired=255*value/(value+2.9);
        const diff=desired-pixels[i];
        pixels[i]=Math.round(pixels[i]+(Math.abs(diff)<4?diff:decay*diff));
      }
      bounce.needsUpdate=true;
      for(let i=0;i<letters.instanceCount;i++){
        const j=4*((i*137)%count);
        anchors.setXY(i,(score.ends[j]+score.ends[j+2])*.5,(score.ends[j+1]+score.ends[j+3])*.5);
      }
      anchors.needsUpdate=polar.needsUpdate=endpoints.needsUpdate=finish.needsUpdate=true;
      material.uniforms.gain.value=brightness*.01;
      const previous=renderer.getRenderTarget();
      try{
        common.shadowWeight.value=quality===2?0:1-smooth((score.phase-3.9)/2.6)+smooth((score.phase-23.5)/2.1);
        if(common.shadowWeight.value>.001){
          renderMask(renderer,shadow,mask.scene,camera,clearColour);
          ink.draw(renderer,camera,score.lights[0],score.lights[1],.5625,1);
        }
        renderer.setRenderTarget(fogTarget);
        renderer.render(atmosphereScene,camera);
        unionWeight.value=smooth((score.phase-3.7)/1.85)*(1-smooth((score.phase-23.6)/1.6));
        if(unionWeight.value>.001)renderMask(renderer,contour,weldScene,camera,clearColour);
        renderer.setRenderTarget(target);
        renderer.render(scene,camera);
      }finally{renderer.setRenderTarget(previous)}
      return material;
    },
    dispose(){
      ink.dispose();weld.material.dispose();contour.dispose();
      receiver.material.dispose();fogTarget.dispose();
      polar.dispose();bounce.dispose();target.dispose();type.texture.dispose();mask.material.dispose();shadow.dispose();material.dispose();
      for(const mesh of [sky,blades,text,audience]){mesh.material.dispose();mesh.geometry.dispose()}
    }
  };
}

