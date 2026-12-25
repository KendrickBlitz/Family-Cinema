import type {FanAvatar} from '../types';

export const palettes = {
  jacketColor: ['#ef4444', '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899'],
  glowstickColor: ['#22d3ee', '#a855f7', '#facc15', '#4ade80', '#fb7185'],
};
// Stable storage IDs; the chooser may reorder these independently.
export const cuts=['短发','低束发','齐刘海','卷发','中分','丸子头','寸头','双马尾','侧分长发'];
export const cutOrder=[0,1,2,3,4,5,6,7,8];
export const glasses={none:'无眼镜',round:'圆框眼镜',square:'方框眼镜',sun:'墨镜'};
export const hats={none:'无头饰',band:'发带',cap:'棒球帽',beanie:'针织帽'};
const legacy=['none','glasses','headband','cap'] as const;
export const detailRanges={
  headForm:[0,3], faceCut:[0,3],
  faceWidth:[-2,2], faceLength:[-2,2], chin:[-2,2], cheek:[-2,2],
  eyeAspect:[-2,2], eyeTilt:[-2,2], irisSize:[-2,2], irisShade:[0,2],
  shine:[0,3], upperLash:[0,3], lowerLash:[0,3], lid:[0,2],
  lidOffset:[-2,2], eyeShadow:[0,3], browWidth:[-2,2], browWeight:[-2,2],
  browTilt:[-2,2], browHeight:[-2,2], browCurve:[-2,2], nose:[0,3],
  noseSize:[-2,2], mouthWidth:[-2,2], lipColor:[0,3], blush:[0,3],
  eyeCut:[0,2], freckles:[0,2], beautyMark:[0,2],
} as const;
export const detailKeys=Object.keys(detailRanges) as (keyof typeof detailRanges)[];
export type DetailKey=keyof typeof detailRanges;
export const limits={
  ...detailRanges,
  faceShape:[0,3], skinTone:[0,5], hairColor:[0,5], eyes:[0,3], brows:[0,3],
  mouth:[0,3], irisColor:[0,5], beard:[0,3],
  eyeSize:[-2,2], mouthHeight:[-2,2], glassesSize:[-2,2], eyeSpacing:[-2,2], eyeHeight:[-2,2],
} as const;
// Version 1: layer, fill, nib, opacity, RGB and pairs of byte coordinates.
export function validArt(value:unknown):value is string {
  if(typeof value!=='string'||value.length>6144||!value.startsWith('1:'))return false;
  const strokes=value.slice(2).split('.');
  return strokes.length<=64&&strokes.every(s=>/^[0-4][01][0-4][1-4][0-9a-f]{6}(?:[0-9a-f]{4})+$/.test(s)
    &&(s[1]==='0'||s.length>=22));
}
// Profile snapshots and room patches deliberately have different reset rules.
// Older schema-2 writers omit newer traits. Explicit null denotes a reset.
export function profileAvatar(avatar:FanAvatar){
  return {...avatar,schema:2,art:avatar.art??null,doodle:avatar.doodle??null,
    ...Object.fromEntries(detailKeys.map(key=>[key,avatar[key]??null]))};
}
export function needsModernProfile(avatar:FanAvatar,team:string|null){
  return avatar.hairStyle>7||!!team&&/^(val|lol)-/.test(team)||
    [avatar.art,avatar.doodle,avatar.irisColor,avatar.beard,avatar.eyeSize,avatar.mouthHeight,avatar.glassesSize,
      ...detailKeys.map(key=>avatar[key])].some(v=>v!=null);
}
// Packed palette + nib + one or more byte-coordinate pairs, never SVG or image data.
export function validDoodle(value:unknown):value is string {
  if(typeof value!=='string'||!value.length||value.length>1024)return false;
  const strokes=value.split('.');
  return strokes.length<=24&&strokes.every(s=>/^[0-7][0-2](?:[0-9a-f]{4})+$/.test(s));
}
export type AvatarPatch=Partial<Pick<FanAvatar,'art'|'doodle'|'accessory'|'hairStyle'|'eyewear'|'headwear'|keyof typeof limits|keyof typeof palettes>>;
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
    return saved&&/^#[a-f\d]{6}$/i.test(saved)?saved:fallback;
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
  const art=read(prefix+'art');
  if(validArt(art))avatar.art=art;
  const doodle=read(prefix+'doodle');
  if(validDoodle(doodle))avatar.doodle=doodle;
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

// A viewer preference, never applied to the original account or room snapshot.
const paintKey='syncstage_hide_others_paint';
let concealed=typeof window!=='undefined'&&read(paintKey)==='1';
const subscribers=new Set<()=>void>();
export const hiddenPaint=()=>concealed;
function notifyPaint(next:boolean){
  if(next===concealed)return;
  concealed=next;
  for(const update of subscribers)update();
}
function paintStorage(event:StorageEvent){
  if(!event.key||event.key===paintKey)notifyPaint(read(paintKey)==='1');
}
export function listenPaint(update:()=>void){
  if(!subscribers.size)window.addEventListener('storage',paintStorage);
  subscribers.add(update);
  return ()=>{
    subscribers.delete(update);
    if(!subscribers.size)window.removeEventListener('storage',paintStorage);
  };
}
export function setHiddenPaint(next:boolean){
  try{localStorage.setItem(paintKey,next?'1':'0')}catch{/* Keep the preference in this window. */}
  notifyPaint(next);
}
export function displayedAvatar(avatar:FanAvatar,hidden:boolean){
  return hidden&&(avatar.art||avatar.doodle)?{...avatar,art:undefined,doodle:undefined}:avatar;
}
