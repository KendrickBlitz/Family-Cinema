import type {FanAvatar} from '../types';

export const palettes = {
  jacketColor: ['#ef4444', '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899'],
  glowstickColor: ['#22d3ee', '#a855f7', '#facc15', '#4ade80', '#fb7185'],
};
export const cuts=['短发','低束发','齐刘海','卷发','中分','丸子头','寸头','双马尾'];
export const glasses={none:'无眼镜',round:'圆框眼镜',square:'方框眼镜',sun:'墨镜'};
export const hats={none:'无头饰',band:'发带',cap:'棒球帽',beanie:'针织帽'};
const legacy=['none','glasses','headband','cap'] as const;
const limits={
  faceShape:[0,3], skinTone:[0,5], hairColor:[0,5], eyes:[0,3], brows:[0,3],
  mouth:[0,3], eyeSpacing:[-2,2], eyeHeight:[-2,2],
} as const;
export type AvatarPatch=Partial<Pick<FanAvatar,'accessory'|'hairStyle'|'eyewear'|'headwear'|keyof typeof limits|keyof typeof palettes>>;
const prefix='syncstage_lobby_';
function read(key:string){
  try{return localStorage.getItem(key)}catch{return null}
}
function readNumber(key:string,low:number,high:number){
  const raw=read(prefix+key);
  if(!raw||!/^[-]?\d$/.test(raw))return undefined;
  const value=Number(raw);
  return value>=low&&value<=high?value:undefined;
}
export function preferredNickname(){return read('syncstage_nick')?.trim()||'房主'}
export function defaultCut(nick:string){
  let hash=0;
  for(const c of nick)hash=(Math.imul(hash,31)+c.codePointAt(0)!)>>>0;
  return hash&3;
}
export function preferredCut(nick:string){return readNumber('hairStyle',0,cuts.length-1)??defaultCut(nick)}

// Old saved profiles used one mutually exclusive accessory. Keep the
// original look until the first edit and still send a legacy approximation.
export function worn(avatar:FanAvatar){
  const old=avatar.accessory;
  const eyewear:NonNullable<FanAvatar['eyewear']>=avatar.eyewear??(old==='glasses'?'round':'none');
  const headwear:NonNullable<FanAvatar['headwear']>=avatar.headwear??(old==='cap'?'cap':old==='headband'?'band':'none');
  return {eyewear,headwear};
}
export function wearPatch({eyewear,headwear}:ReturnType<typeof worn>):AvatarPatch{
  return {eyewear,headwear,accessory:eyewear!=='none'?'glasses':
    headwear==='band'?'headband':headwear==='none'?'none':'cap'};
}
export function readCasualAvatar():FanAvatar{
  const accessory=read(prefix+'accessory') as FanAvatar['accessory'];
  const color=(key:keyof typeof palettes,fallback:string)=>{
    const saved=read(prefix+key);
    return saved&&palettes[key].includes(saved)?saved:fallback;
  };
  const avatar:FanAvatar={hairStyle:preferredCut(preferredNickname()),badgeText:'',
    accessory:legacy.includes(accessory)?accessory:'none',
    jacketColor:color('jacketColor','#3b82f6'),glowstickColor:color('glowstickColor','#22d3ee')};
  for(const key of Object.keys(limits) as (keyof typeof limits)[]){
    const [min,max]=limits[key];
    const value=readNumber(key,min,max);
    if(value!==undefined)avatar[key]=value;
  }
  const eyewear=read(prefix+'eyewear') as keyof typeof glasses;
  const headwear=read(prefix+'headwear') as keyof typeof hats;
  if(Object.hasOwn(glasses,eyewear))avatar.eyewear=eyewear;
  if(Object.hasOwn(hats,headwear))avatar.headwear=headwear;
  return avatar;
}
export function saveAvatarPatch(patch:AvatarPatch){
  for(const [key,value] of Object.entries(patch)){
    try{
      if(value==null)localStorage.removeItem(prefix+key);
      else localStorage.setItem(prefix+key,String(value));
    }catch{/* Continue with the in-memory avatar when storage is unavailable. */}
  }
}
