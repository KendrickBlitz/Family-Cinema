import type {FanAvatar} from '../types';
import type {AvatarPatch} from './avatarPreferences';

type Preset={name:string;patch:AvatarPatch};
export const facePresets:Record<'face'|'features',Preset[]>={
  face:[
    {name:'柔圆',patch:{faceShape:0,faceCut:2,faceWidth:1,faceLength:-1,chin:0,cheek:2}},
    {name:'心形',patch:{faceShape:2,faceCut:1,faceWidth:0,faceLength:0,chin:-1,cheek:1}},
    {name:'清秀',patch:{faceShape:3,faceCut:undefined,faceWidth:-1,faceLength:1,chin:0,cheek:-1}}
  ],
  features:[
    {name:'元气',patch:{eyes:1,eyeCut:1,eyeSize:2,eyeTilt:0,eyeAspect:1,irisSize:1,upperLash:1,
      brows:1,browHeight:1,browTilt:0,browCurve:1}},
    {name:'英气',patch:{eyes:1,eyeCut:2,eyeSize:0,eyeTilt:2,eyeAspect:-1,irisSize:0,upperLash:0,
      brows:3,browHeight:0,browTilt:1,browCurve:-1}},
    {name:'弯月',patch:{eyes:3,eyeCut:undefined,eyeSize:1,eyeTilt:0,eyeAspect:1,
      brows:1,browHeight:1,browTilt:-1,browCurve:2}}
  ]
};

export function startEdits(avatar:FanAvatar){
  return {original:avatar,steps:[avatar],index:0};
}
export type Edits=ReturnType<typeof startEdits>;

// Only publish keys actually changed by this gesture. Explicit undefined
// restores a missing preference, including when undoing the first edit.
export function differences(before:FanAvatar,after:FanAvatar):AvatarPatch{
  const keys=new Set([...Object.keys(before),...Object.keys(after)] as (keyof FanAvatar)[]);
  const entries=[];
  for(const k of keys){
    if(k!=='teamId'&&k!=='badgeText'&&before[k]!==after[k])entries.push([k,after[k]]);
  }
  return Object.fromEntries(entries);
}
export function recordEdit(history:Edits,patch:AvatarPatch){
  const previous=history.steps[history.index];
  const next={...previous,...patch};
  if(!Object.keys(differences(previous,next)).length)return history;
  const steps=[...history.steps.slice(Math.max(0,history.index-39),history.index+1),next];
  return {...history,steps,index:steps.length-1};
}
export function moveEdit(history:Edits,delta:-1|1){
  const index=history.index+delta;
  return history.steps[index]?{...history,index}:history;
}
