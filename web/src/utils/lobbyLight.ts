import * as THREE from 'three';
import {glyphShadowRays,glyphField,glyphTransport,maskScene,renderMask} from './asciiLight';
import {resonanceGlyphs,heartbeatAt,teamHeartbeatAt,glyphBeatSpread} from './resonanceMotion';

// Only transfer control of the live canvas during the room-entry phase.
export type LobbyFlight=(progress:number)=>void;
export const lobbyFlights=new WeakMap<HTMLCanvasElement,LobbyFlight>();
export const teamPeriod=24;
const period=14;
const letters=resonanceGlyphs+'@$%&0123456789+=*';
const footprint=new THREE.Vector2(1.44,.90);
function seed(n:number){const x=Math.sin(77.187*n+11.92)*43758.5453;return x-Math.floor(x)}

const badgeSize=68,dustCount=160;
const titlePitch=.0087;
// Leave room for the heartbeat and edge lighting inside the inner blade.
const badgeRadius=.209,outerRadius=.279;
function artwork(team:boolean){
  const canvas=document.createElement('canvas');
  canvas.width=letters.length*32;canvas.height=32;
  const ctx=canvas.getContext('2d')!;
  ctx.font='bold 29px Consolas, monospace';
  ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle='white';
  for(let i=0;i<letters.length;i++)ctx.fillText(letters[i],16+i*32,16);
  const atlas=new THREE.CanvasTexture(canvas);
  const mask=document.createElement('canvas');
  mask.width=108;mask.height=30;
  const m=mask.getContext('2d')!;
  m.textAlign='center';m.font='750 21px "Segoe UI", sans-serif';
  const w=m.measureText('SyncStage');
  m.scale(104/w.width,21/(w.actualBoundingBoxAscent+w.actualBoundingBoxDescent));
  m.fillText('SyncStage',54*w.width/104,w.actualBoundingBoxAscent+4*(w.actualBoundingBoxAscent+w.actualBoundingBoxDescent)/21);
  const data=m.getImageData(0,0,108,30).data;
  const cells:number[]=[];
  for(let i=0;i<data.length/4;i++){
    const a=data[4*i+3]/255;
    if(a>.22)cells.push((i%108-53.5)*titlePitch,(14.5-Math.floor(i/108)) * titlePitch,seed(i),a);
  }
  // Dense badges need more samples than the title. Give each extra
  // character a destination in the title and fade it out on arrival.
  const original=cells.length/4;
  if(team)for(let i=original;i<badgeSize*badgeSize;i++){
    const j=4*(i%original);
    cells.push(cells[j],cells[j+1],seed(i+3149),0);
  }
  // Independent, very faint foreground dust. Keep a sparse field around
  // the controls, even at the most energetic point of the animation.
  for(let i=0;i<dustCount;i++)cells.push(seed(i+701),seed(i+334),seed(i+94),-1);
  return {atlas,cells:new Float32Array(cells),original};
}

// Sample the opaque part of the local kit decal, retaining negative space.
// Every title glyph has a stable partner in the badge. Extra partners
// fade while at rest so sparse outlines don't become over-inked.
function badgeCells(image:HTMLImageElement,count:number){
  const mask=document.createElement('canvas');
  const n=badgeSize;
  mask.width=mask.height=n;
  const ctx=mask.getContext('2d')!;
  const scale=n/Math.max(image.naturalWidth,image.naturalHeight);
  const w=image.naturalWidth*scale,h=image.naturalHeight*scale;
  ctx.drawImage(image,(n-w)/2,(n-h)/2,w,h);
  const pixels=ctx.getImageData(0,0,n,n).data;
  const dots:number[][]=[];
  let x0=n,y0=n,x1=0,y1=0;
  for(let i=0;i<n*n;i++){
    const alpha=pixels[4*i+3]/255;
    if(alpha<.22)continue;
    const x=i%n,y=Math.floor(i/n);
    x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
    dots.push([x,y,alpha,pixels[i*4]/255,pixels[i*4+1]/255,pixels[i*4+2]/255]);
  }
  if(!dots.length)return;
  // White-only decals need dark ink on light paper. Keep highlights if
  // they carry detail within a darker multicoloured crest.
  const singleLight=dots.filter(([, , ,r,g,b])=>r*.21+g*.72+b*.07<.63).length<dots.length*.045;
  const cx=(x0+x1)/2,cy=(y0+y1)/2;
  let radius=1;
  for(const [x,y] of dots)radius=Math.max(radius,Math.hypot(x-cx,y-cy));
  const step=badgeRadius/(radius+.71);
  // Project back into the native decal for the fine edge below the type.
  const mapping=new THREE.Vector4(((cx+.5)/n-(1-w/n)/2)*n/w,1-((cy+.5)/n-(1-h/n)/2)*n/h,1/(w*step),1/(h*step));
  const cells=new Float32Array(count*4),colours=new Float32Array(count*3);
  for(let i=0;i<count;i++){
    const [x,y,a,r,g,b]=dots[i%dots.length];
    cells.set([(x-cx)*step,(cy-y)*step,i<dots.length?a:0,singleLight?0:r*.21+g*.72+b*.07],4*i);
    if(!singleLight)colours.set([r,g,b],3*i);
  }
  return {cells,colours,mapping,step,singleLight,active:dots.length};
}

