import {validArt,detailKeys,detailRanges,type DetailKey} from './avatarPreferences';
import type {FanAvatar} from '../types';

// Index order is part of the avatar saved on the device and sent to the room.
export const skinTones=['#ffe1c5','#ffd1ab','#efb38c','#cd8e6b','#a76950','#754637'];
export const irisColors=['#885034','#36344c','#439df2','#36a691','#ad79cc','#d39232'];
export const hairColors=['#282738','#562b23','#99523b','#e3ad68','#6d77a8','#cd799b'];

// V1 defaults are part of the saved look. Append a new ID rather than
// changing an existing row. Columns: face, skin, hair, eyes, brows.
const defaultsV1=[
  [0,1,0,0,0],[1,2,1,1,1],[2,1,0,2,2],[3,3,0,0,3],
  [0,1,0,0,0],[1,2,1,1,1],[2,1,0,2,2],[3,3,0,0,3],[2,1,2,1,3]
] as const;
export function avatarDefaults(style:number) {
  const [faceShape,skinTone,hairColor,eyes,brows]=defaultsV1[style]??defaultsV1[style&3];
  return {faceShape,skinTone,hairColor,eyes,brows,mouth:0,eyeSpacing:0,eyeHeight:0};
}

// Resolve once per appearance change, never inside the animation loop.
// A room may still contain old clients or invalid numeric styles.
export function portrait(a:Partial<FanAvatar>, fallback=0){
  const pick=(v:number|undefined,max:number,d:number,min=0)=>
    typeof v==='number'&&Number.isInteger(v)&&v>=min&&v<=max?v:d;
  const style=pick(a.hairStyle,8,fallback&3);
  const d=avatarDefaults(style);
  const eyes=pick(a.eyes,3,d.eyes);
  const detail={} as Record<DetailKey,number>;
  for(const key of detailKeys){
    const [lo,hi]=detailRanges[key];
    detail[key]=pick(a[key],hi,key==='upperLash'&&eyes===2?1:0,lo);
  }
  if(eyes!==1)detail.eyeCut=0;
  return {
    customFringe:validArt(a.art)&&a.art.slice(2).split('.').some(s=>s[0]==='2'),
    ...detail,style,shape:pick(a.faceShape,3,d.faceShape),skin:pick(a.skinTone,5,d.skinTone),
    color:pick(a.hairColor,5,d.hairColor),eyes,
    brows:pick(a.brows,3,d.brows),mouth:pick(a.mouth,3,d.mouth),
    irisColor:pick(a.irisColor,5,0),beard:pick(a.beard,3,0),eyeSize:pick(a.eyeSize,2,0,-2),
    mouthHeight:pick(a.mouthHeight,2,0,-2),glassesSize:pick(a.glassesSize,2,0,-2),
    spacing:pick(a.eyeSpacing,2,0,-2),height:pick(a.eyeHeight,2,0,-2),
    eyewear:a.eyewear==='sun'||a.eyewear==='square'||a.eyewear==='round'?a.eyewear:
      a.eyewear==='none'||a.accessory!=='glasses'?'none':'round',
    headwear:a.headwear==='beanie'||a.headwear==='band'||a.headwear==='cap'?a.headwear:
      a.headwear==='none'?'none':a.accessory==='cap'?'cap':a.accessory==='headband'?'band':'none',
  };
}

export const lipColors=['#2a2232','#9c4750','#c4524b','#784052'];
export const shadows=['','#b96b67','#8162a2','#358486'];
// Apply only below the temples. The glasses, hairline and hat keep their anchors.
export function jawScale(a:ReturnType<typeof portrait>){
  const [w,h,p,c]=[[1,1,0,0],[.94,.97,-.12,.045],[1.04,.92,.12,.024],[.95,1.11,.08,-.02]][a.faceCut];
  return {wide:w+a.faceWidth*.035,long:h+a.faceLength*.052,point:p+a.chin*.056,round:c+a.cheek*.029};
}
export function headScale(form:number){
  return [[1,1,1],[1.082,.956,1.015],[.94,1.065,1],[.91,.95,.96]][form];
}
export function eyeScale(a:ReturnType<typeof portrait>){
  return {x:1+a.eyeSize*.075,y:(1+a.eyeSize*.075)*(1+a.eyeAspect*.095),angle:a.eyeTilt*7,
    iris:.91+.08*a.irisSize};
}

// Allow low brows on small eyes, but reserve room for the highest active lid
// or lash. Compute this once per appearance, independent of blink phase.
export function browLift(a:ReturnType<typeof portrait>){
  const size=eyeScale(a);
  const upper=a.eyes===0?.026:a.eyes===3?.017:a.eyeCut===2?.027:a.eyeCut===1?.033:.038;
  const lid=a.lid?.013+.004*a.lidOffset:0;
  const lashes=a.upperLash>=3?.014:a.upperLash===2?.010:0;
  const top=(upper+(a.eyes===3?0:Math.max(lid,lashes,a.eyeShadow?.009:0)))*size.y;
  const height=[.057,.067,.063,.065][a.brows]+.005*a.browCurve;
  const clearance=top+.011+.002*Math.abs(a.eyeTilt)+.001*a.browWeight-height+.0015*a.height;
  return Math.max(a.browHeight*.006,clearance);
}
