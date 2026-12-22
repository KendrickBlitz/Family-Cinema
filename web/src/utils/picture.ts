export const pictureModes = {original:'原画', smart:'智能', quality:'高画质', balanced:'均衡', detail:'超清', custom:'自定义', rtx:'RTX 视频超分', gaming:'Gaming SR'} as const;
export type PictureMode = keyof typeof pictureModes;
export type PictureOptions = {
  reconstruct?:boolean;
  sharpness:number;
  noise:number;
  deband:number;
  scale:boolean;
};
export const presets:Record<Exclude<PictureMode,'custom'>,PictureOptions> = {
  original:{sharpness:0,noise:0,deband:0,scale:false},
  smart:{sharpness:46,noise:18,deband:0,scale:true},
  quality:{sharpness:58,noise:38,deband:42,scale:true},
  balanced:{sharpness:34,noise:28,deband:22,scale:true},
  gaming:{sharpness:34,noise:28,deband:22,scale:true},
  rtx:{sharpness:34,noise:28,deband:22,scale:true},
  detail:{sharpness:58,noise:38,deband:42,scale:true}
};
export type PicturePrefs = { mode:PictureMode; custom:PictureOptions; protect?:boolean; smartRtx?:boolean };
export function readPicture(value:unknown):PicturePrefs {
  const p=value as Partial<PicturePrefs>|null;
  const mode=p?.mode;
  const clamp=(key:'sharpness'|'noise'|'deband')=>{
    const v=p?.custom?.[key];
    return typeof v==='number' && Number.isFinite(v)? Math.round(Math.min(100,Math.max(0,v))):presets.balanced[key];
  };
  return {
    protect:p?.protect!==false,
    smartRtx:p?.smartRtx!==false,
    mode:typeof mode==='string' && Object.hasOwn(pictureModes,mode)?mode:'original',
    custom:{sharpness:clamp('sharpness'),noise:clamp('noise'),deband:clamp('deband'),scale:p?.custom?.scale!==false}
  };
}
export function options(p:PicturePrefs){
  return p.mode==='custom'?p.custom:presets[p.mode];
}
export function pictureAllowed(p:PicturePrefs, sharing:boolean, economy:boolean, hidden:boolean, standby:boolean){
  if (sharing || economy || hidden || standby || p.mode==='original') return false;
  const v=options(p);
  return !!(v.scale || v.sharpness || v.deband || v.noise);
}

// The pass works in source coordinates. Avoid resolution churn while looking
// around and cap the extra allocation independently of the desktop's DPI.
export function pictureSize(w:number,h:number,viewW:number,viewH:number,scale:boolean,max:number){
  const fit=Math.min(viewW/w,viewH/h);
  const desired=scale ? Math.max(.25,Math.min(2,fit)) : 1;
  const ratio=Math.min(desired,Math.sqrt(3686400/(w*h)),max/w,max/h);
  return [Math.max(1,Math.round(w*ratio)),Math.max(1,Math.round(h*ratio))] as const;
}