const shared=`
  uniform vec4 frame;
  uniform vec2 extent,cold,warm;
  uniform vec3 accent;
  uniform float clock,beat,theme,still,flight,emblem;
  uniform vec3 teamHue;
  uniform float pitch,monochrome;
  uniform vec4 decalUV;
  uniform vec4 orbit; // rotation, fused length, badge weight, in-flight contraction
  const float tau=6.28318530718;
  const vec3 blue=vec3(.34,.84,1.);
  const vec3 amber=vec3(1.,.67,.32);
  const vec3 badgeLight=vec3(1.);
  const vec3 lightWeights=vec3(.25,.60,.15);
  float badgeScale(){return 1.+.014*beat;}
  // Radius of the white core in shadow-map UV units.
  const float sourceRadius=.0035;
  float penumbra(float z,float blocker){
    return sourceRadius*max(z-blocker,0.)/max(.001,z*blocker);
  }
  vec2 project(vec2 p){return frame.xy+p*frame.zw;}
  float ease(float v){v=clamp(v,0.,1.);return v*v*v*(10.+v*(6.*v-15.));}
  // Distance to a rounded arc. Short slots close inside a longer blade
  // before the blades turn. One boundary for both shadow and visible ink.
  float blade(vec2 polar,float radius,float turn,float count,float span,float width){
    float sector=tau/count;
    float a=mod(polar.y-turn+sector*.5,sector)-sector*.5;
    float arc=sector*.5*span;
    float local=(clamp(a,-arc,arc)+arc)*4./max(.001,2.*arc);
    float lane=(floor(min(local,3.999))+.5)*.5-1.;
    float gap=(1.-orbit.y)*.17;
    float nearest=arc*(lane+clamp(a/arc-lane,-.25+gap,.25-gap));
    vec2 d=vec2(polar.x-radius*cos(a-nearest),radius*sin(a-nearest));
    return length(d)-width;
  }
  float aperture(vec2 pos){
    vec2 polar=vec2(length(pos),atan(pos.y,pos.x));
    float size=1.-orbit.w*.52;
    float width=mix(.0022,.0053,orbit.y);
    float inner=blade(polar,.236*size,orbit.x,5.,.60,width);
    float outer=blade(polar,${outerRadius}*size,-2.*orbit.x/3.,3.,.71,width*.58);
    return min(inner,outer);
  }
  float apertureWeight(){
    return max(emblem*smoothstep(.01,.68,orbit.z),
      smoothstep(0.,.37,flight))*(1.-smoothstep(.66,.89,flight))*(1.-still);
  }
  float fold(float t){return ease((t-3.05)/3.52)*(1.-ease((t-8.25)/4.16));}
  float depth(float row,float p){return 1./(1.+.432*row-.074*cos(p));}
  vec2 arch(float row,float a,float p){
    float z=depth(row,p);
    return vec2(z*.486*sin(a)+.09*sin(p*2.)*(1.-z),z*(.413*cos(a)-.18));
  }
`;

