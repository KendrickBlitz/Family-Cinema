export type HdrMode='auto'|'sdr'|'system';
type BrightnessInfo={peak:number|null;sustained:number|null;minimum:number|null};
export type DisplayInfo={
  active:boolean;peak:number;white:number|null;bits:number;sustained?:number;minimum?:number;
  gpu?:string;device?:string;displayId?:string;
  windowsHdr?:boolean|null;hdrSupported?:boolean|null;panelHdr?:boolean|null;
  edid?:(BrightnessInfo & {pq:boolean;hlg:boolean;displayId:boolean})|null;
  icc?:BrightnessInfo|null;
  ddc?:{supported:boolean;mccs:string|null}|null;
  signal?:{format:string;range:'full'|'limited'|'unknown';bits:number|null}|null;
};
export type HdrOutput={hdr:boolean;peak:number;white:number;sustained?:number};
type DisplayCalibration={
  peak:number|null;
  sustained:number|undefined;
  source:'edid'|'icc'|'dxgi'|'none';
  suspect:boolean;
  autoWhite:number;
};
const validPeak=(value:number|null|undefined):value is number=>
  typeof value==='number' && value>=220 && value<9999;
const validField=(value:number|null|undefined,peak:number):value is number=>
  typeof value==='number' && value>=60 && value<=peak;

// The ICC profile can override DXGI. Matching values from the two do not
// independently verify a display. Compare with the panel metadata first.
// Use a one-stop tolerance to accommodate window sizes and factory presets.
export function displayCalibration(display?:DisplayInfo|null):DisplayCalibration{
  const hardware=display?.edid;
  const peakHint=validPeak(hardware?.peak) ? hardware.peak : null;
  const system=display?.peak;
  const profile=display?.icc?.peak;
  const conflict=(value:number|null|undefined)=>validPeak(value) && peakHint!==null &&
    (value>=peakHint*2 || value<=peakHint/2);
  const badSystem=conflict(system);
  const badProfile=conflict(profile);
  let suspect=badProfile || badSystem || (system??0)>=9999 || (profile??0)>=9999;
  let source:DisplayCalibration['source']='none';
  let peak:number|null=null;
  if(validPeak(system) && !badSystem){
    peak=system;
    source=validPeak(profile) && !badProfile && Math.abs(system-profile)<1 ? 'icc':'dxgi';
  }else if(peakHint!==null){
    source='edid';
    peak=peakHint;
  }else if(validPeak(profile)){
    source='icc';
    peak=profile;
  }
  if(peak===null)return {peak,sustained:undefined,source,suspect,autoWhite:100};

  // Independently protect extended bright scenes from a malformed full-field
  // value. Do not treat a missing or zero EDID luminance as measured black.
  const fieldHint=hardware?.sustained;
  const systemField=display?.sustained;
  const profileField=display?.icc?.sustained;
  let sustained=validField(fieldHint,peakHint??peak) ? Math.min(peak,fieldHint) : undefined;
  const field=source==='icc' ? profileField??systemField : source==='dxgi' ? systemField : undefined;
  if(validField(field,peak)){
    if(sustained!==undefined && field>=sustained*2)suspect=true;
    sustained=Math.min(field,sustained??peak);
  }else if((field??0)>peak)suspect=true;

  // Keep the 100 nit film target on modest or uncertain displays. On bright
  // panels reserve at least half the sustained output for highlights, moving
  // gradually from 100 at 520 nit peak to 120 at 1000 nit peak.
  const autoWhite=suspect || sustained===undefined ? 100 :
    Math.round(Math.max(100,Math.min(120,100+(peak-520)/24,sustained/2)));
  return {peak,sustained,source,suspect,autoWhite};
}
// The room is an SDR WebGL surface even with the movie on the FP16 layer.
// Windows scales its linear light by SDRWhiteLevel/1000, where 1000 = 80 nit.
// Match our SDR baseline without ever lifting blacks or boosting dim desktops.
// Movie preferences and WebGPU support do not control the desktop compositor.
export function roomExposureFor(display:DisplayInfo|null):number{
  const white=display?.white;
  return (display?.windowsHdr??display?.active) && white!=null && white>80 && white<=600 ? 80/white : 1;
}
// CSS filter brightness and the caption atlas operate on encoded sRGB.
// Limit their white without dimming the video surface, or lifting blacks.
export function overlayWhite(display:DisplayInfo|null){
  const white=display?.white;
  if(!(display?.windowsHdr??display?.active)||white==null||!Number.isFinite(white)||white<=140||white>600)return 1;
  return 1.055*Math.pow(140/white,1/2.4)-.055;
}
export function combinedSize(w:number,h:number,fit:number){
  if((w|h)&1 || fit<1.16 || w*h>=1920*1080)return;
  // Two stable tiers, bounded by the same FP16 upload budget as 1080p.
  const factor=Math.min(fit>=1.45?1.5:1.25,Math.sqrt(2073600/(w*h)),2560/Math.max(w,h));
  if(factor<1.12)return;
  return [Math.floor(w*factor/2)*2,Math.floor(h*factor/2)*2] as const;
}
export function desktopHdrHint(display:DisplayInfo|null|undefined) {
  if (!display?.active || display.windowsHdr===false) return '';
  const {peak,suspect}=displayCalibration(display);
  if (suspect) {
    const issue=display.peak>=9999 || (display.icc?.peak??0)>=9999 ?
      '检测到接近 10,000 nit 的异常峰值。':'亮度参数存在冲突。';
    return issue+(peak===null ? '无法确认可用峰值，暂用 SDR。':
      `影院按 ${Math.round(peak)} nit 限制高光。`)+'建议核对 Windows HDR 校准配置。';
  }
  if (display.white!=null && display.white>=300 && peak!=null && display.white>=peak*.8)
    return `Windows 的普通内容白位为 ${Math.round(display.white)} nit，接近屏幕峰值 ${Math.round(peak)} nit。影院已单独补偿环境与控件。若桌面也太亮，可在 Windows HDR 中调低「SDR 内容亮度」，先试 160～200 nit。`;
  return '';
}
export function readHdrMode(value:unknown):HdrMode {
  return value==='system'||value==='sdr'?value:'auto';
}
// A 10 bpc link or a wide-gamut panel alone does not imply HDR is enabled.
// Treat unknown reference white as SDR instead of guessing the desktop gain.
export function outputFor(mode:HdrMode,display:DisplayInfo|null,extended:boolean):HdrOutput {
  if(mode==='auto' && extended && display?.active && display.windowsHdr!==false &&
      display.hdrSupported!==false && display.panelHdr!==false && display.white!==null &&
      display.white>=60 && display.white<=600){
    const {peak,sustained}=displayCalibration(display);
    if(peak!==null){
      const profile:HdrOutput={hdr:true,white:display.white,peak};
      if(sustained!==undefined)profile.sustained=sustained;
      return profile;
    }
  }
  return {hdr:false,white:203,peak:203};
}
export function hdrKind(transfer?:string|null) {
  if(transfer==='pq'||transfer==='smpte2084')return 'PQ';
  if(transfer==='hlg'||transfer==='arib-std-b67')return 'HLG';
  return null;
}

