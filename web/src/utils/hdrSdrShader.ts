// All input arrives via importExternalTexture(colorSpace: 'srgb').
// WebGPU takes care of limited/full YUV range, matrix and sRGB encoding.
// Only decode that sRGB transfer once, for both statistics and rendering.
const common=`
struct Config {
  levels:vec4f,   // white, headroom, sustained headroom, AI gain
  options:vec4f,  // reset, smoothing coefficient, smart mode, reduce flashes
}
struct History {
  gain:vec4f,
  luma:array<f32,576>,
}
@group(0) @binding(0) var<uniform> cfg:Config;
@group(0) @binding(1) var frame:texture_external;
fn rgbAt(p:vec2i)->vec3f{
  let s=clamp(textureLoad(frame,p).rgb,vec3f(0),vec3f(1));
  return select(s/12.92,pow((s+.055)/1.055,vec3f(2.4)),s>vec3f(.04045));
}
fn y709(rgb:vec3f)->f32{return dot(rgb,vec3f(.2126,.7152,.0722));}
`;

export const analyzeSdr=common+`
@group(0) @binding(2) var<storage,read_write> history:History;
var<workgroup> sums:array<vec4f,128>;
var<workgroup> samples:array<f32,576>;
var<workgroup> smoothLocal:f32;
@compute @workgroup_size(128)
fn analyze(@builtin(local_invocation_index) id:u32){
  let size=vec2f(textureDimensions(frame));
  var accum=vec4f(0);
  for(var i=id;i<576u;i+=128u){
    let cell=vec2f(f32(i%32u),f32(i/32u));
    var y=0.;
    for(var n=0u;n<4u;n++){
      let offset=vec2f(f32(n%2u),f32(n/2u))*.5+.25;
      y+=y709(rgbAt(vec2i((cell+offset)*size/vec2f(32,18))))*.25;
    }
    let delta=abs(y-history.luma[i]);
    samples[i]=y;
    accum+=vec4f(y,smoothstep(.48,.91,y),delta,smoothstep(.002,.03,y));
  }
  sums[id]=accum;
  workgroupBarrier();
  for(var stepSize=64u;stepSize>0u;stepSize=stepSize>>1u){
    if(id<stepSize){sums[id]+=sums[id+stepSize];}
    workgroupBarrier();
  }
  if(id==0u){
    let samplesUsed=max(sums[0].w,288.);
    let mean=sums[0].x/samplesUsed;
    let hot=sums[0].y/samplesUsed;
    let cut=cfg.options.x>.5||sums[0].z/576.>.165;
    let limit=max(smoothstep(.025,.36,hot),smoothstep(.25,.68,mean));
    let dynamic=mix(1.,.07,limit);
    let rawGain=select(1.,dynamic,cfg.options.z>.5);
    // Reuse slowly changing parameters, never blend video frames. Drop stale
    // external estimates on a scene cut. Sudden full-field flashes have a
    // separate immediate safety limit, independent of the temporal average.
    let weight=select(cfg.options.y,1.,cut);
    smoothLocal=select(clamp(3.*cfg.options.y,.05,1.),1.,cut);
    let ai=select(cfg.levels.w,1.,cut);
    let filtered=mix(history.gain.xy,vec2f(rawGain,ai),weight);
    let wide=smoothstep(.13,.6,hot);
    let ceiling=mix(cfg.levels.y,cfg.levels.z,wide);
    let protect=select(1.,1.-smoothstep(.012,.12,hot),cfg.options.w>.5);
    history.gain=vec4f(filtered,ceiling*protect,hot);
  }
  workgroupBarrier();
  // Smooth only the coarse adaptation field. The high-resolution source
  // and specular peaks still respond immediately, even at low frame rates.
  for(var i=id;i<576u;i+=128u){
    history.luma[i]=mix(history.luma[i],samples[i],smoothLocal);
  }
}`;