const letterVertex=shared+`
  uniform vec2 beatSides;
  attribute vec4 cell,badge;
  attribute vec3 badgeInk;
  varying vec2 tex;
  varying float density;
  varying vec4 ink;
  #ifndef COVERAGE_PASS
    uniform sampler2D field;
  #endif
  void main(){
    float id=float(gl_InstanceID);
    float p=clock*tau/14.,r=cell.z,phi=tau*r;
    float rand=fract(r*281.43);
    float row=mod(id,5.);
    float angle=(fract(id*.61803398875)-.5)*tau*.5;
    float delay=.76*cell.x+.84*(r-.5);
    float logo=emblem*orbit.z;
    float k=fold(clock-delay)*(1.-still)*(1.-emblem);
    float wind=sin(3.14159265*k);
    float flow=sin(p*3.+phi);
    float beatGain=beat*(.91+.09*flow);
    vec2 home=cell.xy*(1.+.031*beatGain);
    vec2 drift=vec2(sin(2.*p+phi+flow),cos(3.*p+phi))*(.00061+.00047*r);
    vec2 destination=arch(row,angle,p);
    vec2 tangent=normalize(vec2(.486*cos(angle),-.413*sin(angle)));
    destination+=tangent*(.008*flow)+drift*2.;
    vec2 farPoint=vec2((rand-.5)*2.16,(fract(r*98.701)-.5)*1.15);
    float escaped=smoothstep(.64,.89,r);
    destination=mix(destination,farPoint+.094*vec2(sin(2.*p+phi),cos(phi+3.*p)),escaped);
    vec2 center=mix(home,destination,k)+drift*(1.-still);
    center+=wind*(.03+.133*rand)*vec2(cos(phi+k*3.4),sin(phi+k*3.4));
    float join=0.;
    float dust=step(cell.w,-.5);
    if(emblem>.5 && dust<.5){
      // Stagger in both directions, zero velocity at the ends.
      join=ease((logo-.21*rand)/.79);
      float curl=sin(join*3.14159265);
      // Each character leads or trails the heartbeat. Integer frequencies
      // let its direction evolve smoothly across the loop boundary.
      float lag=2.*fract(r*73.43)-1.;
      beatGain=mix(beat,lag<0.?beatSides.x:beatSides.y,abs(lag));
      float spin=phi+p*(3.+floor(rand*6.));
      vec2 sway=vec2(sin(spin+.37*flow),cos(spin+p+tau*fract(r*47.6)));
      float spacing=mix(${titlePitch},pitch,join);
      vec2 hop=sway*spacing*(.075+.26*beatGain)*(.78+.22*r)*(1.-still);
      home=cell.xy*(1.+vec2(.014,.028)*beat);
      vec2 goal=badge.xy*badgeScale();
      float heading=phi+join*2.6+orbit.x;
      vec2 arc=vec2(cos(heading),sin(heading));
      vec2 guide=arc*mix(.236,${outerRadius},step(.54,rand));
      center=mix(home,goal,join)+hop;
      center=mix(center,guide,curl*(.67+.32*r));
    }
    if(dust>.5){
      center=(cell.xy*2.-1.-frame.xy)/frame.zw+.061*vec2(cos(phi+p),sin(phi+2.*p));
    }
    if(flight>0.){
      float gather=ease((flight-.085*rand)/.425);
      float launch=ease((flight-.48-.095*r)/.42);
      float heading=phi+orbit.x*1.6+gather*.44;
      float radius=.076+.055*rand+.009*sin(5.*phi+2.*orbit.x);
      vec2 path=vec2(cos(heading),sin(heading)*.79);
      center=mix(center,path*radius,gather)+.064*sin(3.14159*gather)*vec2(-path.y,path.x);
      center+=path*launch*(.48+rand*.59);
    }
    vec2 a=center-cold,b=center-warm;
    float ca=exp(-17.*length(a)),cb=exp(-17.*length(b));
    float tug=(1.-still)*(.0016+wind*.012);
    center+=tug*(a*ca+b*cb)*8.;
    float power=ca+cb;
    float size=mix(.0126,.0097,k)+power*.0015;
    // Keep the stroke size while increasing the space between characters.
    size=mix(size,pitch*(1.46+.09*badge.w),join);
    size*=1.+emblem*beatGain*mix(.052,.027,join);
    if(dust>.5)size=(.008+.006*rand)*(1.-.48*logo);
    size*=1.+.9*smoothstep(.56,.85,flight);
    vec2 pos=center+.5*size*position.xy;
    float glyph=floor(4.+fract(r*13.75)*24.);
    float change=smoothstep(.18,.82,max(k+wind*.31,4.*join*(1.-join)));
    float alt=mod(glyph+floor(clock*2.+rand*7.),float(${letters.length}));
    glyph=mix(glyph,alt,step(.99,change));
    tex=vec2((glyph+uv.x)/float(${letters.length}),uv.y);
    float fade=1.-.82*smoothstep(.49,.79,abs(center.x))*(1.-smoothstep(.1,.43,flight));
    float coverage=mix(step(.001,abs(cell.w)),badge.z,join)*(1.-smoothstep(.67,.91,flight));
    density=coverage*mix(mix(.46+.51*max(0.,cell.w),.51,k),.78,join)*fade*(1.-dust);
    #ifdef COVERAGE_PASS
      gl_Position=vec4(pos*2./extent,0.,1.);
    #else
      vec2 lookup=clamp(.5+center/extent,0.,1.);
      vec3 li=textureLod(field,lookup,1.55).rgb;
      vec3 tint=blue*ca+amber*cb;
      float intensity=max(li.r,max(li.g,li.b));
      float strength=(.46+.50*cell.w)*(1.-.27*k)*fade;
      vec3 white=vec3(.76,.84,.90);
      vec3 paper=white*(.97-.38*k)+li*1.25+tint*.89;
      float alpha=strength*(.96+.17*beatGain+.64*intensity+.54*power);
      if(theme>.5){
        paper=mix(vec3(.065,.09,.13),accent,.41+.46*power);
        alpha=strength*(1.24+.31*power+intensity);
      }
      if(dust>.5){
        alpha=(1.-still)*(.04+.17*rand)*(.92+.24*flow);
        paper=mix(white,accent,theme);
        alpha*=1.-.32*logo;
      }
      if(emblem>.5 && dust<.5){
        vec3 printed=mix(accent*.16,badgeInk,.20+.73*smoothstep(.62,.93,badge.w));
        printed+=.13*li;
        vec3 pigment=mix(accent*.26,printed,join);
        paper=mix(pigment,vec3(1.),smoothstep(.54,.97,power)*.76);
        alpha=mix(alpha,1.,join*.94);
      }
      paper=mix(paper,mix(blue,amber,rand)+.31,smoothstep(.08,.48,flight));
      ink=vec4(paper,coverage*clamp(alpha,0.,1.));
      gl_Position=vec4(project(pos),0.,1.);
    #endif
  }
`;