export type Enhancement='off'|'smart'|'spline'|'bt2446a'|'rtx';
export function readEnhancement(value:unknown):Enhancement{
  return value==='smart'||value==='spline'||value==='bt2446a'||value==='rtx'?value:'off';
}
export function knownSdr(cs?:Pick<VideoColorSpace,'transfer'|'primaries'|'matrix'>&Partial<Pick<VideoColorSpace,'fullRange'>>){
  return cs?.primaries==='bt709' && (cs.transfer==='bt709'||cs.transfer==='iec61966-2-1') &&
    ((cs.matrix==='bt709'&&typeof cs.fullRange==='boolean')||cs.matrix==='rgb');
}
// Queue completion includes scheduling and contention. Use persistent pressure,
// not an isolated slow frame or low frame-rate source, to reduce work.
export class EnhanceBudget{
  level=0;
  private slow=0;
  private fast=0;
  retry=0;
  sample(ms:number,now:number){
    this.slow=ms>24?this.slow+1:0;
    this.fast=ms<10?this.fast+1:0;
    if(this.slow>=5&&this.level<2){
      this.level++;
      this.retry=now+30000;
      this.fast=this.slow=0;
    }else if(this.fast>=24&&this.level&&now>=this.retry){
      this.level--;
      this.fast=0;
    }
  }
  allowed(now:number){
    if(this.level===2&&now>=this.retry)this.level=1;
    return this.level!==2;
  }
}

// Count distinct input and projected revisions, independently of display
// refresh rate. A slow sender is not a slow receiver.
export class RtxCadence{
  private input=-1;
  private output=-1;
  private frames=0;
  private shown=0;
  private bad=0;
  late(input:number,output:number){
    if(this.input!==input){this.input=input;this.frames++}
    if(this.output!==output){this.output=output;this.shown++}
    if(this.frames<60)return false;
    this.bad=this.shown<58?this.bad+1:0;
    this.frames=this.shown=0;
    return this.bad>=2;
  }
}

export type PaperWhite=100|140|203;
export function readPaperWhite(value:unknown):PaperWhite{
  return value===140||value===203?value:100;
}
