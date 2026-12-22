export {readCasualAvatar} from '../utils/avatarPreferences';
import {useState} from 'react';
import {Flag,Glasses,ScanFace,Shirt,Scissors,Smile,RotateCcw} from 'lucide-react';
import type {FanAvatar} from '../types';
import {applyFavoriteTeam,type FavoriteTeam} from '../utils/favoriteTeams';
import {avatarDefaults,hairColors,skinTones} from '../utils/avatarTones';
import {cuts,defaultCut,glasses,hats,palettes,preferredNickname,wearPatch,worn,type AvatarPatch} from '../utils/avatarPreferences';
import {AvatarPreview} from './AvatarPreview';
import './AvatarSettings.css';

const sections=[
  ['face','面容',ScanFace],['features','五官',Smile],['hair','发型',Scissors],
  ['accessories','配饰',Glasses],['outfit','服装',Shirt],
] as const;
type Part=typeof sections[number][0];
const faceShapes=['圆脸','方圆','瓜子脸','鹅蛋'];
const outlines=[
  'M16 3C33 3 33 29 16 29S-1 3 16 3Z',
  'M16 4Q28 4 28 13V19Q28 28 18 28H14Q4 28 4 19V13Q4 4 16 4Z',
  'M16 3C27 3 32 15 23 24Q16 33 9 24C0 15 5 3 16 3Z',
  'M16 2C32 2 28 30 16 30S0 2 16 2Z',
];
const swatches={
  skinTone:['瓷白','暖杏','蜜桃','小麦','琥珀','深棕'],
  hairColor:['墨黑','栗棕','赤茶','蜂蜜金','雾蓝','蔷薇粉'],
  jacketColor:['红','蓝','绿','橙','紫','粉'],
  glowstickColor:['青','紫','黄','绿','粉'],
};

function Choices({label,items,value,change,shape=false}:{
  label:string;items:string[];value:number;change:(index:number)=>void;shape?:boolean;
}){
  return <fieldset className="av-set"><legend>{label}</legend>
    <div className={'av-choices'+(shape?' av-faces':'')}>
      {items.map((name,i)=><button key={name} type="button" aria-pressed={value===i} onClick={()=>change(i)}>
        {shape&&<svg width="31" height="31" viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.45">
          <path d={outlines[i]}/><path d="M11 15v2M21 15v2M14 21q2 1.8 4 0" strokeLinecap="round"/>
        </svg>}{name}
      </button>)}
    </div>
  </fieldset>;
}
function Colors({field,label,colors,value,change}:{
  field:keyof typeof swatches;label:string;colors:string[];value:number;change:(index:number)=>void;
}){
  const names=swatches[field];
  return <fieldset className="av-set"><legend>{label}<span>{names[value]}</span></legend>
    <div className="av-swatches">{colors.map((color,i)=><button type="button" key={color}
      aria-label={label+' · '+names[i]} title={names[i]} aria-pressed={value===i} onClick={()=>change(i)}
      style={{backgroundColor:color}}/>)}</div>
  </fieldset>;
}

function Adjustment({label,value,change}:{label:string;value:number;change:(n:number)=>void}){
  return <label className="av-adjust"><span>{label}</span>
    <input type="range" min={-2} max={2} step={1} value={value} aria-label={label}
      onChange={event=>change(event.currentTarget.valueAsNumber)}/>
    <output>{value>0?'+'+value:value===0?'默认':value}</output>
  </label>;
}

