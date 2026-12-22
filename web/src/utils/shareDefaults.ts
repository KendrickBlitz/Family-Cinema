import type {ScreenSharePublishConfig,ScreenShareVideoCodec} from '../types';

// Only durable picture choices belong here. Screen IDs, window audio,
// transform, room permissions and experimental transports must stay local
// to the capture dialog/session.
export type ShareDefaults=Pick<ScreenSharePublishConfig,
  'resolution'|'fps'|'maxBitrateKbps'|'contentHint'|'videoCodec'>;
export const resolutions=['720p','1080p','1440p'] as const;
export const frameRates=[60,30,15] as const;
export const bitrates=[2500,4000,6000,8000,12000] as const;
export const codecs:Record<ScreenShareVideoCodec,string>={
  auto:'自动优选', h264:'H.264', h265:'H.265 / HEVC', av1:'AV1', vp9:'VP9',
};

export function shareDefaults():ShareDefaults{
  return {
    resolution:'1080p',fps:60,maxBitrateKbps:8000,contentHint:'motion',
    videoCodec:typeof window!=='undefined'&&window.syncstageDesktop?.windowsDisplayCapture?'auto':'h264',
  };
}

function validCodec(v:unknown):v is ScreenShareVideoCodec{
  return typeof v==='string'&&Object.hasOwn(codecs,v);
}
export function readShareDefaults(value:unknown,legacy?:unknown):ShareDefaults{
  const p=value as Partial<ShareDefaults>|null;
  const d=shareDefaults();
  return {
    resolution:p?.resolution&&resolutions.includes(p.resolution)?p.resolution:d.resolution,
    fps:p?.fps&&frameRates.includes(p.fps)?p.fps:d.fps,
    maxBitrateKbps:bitrates.find(n=>n===p?.maxBitrateKbps)??d.maxBitrateKbps,
    contentHint:p?.contentHint==='detail'?'detail':'motion',
    videoCodec:validCodec(p?.videoCodec)?p.videoCodec:validCodec(legacy)?legacy:d.videoCodec,
  };
}

const storageKey='syncstage_share_defaults_v1';
let saved:ShareDefaults|undefined;
const listeners=new Set<()=>void>();
export function getShareDefaults(){
  if(!saved){
    let value:unknown,legacy:string|null=null;
    try{
      legacy=localStorage.getItem('syncstage_share_codec');
      value=JSON.parse(localStorage.getItem(storageKey)||'null');
    }catch{/* The legacy codec can still be used after a damaged write. */}
    saved=readShareDefaults(value,legacy);
  }
  return saved;
}
export function subscribeShareDefaults(listener:()=>void){
  listeners.add(listener);
  return ()=>{listeners.delete(listener)};
}
export function saveShareDefaults(patch:Partial<ShareDefaults>){
  saved=readShareDefaults({...getShareDefaults(),...patch});
  try{localStorage.setItem(storageKey,JSON.stringify(saved))}catch{/* session only */}
  listeners.forEach(fn=>fn());
}