const illumination=shared+glyphTransport+`
  varying vec2 texCoord;
  float badgePass(vec2 ray,float row){
    float z=length(ray);
    if(z<.006)return 1.;
    float u=atan(ray.y,ray.x)/tau;
    float width=float(textureSize(glyphDepth,0).x);
    // Estimate the blocker distance near a silhouette, then filter
    // visibility across the apparent width of the light at this point.
    float blocker=0.,count=0.;
    for(int i=-1;i<=1;i++){
      float b=1.5*texture2D(glyphDepth,vec2(u+float(i)*3./width,row)).g;
      float w=smoothstep(.0,.015,z-b);
      blocker+=b*w;
      count+=w;
    }
    blocker=count>.0?blocker/count:z;
    float radius=clamp(1.6+penumbra(z,blocker)*width/tau,1.6,6.);
    float x=u*width-.5;
    float sum=0.,norm=0.;
    for(int i=-5;i<=6;i++){
      float tap=floor(x)+float(i);
      float w=max(0.,1.-abs(x-tap)/radius);
      vec3 hit=1.5*texture2D(glyphDepth,vec2((tap+.5)/width,row)).rgb;
      sum+=w*dot(smoothstep(vec3(-.003),vec3(.006),hit-z),vec3(.31,.42,.27));
      norm+=w;
    }
    return sum/norm;
  }
  vec3 shine(vec2 location,vec2 lamp,vec3 hue,float row){
    vec2 d=lamp-location;
    float z=length(d);
    float trans=emblem>.5?badgePass(-d/extent,row):glyphPass(-d/extent,row);
    float energy=.52/(1.+156.*z*z)+.16/(1.+17.*z*z);
    float extra=max(emblem,flight);
    energy+=extra*(.42/(1.+18.*z*z)+.21/(1.+6.*z*z));
    return hue*energy*(.046+.954*trans);
  }
  void main(){
    vec2 p=(texCoord-.5)*extent;
    float mass=textureLod(glyphs,texCoord,2.56).g;
    vec3 glow=shine(p,cold,mix(blue,mix(teamHue,vec3(1.),.36),emblem),0.)+
      shine(p,warm,mix(amber,vec3(1.,.86,.68),emblem),1.);
    vec3 c=glow+mass*(glow+.18*vec3(.46,.73,.78));
    // Retain each lamp's intensity. Ink, rims and slits share one white
    // illuminant until the coloured cinema entrance takes over.
    c=mix(c,badgeLight*dot(c,lightWeights),emblem*(1.-smoothstep(.01,.42,flight)));
    gl_FragColor=vec4(c,1.);
  }
`;

