// The intermediate texture stores linear BT.2020 RGB in nits (except for
// native RTX scRGB, tagged with u.source.x == 2 at presentation). A change of
// monitor or camera only reprojects it, without decoding another video frame.
const transfer=`
struct Parameters {
  mvp:mat4x4f,
  uv:vec4f,
  limits:vec4f,
  source:vec4f
}
@group(0) @binding(0) var<uniform> u:Parameters;
fn from709(v:vec3f)->vec3f{
  return vec3f(dot(v,vec3f(.627404,.329283,.043313)),
               dot(v,vec3f(.069097,.91954,.011362)),
               dot(v,vec3f(.016391,.088013,.895595)));
}
fn to709(v:vec3f)->vec3f{
  return vec3f(dot(v,vec3f(1.660491,-.587641,-.07285)),
               dot(v,vec3f(-.12455,1.1329,-.00835)),
               dot(v,vec3f(-.018151,-.100579,1.11873)));
}
fn linear(code:vec3f)->vec3f{
  let x=clamp(code,vec3f(0),vec3f(1));
  if(u.source.x<.5){
    let p=pow(x,vec3f(32./2523.));
    let base=max(p-vec3f(3424./4096.),vec3f(0))/(vec3f(2413./128.)-2392./128.*p);
    return 10000.*pow(base,vec3f(16384./2610.));
  }
  let scene=select(x*x/3.,(exp((x-vec3f(.55991073))/.17883277)+vec3f(.28466892))/12.,x>vec3f(.5));
  return scene*(1000.*pow(max(0.,dot(scene,vec3f(.2627,.678,.0593))),.2));
}
@vertex fn quad(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
  return vec4f(array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3))[i],0,1);
}
`;
export const externalHDR=transfer+`
@group(0) @binding(1) var picture:texture_external;
@fragment fn decode(@builtin(position) pos:vec4f)->@location(0) vec4f{
  // On the verified WebView2 import path the matrix has been applied to
  // nonlinear RGB. Undo that conversion before the BT.2100 transfer function.
  return vec4f(linear(from709(textureLoad(picture,vec2i(pos.xy)).rgb)),1);
}`;
export const planarHDR=transfer+`
@group(0) @binding(1) var yPlane:texture_2d<u32>;
@group(0) @binding(2) var cbPlane:texture_2d<u32>;
@group(0) @binding(3) var crPlane:texture_2d<u32>;
@fragment fn decode(@builtin(position) pos:vec4f)->@location(0) vec4f{
  let p=vec2i(pos.xy);
  let y=f32(textureLoad(yPlane,p,0).x);
  let cb=f32(textureLoad(cbPlane,p/vec2i(2),0).x);
  let cr=f32(textureLoad(crPlane,p/vec2i(2),0).x);
  var l=(y-64.)/876.;
  var uv=(vec2f(cb,cr)-vec2f(512.))/896.;
  if(u.source.y>.5){l=y/1023.;uv=(vec2f(cb,cr)-vec2f(512.))/1023.;}
  let rgb=vec3f(l+1.4746*uv.y,l-.164553*uv.x-.571353*uv.y,l+1.8814*uv.x);
  return vec4f(linear(rgb),1);
}`;
export const presentHDR=transfer+`
@group(0) @binding(1) var movie:texture_2d<f32>;
@group(0) @binding(2) var bilinear:sampler;
struct Vertex { @builtin(position) pos:vec4f, @location(0) uv:vec2f }
@vertex fn screen(@builtin(vertex_index) i:u32)->Vertex {
  let xy=vec2f(f32(i&1u),f32(i>>1u));
  var v:Vertex;
  v.pos=u.mvp*vec4f(xy-vec2f(.5),0,1);
  v.pos.z=(v.pos.z+v.pos.w)*.5;
  let t=xy*u.uv.xy+u.uv.zw;
  v.uv=vec2f(t.x,1.-t.y);
  return v;
}
// Separable cubic interpolation folded into nine bilinear samples.
// Clamp ringing at light/dark transitions to the four surrounding texels.
// The source stays in scene-linear FP16 for native HDR as well as scRGB.
fn reconstruct(uv:vec2f)->vec3f{
  let size=vec2f(textureDimensions(movie));
  let p=uv*size-.5;
  let i=floor(p);
  let t=p-i;
  let a=-.5*t*(1.-t)*(1.-t);
  let d=-.5*t*t*(1.-t);
  let c=.5*t+t*t*(2.-1.5*t);
  let bc=1.-a-d;
  let x=vec3f(i.x-.5,i.x+.5+c.x/bc.x,i.x+2.5)/size.x;
  let y=vec3f(i.y-.5,i.y+.5+c.y/bc.y,i.y+2.5)/size.y;
  let wx=vec3f(a.x,bc.x,d.x);
  let wy=vec3f(a.y,bc.y,d.y);
  var sum=vec3f(0);
  for(var v=0;v<3;v++){
    for(var u0=0;u0<3;u0++){
      sum+=textureSampleLevel(movie,bilinear,vec2f(x[u0],y[v]),0.).rgb*wx[u0]*wy[v];
    }
  }
  let r=textureGather(0,movie,bilinear,uv);
  let g=textureGather(1,movie,bilinear,uv);
  let b=textureGather(2,movie,bilinear,uv);
  let lo=min(min(vec3f(r.x,g.x,b.x),vec3f(r.y,g.y,b.y)),min(vec3f(r.z,g.z,b.z),vec3f(r.w,g.w,b.w)));
  let hi=max(max(vec3f(r.x,g.x,b.x),vec3f(r.y,g.y,b.y)),max(vec3f(r.z,g.z,b.z),vec3f(r.w,g.w,b.w)));
  return clamp(sum,lo,hi);
}
@fragment fn show(v:Vertex)->@location(0) vec4f{
  var nits:vec3f;
  if(u.source.y>.5){nits=reconstruct(v.uv);}
  else{nits=textureSampleLevel(movie,bilinear,v.uv,0.).rgb;}
  let peak=u.limits.x;
  let white=u.limits.y;
  let knee=min(peak*.65,203.);
  // Brightness feedback on native/RTX material changes only the viewer.
  // Calibrated SDR applies its trim to paper white before expansion instead.
  let rgb=select(to709(nits),nits*80.,u.source.x>1.5)*(1.+u.source.w*.2);
  if(u.source.x>1.5 && u.source.z>0.){
    // Native RTX is absolute scRGB. Pivot diffuse white at 100 nits and
    // smoothly approach the calibrated peak without clipping individual channels.
    let high=max(0.,max(rgb.x,max(rgb.y,rgb.z)));
    let cap=min(peak,u.source.z*5.2);
    let gain=clamp(u.source.z/100.,.6,2.03);
    let mapped=high*gain/(1.+max(gain-1.,0.)*high/cap);
    return vec4f(max(rgb,vec3f(0))*(min(mapped,cap)/max(.00001,high))/white,1.);
  }
  if(u.source.x>.5){
    return vec4f(clamp(rgb,vec3f(0),vec3f(peak))/white,1.);
  }
  let high=max(max(rgb.x,rgb.y),max(rgb.z,0.));
  let excess=max(high-knee,0.);
  let mappedPeak=min(high,knee)+excess/(1.+excess/(peak-knee));
  let mapped=rgb*(mappedPeak/max(.00001,high));
  // Pull only out-of-gamut colours towards neutral, keeping the black level.
  let luma=dot(mapped,vec3f(.2126,.7152,.0722));
  let low=min(0.,min(mapped.x,min(mapped.y,mapped.z)));
  let gamut=mix(vec3f(luma),mapped,luma/max(.00001,luma-low));
  return vec4f(clamp(gamut,vec3f(0),vec3f(peak))/white,1.);
}`;