export function AvatarSettings({avatar,team,onSelectTeam,onAvatar,identity,seat,printName}: {
  avatar: FanAvatar;
  team?: FavoriteTeam;
  identity?:string;seat?:number;printName?:string;
  onAvatar: (patch:AvatarPatch) => void;
  onSelectTeam: () => void;
}) {
  const [part,setPart]=useState<Part>('face');
  const name=identity||preferredNickname();
  const dressed=applyFavoriteTeam(avatar,team);
  const base=avatarDefaults(avatar.hairStyle);
  const gear=worn(avatar);
  const eyeOptions=Object.keys(glasses) as (keyof typeof glasses)[];
  const headOptions=Object.keys(hats) as (keyof typeof hats)[];
  function cut(hairStyle:number,resetColor=false){
    // Legacy faces follow the hairstyle. Pin their features on the first
    // haircut so a new fringe never changes eye shape or skin tone.
    onAvatar({hairStyle,faceShape:avatar.faceShape??base.faceShape,skinTone:avatar.skinTone??base.skinTone,
      hairColor:resetColor?undefined:avatar.hairColor??base.hairColor,eyes:avatar.eyes??base.eyes,
      brows:avatar.brows??base.brows,mouth:avatar.mouth??base.mouth});
  }
  const reset=()=>{
    switch(part){
      case 'face':return onAvatar({faceShape:undefined,skinTone:undefined,eyeHeight:undefined,eyeSpacing:undefined});
      case 'features':return onAvatar({eyes:undefined,brows:undefined,mouth:undefined});
      case 'hair':return cut(defaultCut(name),true);
      case 'accessories':return onAvatar(wearPatch({eyewear:'none',headwear:team?gear.headwear:'none'}));
      case 'outfit':return onAvatar({jacketColor:'#3b82f6',glowstickColor:'#22d3ee'});
    }
  };
  return <section className="ss-avatar" aria-label="人物编辑">
    <div className="av-team">
      <span>{team?<img src={team.logoUrl} alt="" width={22} height={22}/>:<Flag size={16} aria-hidden="true"/>}
        <strong>{team?.name??'未设置主队'}</strong>
      </span>
      <button type="button" className="ss-button" aria-haspopup="dialog" onClick={onSelectTeam}>
        {team?'更换主队':'选择主队'}
      </button>
    </div>
    <div role="group" aria-label="编辑项目" className="av-nav">
      {sections.map(([key,title,Icon])=><button key={key} type="button" aria-pressed={part===key}
        data-part={key} onClick={()=>setPart(key)}><Icon size={15} aria-hidden="true"/>{title}</button>)}
    </div>
    <div className="av-studio">
      <AvatarPreview avatar={dressed} identity={name} seat={seat} printName={printName} portrait={part!=='outfit'}/>
      <div className="av-tools">
        {part==='face'&&<>
          <Choices label="脸型" items={faceShapes} value={avatar.faceShape??base.faceShape} shape change={faceShape=>onAvatar({faceShape})}/>
          <Colors field="skinTone" label="肤色" colors={skinTones} value={avatar.skinTone??base.skinTone} change={skinTone=>onAvatar({skinTone})}/>
          <div>
            <Adjustment label="眼距" value={avatar.eyeSpacing??0} change={eyeSpacing=>onAvatar({eyeSpacing})}/>
            <Adjustment label="眼睛高度" value={avatar.eyeHeight??0} change={eyeHeight=>onAvatar({eyeHeight})}/>
          </div>
        </>}
        {part==='features'&&<>
          <Choices label="眼睛" items={['豆豆眼','大眼','睫毛','笑眼']} value={avatar.eyes??base.eyes} change={eyes=>onAvatar({eyes})}/>
          <Choices label="眉形" items={['平眉','弯眉','细眉','剑眉']} value={avatar.brows??base.brows} change={brows=>onAvatar({brows})}/>
          <Choices label="嘴型" items={['浅笑','开心','平嘴','猫嘴']} value={avatar.mouth??base.mouth} change={mouth=>onAvatar({mouth})}/>
        </>}
        {part==='hair'&&<>
          <Choices label="发型" items={cuts} value={avatar.hairStyle} change={cut}/>
          <Colors field="hairColor" label="发色" colors={hairColors} value={avatar.hairColor??base.hairColor} change={hairColor=>onAvatar({hairColor})}/>
          {(team||gear.headwear!=='none')&&<p>头饰可能遮住部分发型，转到侧面或背面可查看更多细节。</p>}
        </>}
        {part==='accessories'&&<>
          <Choices label="眼镜" items={Object.values(glasses)} value={eyeOptions.indexOf(gear.eyewear)}
            change={i=>onAvatar(wearPatch({...gear,eyewear:eyeOptions[i]}))}/>
          {team?<p>已佩戴 {team.name} 主队帽。取消主队后会恢复个人头饰。</p>:
            <Choices label="头饰" items={Object.values(hats)} value={headOptions.indexOf(gear.headwear)}
              change={i=>onAvatar(wearPatch({...gear,headwear:headOptions[i]}))}/>}
        </>}
        {part==='outfit'&&<>
          {team?<p>队服、帽徽与应援棒已跟随主队。取消主队后会恢复个人配色。</p>:
            (['jacketColor','glowstickColor'] as const).map(field=>
              <Colors key={field} field={field} label={field==='jacketColor'?'队服配色':'应援棒颜色'}
                colors={palettes[field]} value={palettes[field].indexOf(avatar[field])} change={i=>onAvatar({[field]:palettes[field][i]})}/>)}
        </>}
        {(!team||part!=='outfit')&&<button type="button" className="av-restore" onClick={reset}>
          <RotateCcw size={12}/>恢复{sections.find(([id])=>id===part)?.[1]}默认设置
        </button>}
      </div>
    </div>
  </section>;
}
