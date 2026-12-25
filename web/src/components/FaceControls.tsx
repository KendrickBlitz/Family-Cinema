import {useRef,useState} from 'react';
import {RotateCcw} from 'lucide-react';
import type {FanAvatar} from '../types';
import {browLift,irisColors,lipColors,portrait,shadows} from '../utils/avatarTones';
import type {AvatarPatch} from '../utils/avatarPreferences';

export const contours=['headForm','faceCut','faceShape','skinTone','faceWidth','faceLength','chin','cheek'] as const;
const areas={
  眼睛:['eyes','eyeCut','eyeSize','eyeHeight','eyeSpacing','eyeAspect','eyeTilt','irisColor','irisSize','shine','irisShade',
    'upperLash','lowerLash','lid','lidOffset','eyeShadow'],
  眉毛:['brows','browWeight','browWidth','browTilt','browHeight','browCurve'],
  鼻子:['nose','noseSize'],
  嘴巴:['mouth','mouthWidth','mouthHeight','lipColor'],
  妆容:['blush','freckles','beautyMark'],
} as const;
type Area=keyof typeof areas;
type Feature=typeof areas[Area][number];
export const features=Object.values(areas).flat();
export const defaults=(keys:readonly (keyof AvatarPatch)[]):AvatarPatch=>Object.fromEntries(keys.map(k=>[k,undefined]));
const eyes=['眼型','瞳孔','眼周'];
const icons={
  eyes:['M14 14a2 3 0 1 0 4 0a2 3 0 1 0-4 0','M6 18C6 3 26 3 26 18M13 14a3 4 0 1 0 6 0a3 4 0 1 0-6 0',
    'M5 18C5 4 24 4 24 18M22 11l5-4M12 14a3 4 0 1 0 6 0a3 4 0 1 0-6 0','M6 18Q16 4 26 18',
    'M9 14a7 7 0 1 0 14 0a7 7 0 1 0-14 0M14 14a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
    'M5 14Q16 2 27 14Q16 24 5 14ZM13 14a3 3 0 1 0 6 0a3 3 0 1 0-6 0'],
  brows:['M5 14H27','M5 16Q16 7 27 14','M5 14Q16 10 27 15','M5 18L22 10L27 11'],
  nose:['M16 10L13 18H17','M14 16a2 2 0 1 0 4 0a2 2 0 1 0-4 0','M17 8L13 17Q14 20 20 17','M10 20L22 8'],
  mouth:['M5 12Q16 21 27 12','M5 10Q16 26 27 10','M7 14H25','M5 12Q10 18 16 13Q22 18 27 12'],
  upperLash:['','M23 12L27 8','M23 12L27 8M19 9L22 5','M23 12L27 8M19 9L22 5M15 9L16 5'],
  lowerLash:['','M22 18L25 21','M22 18L25 21M18 19L19 23','M22 18L25 21M18 19L19 23M14 19V22'],
  lid:['','M9 9Q16 5 23 9','M8 10Q16 0 24 10'],
};
const tunes={
  glassesSize:'镜框大小',faceWidth:'脸宽',faceLength:'脸长',chin:'下巴宽度',cheek:'脸颊饱满',eyeSize:'眼睛大小',eyeHeight:'眼睛高度',
  eyeSpacing:'眼距',eyeAspect:'眼睛纵横比',eyeTilt:'眼尾倾角',irisSize:'虹膜大小',lidOffset:'眼皮高度',
  browWeight:'眉毛粗细',browWidth:'眉毛长度',browHeight:'眉毛高度',browTilt:'眉尾角度',browCurve:'眉弓弧度',
  noseSize:'鼻子大小',mouthWidth:'嘴巴宽度',mouthHeight:'嘴巴高度',
};
type Props={avatar:FanAvatar;onAvatar:(patch:AvatarPatch)=>void;preview:(patch?:AvatarPatch)=>void};
type Tune=keyof typeof tunes;

export function FaceSliders({avatar,onAvatar,preview,items}:Props&{items:Tune[]}){
  const held=useRef<number|null>(null);
  function finish(pointer:number,patch?:AvatarPatch){
    if(held.current!==pointer)return;
    held.current=null;preview();
    if(patch)onAvatar(patch);
  }
  return <div className="av-tunes">{items.map(key=>{
    const value=avatar[key]??0;
    return <label key={key} className="av-adjust"><span>{tunes[key]}</span>
      <input type="range" aria-label={tunes[key]} min={-2} max={2} step={1} value={value}
        onPointerDown={e=>{
          if(e.isPrimary&&e.button===0){held.current=e.pointerId;e.currentTarget.setPointerCapture(e.pointerId)}
        }}
        onPointerUp={e=>finish(e.pointerId,{[key]:e.currentTarget.valueAsNumber})}
        onLostPointerCapture={e=>finish(e.pointerId)} onPointerCancel={e=>finish(e.pointerId)}
        onChange={e=>(held.current===null?onAvatar:preview)({[key]:e.currentTarget.valueAsNumber})}/>
      <output>{value>0?'+'+value:value===0?'默认':value}</output>
    </label>;
  })}</div>;
}

