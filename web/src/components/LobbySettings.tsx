export {readCasualAvatar} from '../utils/avatarPreferences';
import {type MutableRefObject,useState} from 'react';
import {AvatarArchive,type ArchiveSession} from './AvatarArchive';
import {FaceControls,FaceSliders,defaults,contours,features} from './FaceControls';
import {FacePaintStudio,type PaintDraft} from './FacePaintStudio';
import {Archive,ChevronLeft,Paintbrush,Flag,Glasses,ScanFace,Shirt,Scissors,Smile,RotateCcw} from 'lucide-react';
import type {FanAvatar} from '../types';
import {teamLabel,applyFavoriteTeam,type FavoriteTeam} from '../utils/favoriteTeams';
import {avatarDefaults,hairColors,skinTones} from '../utils/avatarTones';
import {cuts,cutOrder,defaultCut,glasses,hats,palettes,preferredNickname,wearPatch,worn,type AvatarPatch} from '../utils/avatarPreferences';
import {AvatarEditBar} from './AvatarEditBar';
import {differences,facePresets,moveEdit,recordEdit,startEdits,type Edits} from '../utils/avatarEdits';
import {AvatarPreview} from './AvatarPreview';
import './AvatarSettings.css';

const sections=[
  ['face','面容',ScanFace],['features','五官',Smile],['hair','发须',Scissors],
  ['accessories','配饰',Glasses],['outfit','服装',Shirt],['doodle','涂鸦',Paintbrush],
] as const;
type Part=typeof sections[number][0];
const faceShapes=['圆脸','方圆','瓜子脸','鹅蛋','心形','团子','长方'];
const outlines=[
  'M16 3C33 3 33 29 16 29S-1 3 16 3Z',
  'M16 4Q28 4 28 13V19Q28 28 18 28H14Q4 28 4 19V13Q4 4 16 4Z',
  'M16 3C27 3 32 15 23 24Q16 33 9 24C0 15 5 3 16 3Z',
  'M16 2C32 2 28 30 16 30S0 2 16 2Z',
  'M16 4C34 4 30 23 16 29C2 23 -2 4 16 4Z',
  'M16 6C33 6 34 27 16 27S-1 6 16 6Z',
  'M16 2Q27 2 27 12V22Q26 30 16 30T5 22V12Q5 2 16 2Z',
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

export function AvatarSettings({avatar,team,onSelectTeam,onAvatar:publish,identity,seat,printName,memory,session}: {
  session:ArchiveSession;
  memory:MutableRefObject<PaintDraft|undefined>;
  avatar: FanAvatar;
  team?: FavoriteTeam;
  identity?:string;seat?:number;printName?:string;
  onAvatar: (patch:AvatarPatch) => void;
  onSelectTeam: () => void;
}) {
  const [library,setLibrary]=useState(false);
  const [part,setPart]=useState<Part>('face');
  const name=identity||preferredNickname();
  const owner=JSON.stringify([session.origin,session.viewer,session.cached,session.sessionId]);
  const [transient,setTransient]=useState<{source:FanAvatar;patch:AvatarPatch}>();
  const [history,setHistory]=useState(()=>startEdits(avatar));
  const [selected,setSelected]=useState<number>();
  const [comparing,compare]=useState(false);
  const preset=(part==='face'||part==='features')&&selected!==undefined?facePresets[part][selected]:undefined;
  function choose(index?:number){
    setTransient(undefined);compare(false);setSelected(index);
  }
  function preview(patch?:AvatarPatch){
    choose();setTransient(patch?{source:avatar,patch}:undefined);
  }
  // Explicit account reloads, applied drawings and archive loads start a
  // new baseline. A normal save acknowledgement never resets local undo.
  const current=history.steps[history.index];
  if(current!==avatar&&Object.keys(differences(current,avatar)).length){
    setHistory(startEdits(avatar));choose();
  }
  function commit(next:Edits){
    choose();
    if(history===next)return;
    setHistory(next);
    publish(differences(current,next.steps[next.index]));
  }
  const onAvatar=(patch:AvatarPatch)=>commit(recordEdit(history,patch));
  const move=(delta:-1|1)=>commit(moveEdit(history,delta));
  function replace(patch:AvatarPatch){
    choose();setHistory(startEdits({...avatar,...patch}));publish(patch);
  }
  const visible=transient?.source===avatar?{...avatar,...transient.patch}:avatar;
  const model=comparing?(preset?avatar:history.original):preset?{...avatar,...preset.patch}:visible;
  const dressed=applyFavoriteTeam(model,team);
  const base=avatarDefaults(avatar.hairStyle);
  const gear=worn(avatar);
  const eyeOptions=Object.keys(glasses) as (keyof typeof glasses)[];
  const headOptions=Object.keys(hats) as (keyof typeof hats)[];
  function cut(hairStyle:number,resetColor=false){
    // Legacy faces follow the hairstyle. Pin their features on the first
    // haircut so a new fringe never changes eye shape or skin tone.
    onAvatar({hairStyle,faceShape:avatar.faceShape??base.faceShape,skinTone:avatar.skinTone??base.skinTone,
      ...(resetColor?{beard:undefined}:{}),hairColor:resetColor?undefined:avatar.hairColor??base.hairColor,eyes:avatar.eyes??base.eyes,
      brows:avatar.brows??base.brows,mouth:avatar.mouth??base.mouth});
  }
  const reset=()=>{
    switch(part){
      case 'face':return onAvatar(defaults(contours));
      case 'features':return onAvatar(defaults(features));
      case 'hair':return cut(defaultCut(name),true);
      case 'accessories':return onAvatar({...wearPatch({eyewear:'none',headwear:'none'}),glassesSize:undefined});
      case 'outfit':return onAvatar({jacketColor:'#3b82f6',glowstickColor:'#22d3ee'});
    }
  };
  return <section className="ss-avatar" aria-label="人物编辑">
    <div className="av-team">
      <span>{team?<img src={team.logoUrl} alt="" width={22} height={22}/>:<Flag size={16} aria-hidden="true"/>}
        <strong>{team?teamLabel(team):'未设置主队'}</strong>
      </span>
      <button type="button" className="ss-button" aria-expanded={library} data-wardrobe
        onClick={e=>{
          const target=e.currentTarget.parentElement;
          preview();setLibrary(!library);
          requestAnimationFrame(()=>target?.scrollIntoView({block:'start'}));
        }}>{library?<ChevronLeft size={15}/>:<Archive size={15}/>}{library?'返回编辑':'造型存档'}</button>
      <button type="button" className="ss-button" aria-haspopup="dialog" onClick={onSelectTeam}>
        {team?'更换主队':'选择主队'}
      </button>
    </div>
    {library?<AvatarArchive key={owner}
      avatar={avatar} identity={name} onAvatar={replace} session={{...session,reload:async()=>{
        const ok=await session.reload();
        if(ok)setHistory(startEdits(avatar));
        return ok;
      }}}
      paintPending={!!memory.current&&memory.current.history[memory.current.index]!==memory.current.saved}/>:<>
    <div role="group" aria-label="编辑项目" className="av-nav">
      {sections.map(([key,title,Icon])=><button key={key} type="button" aria-pressed={part===key}
        data-part={key} onClick={e=>{
          const nav=e.currentTarget.parentElement;
          preview();setPart(key);
          if(key==='doodle')requestAnimationFrame(()=>nav?.scrollIntoView({block:'start'}));
        }}><Icon size={15} aria-hidden="true"/>{title}</button>)}
    </div>
    <div className="av-studio">
      {part==='doodle'?<FacePaintStudio memory={memory} key={JSON.stringify([owner,name,avatar.doodle,avatar.art])} avatar={dressed}
        identity={name} seat={seat} printName={printName} onAvatar={replace}/>:<>
      <div className="av-inspect">
        <AvatarPreview avatar={dressed} identity={name} seat={seat} printName={printName} portrait={part!=='outfit'}/>
        <AvatarEditBar part={part} undo={history.index>0} redo={history.index<history.steps.length-1}
          changed={!!Object.keys(differences(history.original,avatar)).length} comparing={comparing} compare={compare}
          selected={selected} choose={choose} move={move} apply={()=>{if(preset)onAvatar(preset.patch)}}/>
      </div>
      <div className="av-tools">
        {part==='face'&&<>
          <Choices label="头型" items={['标准','宽圆','修长','小巧']} value={avatar.headForm??0} change={headForm=>onAvatar({headForm})}/>
          <Choices label="脸型" items={faceShapes} value={avatar.faceCut?3+avatar.faceCut:avatar.faceShape??base.faceShape}
            shape change={i=>onAvatar({faceShape:i<4?i:[2,0,1][i-4],faceCut:i<4?undefined:i-3})}/>
          <Colors field="skinTone" label="肤色" colors={skinTones} value={avatar.skinTone??base.skinTone} change={skinTone=>onAvatar({skinTone})}/>
          <FaceSliders avatar={visible} preview={preview} onAvatar={onAvatar} items={['faceWidth','faceLength','chin','cheek']}/>
        </>}
        {part==='features'&&<FaceControls avatar={visible} preview={preview} onAvatar={onAvatar}/>}
        {part==='hair'&&<>
          <Choices label="发型" items={cutOrder.map(id=>cuts[id])} value={cutOrder.indexOf(avatar.hairStyle)} change={i=>cut(cutOrder[i])}/>
          <Colors field="hairColor" label="发色" colors={hairColors} value={avatar.hairColor??base.hairColor} change={hairColor=>onAvatar({hairColor})}/>
          <Choices label="胡须" items={['无','唇须','山羊胡','短络腮']} value={avatar.beard??0} change={beard=>onAvatar({beard})}/>
          {gear.headwear!=='none'&&<p>头饰会暂时遮住前发和装饰。摘下后会恢复手绘刘海。</p>}
        </>}
        {part==='accessories'&&<>
          <Choices label="眼镜" items={Object.values(glasses)} value={eyeOptions.indexOf(gear.eyewear)}
            change={i=>onAvatar(wearPatch({...gear,eyewear:eyeOptions[i]}))}/>
          {gear.eyewear!=='none'&&<FaceSliders avatar={visible} preview={preview} onAvatar={onAvatar} items={['glassesSize']}/>}
          <Choices label="头饰" items={headOptions.map(key=>team&&key==='cap'?'主队帽':hats[key])} value={headOptions.indexOf(gear.headwear)}
            change={i=>onAvatar(wearPatch({...gear,headwear:headOptions[i]}))}/>
        </>}
        {part==='outfit'&&<>
          {team?<p>队服与应援棒已跟随主队。取消主队后会恢复个人配色。</p>:
            (['jacketColor','glowstickColor'] as const).map(field=>
              <Colors key={field} field={field} label={field==='jacketColor'?'队服配色':'应援棒颜色'}
                colors={palettes[field]} value={palettes[field].indexOf(avatar[field])} change={i=>onAvatar({[field]:palettes[field][i]})}/>)}
        </>}
        {(!team||part!=='outfit')&&<button type="button" className="av-restore" onClick={reset}>
          <RotateCcw size={12}/>恢复{sections.find(([id])=>id===part)?.[1]}默认设置
        </button>}
      </div>
      </>}
    </div>
    </>}
  </section>;
}