export const expandSdr=common+`
@group(0) @binding(2) var<storage,read> history:History;
@group(0) @binding(3) var<storage,read> lut:array<f32,1024>;
@vertex fn quad(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
  return vec4f(array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3))[i],0,1);
}
fn localY(uv:vec2f)->f32{
  let at=clamp(uv*vec2f(32,18)-.5,vec2f(0),vec2f(30.99999,16.99999));
  let i=u32(at.x)+u32(at.y)*32u;
  let t=fract(at);
  return mix(mix(history.luma[i],history.luma[i+1u],t.x),
             mix(history.luma[i+32u],history.luma[i+33u],t.x),t.y);
}
fn highlight(rgb:vec3f,uv:vec2f)->f32{
  let hi=max(rgb.r,max(rgb.g,rgb.b));
  let smart=cfg.options.z>.5;
  if(hi<=select(.24,.50,smart)||history.gain.z<=0.){return 0.;}
  let y=y709(rgb);
  let lo=min(rgb.r,min(rgb.g,rgb.b));
  // Encoded white text often has coloured 4:2:0 fringes. Protect the
  // whole bright near-white glyph, including reconstructed edge pixels.
  let neutral=1.-smoothstep(.26,.44,(hi-lo)/hi);
  let skin=smoothstep(.025,.14,(rgb.r-rgb.g)/hi)*
           smoothstep(.015,.12,(rgb.g-rgb.b)/hi)*
           (1.-smoothstep(.48,.8,(hi-lo)/hi));
  // Protect probable baked-in subtitles, scoreboards and HUD along the
  // edges. Separate UI and danmaku are not part of this input.
  let border=max(max(smoothstep(.68,.79,uv.y),1.-smoothstep(.10,.18,uv.y)),
                 smoothstep(.38,.48,abs(uv.x-.5)));
  let delta=y-localY(uv);
  // Flat fields must not acquire a vignette from the HUD protection.
  let mask=(1.-skin*.96)*(1.-border*neutral*smoothstep(.02,.25,delta));
  let pos=hi*1023.;
  let i=min(1022u,u32(pos));
  let shape=mix(lut[i],lut[i+1u],pos-f32(i));
  var gain=1.;
  if(smart){
    // Channel peaks alone are common in clothes and titles. Give diffuse
    // surfaces a small shoulder, and reserve the display peak for isolated
    // glints. The 32x18 field cannot resolve a thin stripe or letter stroke.
    let diffuse=(.015+.085*smoothstep(.52,.95,y))*smoothstep(.05,.5,delta);
    var glint=0.;
    if(y>.76 && delta>.42){
      let size=vec2i(textureDimensions(frame));
      let p=vec2i(uv*vec2f(size));
      let r=max(3,size.y/150);
      let dx=vec2i(r,0);
      let dy=vec2i(0,r);
      let end=size-1;
      let x=max(y709(rgbAt(max(p-dx,vec2i(0)))),y709(rgbAt(min(p+dx,end))));
      let v=max(y709(rgbAt(max(p-dy,vec2i(0)))),y709(rgbAt(min(p+dy,end))));
      glint=smoothstep(.76,.99,y)*smoothstep(.42,.86,delta)*
        (1.-smoothstep(.08,.46,max(x,v)))*(1.-smoothstep(.015,.11,history.gain.w));
    }
    gain=min(1.,history.gain.x*history.gain.y*mix(diffuse,1.,glint));
  }
  return mask*gain*shape*history.gain.z/hi;
}
@fragment fn decode(@builtin(position) pos:vec4f)->@location(0) vec4f{
  let rgb=rgbAt(vec2i(pos.xy));
  let uv=pos.xy/vec2f(textureDimensions(frame));
  // Use film white even for shadows, midtones and protected subtitles.
  // A common linear multiplier preserves black and chromaticity. Windows
  // reference white only enters the final scRGB conversion.
  let nits=rgb*(cfg.levels.x+highlight(rgb,uv));
  return vec4f(dot(nits,vec3f(.627404,.329283,.043313)),
               dot(nits,vec3f(.069097,.91954,.011362)),
               dot(nits,vec3f(.016391,.088013,.895595)),1);
}`;