export function FaceControls(props:Props){
  const {avatar,onAvatar}=props;
  const a=portrait(avatar);
  const [area,setArea]=useState<Area>('眼睛'),[eye,setEye]=useState('眼型');
  function row<T extends string>(options:T[],selected:T,choose:(v:T)=>void,label:string){
    return <div className="av-choices av-parts" role="group" aria-label={label}>
      {options.map(item=><button key={item} type="button" aria-pressed={selected===item} onClick={()=>choose(item)}>{item}</button>)}
    </div>;
  }
  function choices(key:Exclude<Feature,Tune|'eyeCut'>,label:string,names:string[],colors?:string[]){
    const paths=icons[key as keyof typeof icons];
    const current=key==='eyes'&&a.eyeCut?3+a.eyeCut:a[key];
    return <fieldset className="av-set"><legend>{label}<span>{names[current]}</span></legend>
      <div className={colors?'av-swatches':'av-choices'+(paths?' av-glyphs':'')}>
        {names.map((name,i)=><button key={name} type="button" aria-label={label+' · '+name} title={name}
          aria-pressed={i===current} style={colors?{backgroundColor:colors[i]||'#343b46'}:undefined}
          onClick={()=>onAvatar(key==='eyes'?{eyes:i>3?1:i,eyeCut:i>3?i-3:undefined}:{[key]:i})}>
          {paths&&<svg width="30" height="23" viewBox="0 0 32 26" fill="none" stroke="currentColor"
            strokeWidth={key==='brows'&&i===2?1.3:2.3} strokeLinecap="round" aria-hidden="true">
            {(key==='upperLash'||key==='lowerLash'||key==='lid')&&<path d="M7 17Q16 3 25 17Q16 22 7 17" opacity=".46"/>}
            <path d={paths[i]}/>
          </svg>}
          {!colors?name:!colors[i]?'∕':null}
        </button>)}
      </div>
    </fieldset>;
  }
  const tune=(...items:Tune[])=><FaceSliders {...props} items={items}/>;
  return <>
    {row(Object.keys(areas) as Area[],area,setArea,'五官部位')}
    {area==='眼睛'&&<>
      {row(eyes,eye,setEye,'眼睛细节')}
      {eye==='眼型'&&<>
        {choices('eyes','眼型',['豆豆眼','大眼','睫毛','笑眼','圆瞳','杏眼'])}
        {tune('eyeSize','eyeSpacing','eyeHeight','eyeAspect','eyeTilt')}
      </>}
      {eye!=='眼型'&&a.eyes===3&&<p>笑眼会保留瞳孔和眼周设置。切换到睁眼眼型即可查看。</p>}
      {eye==='瞳孔'&&a.eyes!==3&&<>
        {choices('irisColor','瞳色',['茶棕','墨灰','天蓝','青绿','紫晶','琥珀'],irisColors)}
        {tune('irisSize')}
        {choices('irisShade','虹膜渐变',['纯色','柔光','深邃'])}
        {choices('shine','高光',['双点','单点','星芒','无'])}
      </>}
      {eye==='眼周'&&a.eyes!==3&&<>
        {choices('upperLash','上睫毛',['无','一束','两束','三束'])}
        {choices('lowerLash','下睫毛',['无','一束','两束','三束'])}
        {choices('lid','眼皮',['无','浅弧','深弧'])}
        {a.lid>0&&tune('lidOffset')}
        {choices('eyeShadow','眼影',['无','豆沙','烟紫','湖青'],shadows)}
      </>}
    </>}
    {area==='眉毛'&&<>
      {choices('brows','眉形',['平眉','弯眉','细眉','剑眉'])}
      {tune('browHeight','browWidth','browWeight','browTilt','browCurve')}
      {browLift(a)>a.browHeight*.006+.0001&&<p>已为眼皮和睫毛留出间距。调低眼睛高度或缩小眼型，可让眉毛更靠下。</p>}
    </>}
    {area==='鼻子'&&<>
      {choices('nose','鼻型',['小尖鼻','圆鼻','弯鼻','隐藏'])}
      {a.nose!==3&&tune('noseSize')}
    </>}
    {area==='嘴巴'&&<>
      {choices('mouth','嘴型',['浅笑','开心','平嘴','猫嘴'])}
      {tune('mouthWidth','mouthHeight')}
      {choices('lipColor','唇色',['深墨','豆沙','珊瑚','栗棕'],lipColors)}
    </>}
    {area==='妆容'&&<>
      {choices('blush','腮红',['无','轻透','暖桃','玫瑰'])}
      {choices('freckles','雀斑',['无','点点','散落'])}
      {choices('beautyMark','美人痣',['无','左脸','右脸'])}
    </>}
    {area==='眼睛'&&eye!=='眼型'&&a.eyes!==3&&<button type="button" className="av-restore"
      onClick={()=>onAvatar(defaults(eye==='眼周'?['upperLash','lowerLash','lid','lidOffset','eyeShadow']:['irisColor','irisSize','irisShade','shine']))}>
      <RotateCcw size={12}/>仅恢复{eye}
    </button>}
    <button type="button" className="av-restore" onClick={()=>onAvatar(defaults(areas[area]))}>
      <RotateCcw size={12}/>恢复{area}默认设置
    </button>
  </>;
}
