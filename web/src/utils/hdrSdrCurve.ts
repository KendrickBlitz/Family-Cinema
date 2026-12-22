import type {HdrOutput} from './hdrOutput';

export interface SdrEnhance {
  curve:'off'|'bt2446a'|'spline'|'smart';
  strength?:number;
  referenceWhite?:number;
  // Chosen by the viewer, independent of the Windows desktop SDR slider.
  paperWhite?:number;
  calibrate?:boolean;
  sustained?:number;
  reduceFlashes?:boolean;
  time?:number;
  analyze?:boolean;
  aiGain?:number;
}

const finite=(x:number|undefined,fallback:number)=>Number.isFinite(x)?x!:fallback;

// Display limits come from outputFor(). All values here are absolute nits.
// Leave the desktop white untouched: presentHDR still uses it for scRGB scaling.
export function calibrationFor(profile:HdrOutput,sustained?:number,paperWhite=100){
  const peak=profile.peak;
  const system=Math.min(peak,profile.white);
  if(!profile.hdr)return {white:system,peak:system,full:system};
  // Absolute film white prevents a bright desktop from lifting midtones.
  // Preserve the user's dimmer white, if any. Bound both sustained fields and
  // small highlights on lower output panels. Natural mode on a 508 nit panel
  // can still use its full peak without lifting faces or the whole frame.
  // The cross-checked limit takes precedence over a raw DXGI measurement
  // passed by legacy viewers. Never apply the physical limit to desktop UI.
  const reported=finite(profile.sustained,finite(sustained,0));
  const limit=reported>=60&&reported<=peak?reported:peak;
  const goal=paperWhite>=60&&paperWhite<=203?paperWhite:100;
  const white=Math.min(system,goal,peak*.55,limit*.85);
  return {white,peak:Math.min(peak,white*5.2),full:Math.min(limit,white*1.15)};
}

export function sdrLevels(profile:HdrOutput,options:SdrEnhance){
  const peak=profile.peak;
  const system=Math.min(peak,Math.max(60,finite(options.referenceWhite,profile.white)));
  const sustained=finite(profile.sustained,finite(options.sustained,peak));
  const strength=!profile.hdr||options.curve==='off'?0:Math.max(0,Math.min(1,finite(options.strength,1)));
  const ai=Math.max(0,Math.min(2,finite(options.aiGain,1)));
  if(options.calibrate&&strength>0){
    const target=calibrationFor({...profile,white:system},sustained,options.paperWhite);
    const white=system+(target.white-system)*strength;
    const headroom=(target.peak-target.white)*strength;
    const full=(target.full-target.white)*strength;
    // Scale the entire linear SDR image by film white. Using the desktop
    // white below the knee would lift midtones relative to diffuse white.
    return {white,headroom,full,ai};
  }
  const headroom=Math.min(peak-system,system*3)*strength;
  const full=sustained>0?Math.max(0,sustained-system):headroom;
  return {white:system,headroom,full:Math.min(full,headroom),ai};
}

// ITU-R BT.2446-1 Table 4, inverse luma function only. The input and
// output here are linear. This is not the report's chroma conversion.
export function inverse2446(luma:number){
  const v=255*Math.pow(luma,1/2.4);
  const exponent=v<=70?1.8712e-5*v*v-2.7334e-3*v+1.3141:
    2.8305e-6*v*v-7.4622e-4*v+1.2528;
  return Math.pow(Math.pow(v,exponent)/1000,2.4);
}

// A normalized highlight increment, not absolute output. The base SDR
// remains in the shader, so black/shadows cannot pick up LUT quantization.
export function highlightLut(curve:SdrEnhance['curve']){
  const lut=new Float32Array(1024);
  // With ~5:1 peak headroom, applying the additional energy as early as
  // middle gray brightens diffuse skin and coloured clothing. Reserve smart
  // enhancement for the upper end of the source channel range (sRGB >187).
  const knee=curve==='smart'?.50:.24;
  for(let i=0;i<lut.length;i++){
    const x=i/(lut.length-1);
    if(x<=knee||curve==='off')continue;
    const t=(x-knee)/(1-knee);
    if(curve==='bt2446a'){
      // Feather out low values of the reference function to protect mid-grey.
      const a=Math.min(1,t*3);
      lut[i]=a*a*(3-2*a)*inverse2446(x)/inverse2446(1);
    }else{
      // Independent monotonic cubic Hermite spline, slopes 0 and 2.5.
      lut[i]=t*t*(.5+.5*t);
    }
  }
  return lut;
}
