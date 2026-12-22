// Separate from room permissions and the existing entry/light preference.
export type MotionOptions = {lobby:boolean; standby:boolean; theme:'arc'|'kinetic'|'resonance'; speed:number; brightness:number};
export const motionDefaults: MotionOptions = {lobby:true, standby:true, theme:'resonance', speed:1, brightness:80};
const storageKey='syncstage_motion_v1';

export function readMotion(storage:Pick<Storage,'getItem'>):MotionOptions{
  try {
    const saved=JSON.parse(storage.getItem(storageKey) || '{}');
    const enabled=storage.getItem('syncstage_room_entry_animation')!=='false';
    return {
      lobby:typeof saved.lobby==='boolean'?saved.lobby:enabled,
      standby:typeof saved.standby==='boolean'?saved.standby:enabled,
      theme:saved.theme==='arc'||saved.theme==='kinetic'?saved.theme:motionDefaults.theme,
      speed:[.65,1,1.35].includes(saved.speed)?saved.speed:1,
      brightness:Number.isFinite(saved.brightness)?Math.max(20,Math.min(100,saved.brightness)):80,
    };
  }catch{return motionDefaults}
}
let current=motionDefaults;
try{if(typeof window!=='undefined')current=readMotion(window.localStorage)}catch{ /* ephemeral profile */ }
const listeners=new Set<()=>void>();
export const getMotion=()=>current;
export function listenMotion(callback:()=>void){
  listeners.add(callback);
  return ()=>{listeners.delete(callback)};
}
export function setMotion(patch:Partial<MotionOptions>){
  current={...current,...patch};
  try{localStorage.setItem(storageKey,JSON.stringify(current))}catch{ /* session only */ }
  listeners.forEach(fn=>fn());
}

type Source={sourceMode:string;streamUrl?:string;nasMovie?:unknown;encryptedMediaEnvelope?:string|null};
export function emptyScreen(room?:Source|null){
  return !!room && room.sourceMode==='direct_stream' && !room.streamUrl && !room.nasMovie && !room.encryptedMediaEnvelope;
}