const composite=shared+`
  uniform sampler2D field,decal,glyphs,glyphDepth;
  // The shadow map samples both sides of the blade at its silhouette.
  // Shade the actual surface from the lamp positions instead.
  float rimLight(vec2 p,vec2 normal,vec2 lamp){
    vec2 d=lamp-p;
    float distance2=max(dot(d,d),.00001);
    float facing=max(0.,dot(normal,d)*inversesqrt(distance2));
    return facing/(1.+55.*distance2);
  }
  // Reconstruct the fine rays after the diffuse light pass. Interpolate
  // visibility instead of depth, including across the angular seam.
  float shaft(vec2 p,vec2 lamp,float row){
    vec2 ray=(p-lamp)/extent;
    float z=length(ray);
    if(z<.015)return 0.;
    float width=float(textureSize(glyphDepth,0).x);
    float x=atan(ray.y,ray.x)/tau*width-.5;
    float sum=0.,norm=0.;
    for(int i=-2;i<=3;i++){
      float u=floor(x)+float(i);
      vec4 profile=1.5*texture2D(glyphDepth,vec2((u+.5)/width,row));
      // Visibility at this receiver, not the light leaving the first slit.
      float d=z-profile.a;
      vec3 pass=smoothstep(vec3(-.004),vec3(.004),profile.rgb-z);
      float transmission=dot(pass,vec3(.31,.42,.27))*smoothstep(.0,.011,d);
      // Approximate the projected angular radius of a small area light.
      // The penumbra widens between the aperture and the receiver.
      float radius=clamp(1.5+penumbra(z,profile.a)*width/tau,1.5,3.);
      float w=max(0.,1.-abs(x-u)/radius);
      sum+=transmission*exp(-3.5*max(d,0.))*w;
      norm+=w;
    }
    return sum/norm;
  }
  varying vec2 texCoord;
  float archLight(vec2 pos,float row,float p){
    float z=depth(row,p);
    vec2 origin=arch(row,0.,p)-vec2(0.,.413*z);
    vec2 rel=(pos-origin)/vec2(.486,.413);
    float d=abs(length(rel)-z)*.44;
    float rim=1.-smoothstep(.00024,max(.0016,fwidth(d)*1.2),d);
    float chase=exp(-abs(atan(rel.x,rel.y)-1.48*sin(2.*p-row*.27))*7.);
    return smoothstep(-.002,.043,rel.y)*(rim*(.18+.51*chase)+exp(-d*102.)*.23*chase);
  }
  float core(vec2 d){
    return .91*exp(-dot(d,d)*66000.)+.32*exp(-length(d)*108.);
  }
  void main(){
    vec2 pos=(texCoord-.5)*extent;
    float u=clock*tau/14.,opening=fold(clock);
    vec3 fog=textureLod(field,texCoord,0.).rgb;
    vec3 bloom=textureLod(field,texCoord,3.75).rgb;
    float archs=0.;
    if(emblem<.5)for(int i=0;i<5;i++)archs+=archLight(pos,float(i),u);
    archs*=1.-smoothstep(0.,.27,flight);
    float weight=(.13+.64*opening);
    vec3 arc=mix(blue,amber,smoothstep(-.4,.4,pos.x))*weight*archs;
    float points=core(pos-cold)+core(pos-warm);
    vec3 light=fog*.64+bloom*.13+arc+vec3(points);
    float alpha=max(light.r,max(light.g,light.b));
    float edge=1.-smoothstep(.64,1.,max(abs(texCoord.x-.5),abs(texCoord.y-.5))*2.);
    if(max(emblem,flight)>.0)edge=mix(edge,1.-smoothstep(.46,1.,length((texCoord-.5)*2.)),max(emblem,smoothstep(0.,.24,flight)));
    float edgeInk=smoothstep(.025,.23,archs*weight);
    vec3 brightPaper=mix(vec3(.99,1.,.99),accent,edgeInk*.88);
    vec3 hue=mix(light/max(.0001,alpha),brightPaper,theme);
    alpha=clamp(alpha,0.,1.)*edge*(1.-still)*(1.-.12*theme);
    if(emblem>.5){
      // On pastel paper shadow is a loss of light, never black smoke.
      vec3 soft=textureLod(field,texCoord,1.52).rgb;
      vec3 beam=mix(fog,soft,.55)+.27*bloom;
      float level=dot(beam,lightWeights);
      float pool=1.-smoothstep(.12,.46,length(pos));
      float blocked=(1.-smoothstep(.00,.245,level))*(.078+.20*pool);
      // Small white emitter cores stay readable near the edge of the
      // optical field, without washing out the surrounding beams.
      float lit=smoothstep(.042,.80,level)*.83;
      vec2 a=pos-cold,b=pos-warm;
      float glow=exp(-min(dot(a,a),dot(b,b))*1260.);
      float glint=.54*glow+points;
      hue=mix(accent*.68,badgeLight,lit/max(.0001,lit+blocked));
      alpha=(lit+blocked)*edge;
      hue=mix(hue,badgeLight,min(1.,glint));
      alpha=(alpha+(1.-alpha)*min(1.,glint))*(1.-still);
    }
    float fade=smoothstep(.01,.42,flight);
    vec3 passage=(fog*.49+bloom*.23)*mix(vec3(.49,.93,1.),vec3(1.,.78,.56),smoothstep(-.11,.11,pos.x));
    passage*=1.-.72*smoothstep(.51,.75,flight);
    passage+=vec3(points*.74);
    float peak=max(passage.r,max(passage.g,passage.b));
    hue=mix(hue,passage/max(.001,peak),fade);
    alpha=mix(alpha,min(1.,peak)*edge,fade);
    // A translucent second print supplies fine outlines between glyphs.
    // It recedes before the type separates, never covering the openings.
    float printWeight=emblem*smoothstep(.83,.998,orbit.z)*(1.-smoothstep(0.,.18,flight));
    if(printWeight>.001){
      vec2 uv=decalUV.xy+pos*decalUV.zw/badgeScale();
      if(all(greaterThanEqual(uv,vec2(0.))) && all(lessThanEqual(uv,vec2(1.)))){
        vec4 original=textureLod(decal,uv,0.);
        vec3 base=mix(original.rgb,accent*.52,monochrome);
        vec3 ink=mix(accent*.34,base,.84)+.12*fog;
        float pigment=original.a*printWeight*.53;
        hue=mix(hue,ink,pigment/max(.001,pigment+alpha*(1.-pigment)));
        alpha=pigment+alpha*(1.-pigment);
      }
    }
    if(emblem>.5 && still<1. && flight<.2 && dot(pos,pos)<.2916){
      // Sample the very same atlas as the visible letters. Neither the
      // native-colour underprint nor the soft field may fill a clear slit.
      float stroke=textureLod(glyphs,texCoord,0.).r;
      float openings=1.-smoothstep(.018,.39,stroke);
      float focus=(1.-still)*(1.-smoothstep(.00,.2,flight))*edge*openings;
      float left=shaft(pos,cold,.25);
      float right=shaft(pos,warm,.75);
      float falloff=1.-smoothstep(.26,.54,length(pos));
      float shine=focus*falloff*(1.-exp(-1.45*(left+right)));
      hue=mix(hue,badgeLight,shine/max(.001,shine+alpha*(1.-shine)));
      alpha=shine+alpha*(1.-shine);
    }
    float weightRing=apertureWeight();
    if(weightRing>.001){
      float sd=aperture(pos);
      float aa=max(.00045,fwidth(sd)*.55);
      float stroke=(1.-smoothstep(-aa,aa,sd))*weightRing;
      float radius=length(pos);
      vec2 normal=pos/max(.0001,radius);
      float outer=step((.236+${outerRadius})*.5*(1.-orbit.w*.52),radius);
      float incident=rimLight(pos,normal,cold)+rimLight(pos,normal,warm);
      float highlight=.028+incident*mix(.055,.20,outer);
      vec3 rim=mix(mix(accent,teamHue,.38),vec3(.028,.039,.065),fade)+badgeLight*highlight;
      hue=mix(hue,rim,stroke/max(.001,stroke+alpha*(1.-stroke)));
      alpha=stroke+alpha*(1.-stroke);
    }
    gl_FragColor=vec4(hue,clamp(alpha,0.,1.)*(1.-smoothstep(.75,.975,flight)));
  }
`;