// The aperture includes letterboxing. Limit each sample's energy BEFORE
// averaging so tiny specular peaks cannot flood the whole room.
export const lightHDR=(cols:number,rows:number)=>transfer+`
@group(0) @binding(1) var movie:texture_2d<f32>;
@group(0) @binding(2) var bilinear:sampler;
@group(0) @binding(3) var<storage,read_write> lights:array<u32>;
var<workgroup> tile:array<vec3f,64>;
@compute @workgroup_size(8,8)
fn gather(@builtin(workgroup_id) id:vec3u, @builtin(local_invocation_id) lid:vec3u,
          @builtin(local_invocation_index) i:u32){
  let grid=vec2f(${cols},${rows});
  let at=(vec2f(id.xy)+(vec2f(lid.xy)+vec2f(.5))/8.)/grid;
  let uv=(at-vec2f(.5))/max(u.limits.zw,vec2f(.001))+vec2f(.5);
  var value=vec3f(0);
  if(all(uv>=vec2f(0))&&all(uv<=vec2f(1))){
    let crop=uv*u.uv.xy+u.uv.zw;
    let nits=textureSampleLevel(movie,bilinear,vec2f(crop.x,1.-crop.y),0.).rgb;
    let rgb=max(vec3f(0),select(to709(nits),nits*80.,u.source.x>1.5));
    let peak=max(rgb.x,max(rgb.y,rgb.z));
    // Relative energy for SDR reflections only. A change of paper white
    // should not make the room pulse. Native HDR/RTX retain absolute nits.
    let knee=select(230.,u.source.z*.5,u.source.z>0. && u.source.x<1.5);
    value=rgb*(smoothstep(.25,3.,peak)/(peak+knee));
  }
  tile[i]=value;
  workgroupBarrier();
  for(var stride=32u;stride>0u;stride=stride>>1u){
    if(i<stride){tile[i]+=tile[i+stride];}
    workgroupBarrier();
  }
  if(i==0u){
    lights[id.y*${cols}u+id.x]=pack4x8unorm(vec4f(sqrt(tile[0]/64.),1.));
  }
}`;