export function createLobbyLight(canvas:HTMLCanvasElement,gl:WebGL2RenderingContext,team?:string,logoUrl?:string,hue?:string){
  const renderer=new THREE.WebGLRenderer({canvas,context:gl,alpha:true,antialias:false});
  const camera=new THREE.OrthographicCamera(-1,1,1,-1,0,2);
  const scene=new THREE.Scene(),lights=new THREE.Scene();
  const clear=new THREE.Color();
  const {atlas,cells,original}=artwork(!!logoUrl);
  const coverage=logoUrl?glyphField(1536,960):glyphField(640,400);
  const field=logoUrl?glyphField(576,360):glyphField(448,280);
  const decal=new THREE.Texture();
  const ink=glyphShadowRays(coverage.texture,logoUrl?3072:1024,!!logoUrl);
  // One RGBA8 depth step can exceed the entire width of the outer ring.
  // Upgrade only the two-row depth map when the WebView can render to it.
  if(logoUrl && renderer.extensions.has('EXT_color_buffer_float')){
    ink.texture.type=THREE.HalfFloatType;
  }
  const frame=new THREE.Vector4(),base=new THREE.Vector4(),orbit=new THREE.Vector4();
  const badge=new THREE.InstancedBufferAttribute(new Float32Array(cells.length),4);
  const badgeInk=new THREE.InstancedBufferAttribute(new Float32Array(cells.length/4*3),3);
  const uniforms={
    pitch:{value:0},monochrome:{value:0},decalUV:{value:new THREE.Vector4()},
    flight:{value:0},orbit:{value:orbit},emblem:{value:0},
    teamHue:{value:new THREE.Color(hue||'#72d6ff').convertLinearToSRGB()},
    glyphDepth:{value:ink.texture},extent:{value:footprint},frame:{value:frame},atlas:{value:atlas},glyphs:{value:coverage.texture},
    cold:{value:new THREE.Vector2()},warm:{value:new THREE.Vector2()},clock:{value:0},beat:{value:0},
    beatSides:{value:new THREE.Vector2()},
    theme:{value:team?1:0},accent:{value:new THREE.Color(team||'#566678').convertLinearToSRGB()},still:{value:0}
  };
  const plane=new THREE.PlaneGeometry(2,2);
  const batch=new THREE.InstancedBufferGeometry();
  batch.setIndex(plane.index);
  batch.setAttribute('position',plane.attributes.position);
  batch.setAttribute('uv',plane.attributes.uv);
  batch.setAttribute('badge',badge);
  batch.setAttribute('badgeInk',badgeInk);
  batch.setAttribute('cell',new THREE.InstancedBufferAttribute(cells,4));
  batch.instanceCount=cells.length/4;
  const mask=maskScene(batch,letterVertex,uniforms);
  const apertureMask=new THREE.Mesh(plane,new THREE.ShaderMaterial({
    uniforms,depthTest:false,depthWrite:false,
    vertexShader:`varying vec2 xy;void main(){xy=uv-.5;gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader:shared+`varying vec2 xy;void main(){
      float d=aperture(xy*extent);
      float blade=apertureWeight()*(1.-smoothstep(-.001,.001,d));
      gl_FragColor=vec4(blade,0.,blade,1.);
    }`
  }));
  apertureMask.frustumCulled=false;mask.scene.add(apertureMask);
  const visible={...uniforms,decal:{value:decal},field:{value:field.texture}};
  const gather=new THREE.Mesh(plane,new THREE.ShaderMaterial({
    uniforms,depthTest:false,depthWrite:false,
    vertexShader:`varying vec2 texCoord;void main(){texCoord=uv;gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader:illumination
  }));
  const haze=new THREE.Mesh(plane,new THREE.ShaderMaterial({
    uniforms:visible,transparent:true,depthTest:false,depthWrite:false,
    vertexShader:shared+`varying vec2 texCoord;
      void main(){texCoord=uv;gl_Position=vec4(project(position.xy*extent*.5),0.,1.);}`,
    fragmentShader:composite
  }));
  const type=new THREE.Mesh(batch,new THREE.ShaderMaterial({
    uniforms:visible,transparent:true,depthTest:false,depthWrite:false,vertexShader:letterVertex,
    fragmentShader:`varying vec2 tex;varying vec4 ink;uniform sampler2D atlas;
      void main(){gl_FragColor=vec4(ink.rgb,ink.a*texture2D(atlas,tex).a);}`
  }));
  type.renderOrder=1;
  type.frustumCulled=haze.frustumCulled=gather.frustumCulled=false;
  scene.add(haze,type);lights.add(gather);
  renderer.setClearColor(0,0);
  let fittedZoom=1;
  let valid=false,disposed=false,lastClock=0,flying=false,fromStill=false;
  const logo=new Image();
  const light={
    measure(bounds:DOMRect){
      const w=canvas.clientWidth,h=canvas.clientHeight;
      valid=!!(w && h && bounds.width && bounds.height);
      if(!valid)return;
      const density=Math.min(1.6,Math.max(1.25,window.devicePixelRatio||1),Math.sqrt(3600000/(w*h)));
      const width=Math.round(w*density),height=Math.round(h*density);
      if(canvas.width!==width||canvas.height!==height)renderer.setSize(width,height,false);
      const unit=Math.min(bounds.width,bounds.height*1.98,logoUrl?(w<=820?380:600):Infinity);
      // Use the entire available panel while keeping the title at reading size.
      const diameter=Math.min(bounds.width*.95,Math.max(1,bounds.height-24));
      fittedZoom=diameter/(2*unit*(outerRadius+.004));
      base.set((bounds.left*2+bounds.width)/w-1,1-(bounds.top*2+bounds.height)/h,2*unit/w,2*unit/h);
    },
    draw(seconds:number,still:boolean,flight=0){
      if(!valid || disposed || gl.isContextLost() || (flying && !flight))return;
      const branded=uniforms.emblem.value>0;
      const duration=logoUrl?teamPeriod:period;
      const elapsed=still?0:seconds%duration;
      const phase=elapsed/duration,p=phase*2*Math.PI;
      // Keep the original 18-second choreography on a slower timeline.
      // Flight still uses real elapsed time.
      const t=logoUrl?phase*18:elapsed;
      lastClock=elapsed;
      const ease=(v:number)=>{v=Math.min(1,Math.max(0,v));return v*v*v*(10+v*(6*v-15))};
      const contraction=ease(flight/.54)*(1-ease((flight-.54)/.34));
      const launch=ease((flight-.49)/.50);
      const center=ease(flight/.48);
      const unit=1.65*center*(1+launch*4.1);
      const mark=1-ease((t-3.9)/3.6)+ease((t-11.8)/4.6);
      const badgeWeight=branded?mark:0;
      const scale=(1-center)*(1+(fittedZoom-1)*badgeWeight);
      frame.set(base.x*(1-center),base.y*(1-center),
        base.z*scale+unit*canvas.height/canvas.width,base.w*scale+unit);
      const weld=ease((.5+.5*Math.sin(p*3-.51)-.08)/.77);
      orbit.set(.37*Math.sin(p*2)+p*2+flight*1.48,Math.max(weld,contraction),mark,contraction);
      uniforms.clock.value=branded?phase*period:t;
      if(!flight)fromStill=still;
      uniforms.still.value=fromStill?1-ease(flight/.26):0;
      uniforms.flight.value=flight;
      uniforms.beat.value=(1-uniforms.still.value)*(branded
        ?teamHeartbeatAt(elapsed)
        :heartbeatAt(t-1.4)+heartbeatAt(t-12.51));
      if(branded)uniforms.beatSides.value.set(
        teamHeartbeatAt(elapsed-glyphBeatSpread),teamHeartbeatAt(elapsed+glyphBeatSpread)
      ).multiplyScalar(1-uniforms.still.value);
      const cold=uniforms.cold.value,warm=uniforms.warm.value;
      if(branded){
        // Scale both ellipses equally to preserve the sweep and phase offset.
        const orbitScale=1.15;
        const a=p*2+.21*Math.sin(p*3)+.13;
        cold.set(-.373*Math.cos(a),.320*Math.sin(a)).multiplyScalar(orbitScale);
        warm.set(.36*Math.cos(a+.49),-.312*Math.sin(a+.49)).multiplyScalar(orbitScale);
      }else{
        const x=.431*Math.cos(2*p+.17*Math.sin(3*p));
        cold.set(-x,.123*Math.sin(2*p+.72)+.031*Math.sin(3*p));
        warm.set(x,-.132*Math.sin(2*p+.84)+.041*Math.sin(p));
      }
      const pull=ease(flight/.56),radius=.023+.12*launch;
      cold.set(cold.x*(1-pull)-radius*pull,cold.y*(1-pull)+.021*pull);
      warm.set(warm.x*(1-pull)+radius*pull,warm.y*(1-pull)-.021*pull);
      apertureMask.visible=!still && (flight>0 || (branded && mark>.001));
      renderMask(renderer,coverage,mask.scene,camera,clear);
      ink.draw(renderer,camera,uniforms.cold.value,uniforms.warm.value,1/footprint.x,1/footprint.y);
      renderer.setRenderTarget(field);renderer.render(lights,camera);
      renderer.setRenderTarget(null);renderer.render(scene,camera);
    },
    dispose(){
      disposed=true;logo.onload=null;
      delete canvas.dataset.badge;
      lobbyFlights.delete(canvas);
      for(const material of [apertureMask.material,mask.material,gather.material,haze.material,type.material])material.dispose();
      decal.dispose();ink.dispose();coverage.dispose();field.dispose();atlas.dispose();plane.dispose();batch.dispose();renderer.dispose();
    }
  };
  if(logoUrl){
    logo.onload=()=>{
      if(disposed || flying)return;
      const data=badgeCells(logo,batch.instanceCount-dustCount);
      if(!data)return;
      decal.image=logo;decal.needsUpdate=true;
      uniforms.pitch.value=data.step;
      uniforms.monochrome.value=Number(data.singleLight);
      uniforms.decalUV.value.copy(data.mapping);
      // Compact the unused transparent part of the grid before animating.
      const count=Math.max(original,data.active);
      cells.copyWithin(count*4,cells.length-dustCount*4);
      batch.getAttribute('cell').needsUpdate=true;
      batch.instanceCount=count+dustCount;
      badge.array.set(data.cells);badge.needsUpdate=true;
      badgeInk.array.set(data.colours);badgeInk.needsUpdate=true;
      uniforms.emblem.value=1;
      canvas.dataset.badge='true';
      if(uniforms.still.value)light.draw(0,true);
    };
    logo.src=logoUrl;
  }
  lobbyFlights.set(canvas,progress=>{
    if(disposed)return;
    flying=true;
    light.draw(lastClock,false,Math.max(.000001,progress));
  });
  return light;
}
