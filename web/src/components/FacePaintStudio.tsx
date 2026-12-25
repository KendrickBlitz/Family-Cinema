import {useRef,useState,type PointerEvent,type MutableRefObject} from 'react';
import {Check,Redo2,Trash2,Undo2,Brush,PaintBucket,Eraser,Pipette,Move,Hand,FlipHorizontal2,
  ZoomIn,ZoomOut,RotateCcw,RotateCw,Plus,Minus,Focus,Eye,EyeOff,Axis3D} from 'lucide-react';
import type {FanAvatar} from '../types';
import {portrait,headScale,hairColors} from '../utils/avatarTones';
import {validArt,type AvatarPatch} from '../utils/avatarPreferences';
import {curve,widths,decodeArt,encodeArt,layers,simplify,transformStroke,type Point,type Stroke} from '../utils/facePaint';
import {AvatarPreview} from './AvatarPreview';
import {Face} from './FriendPortrait';
import {ClassicPaint} from './ClassicPaint';

export type PaintDraft={identity:string;saved:string;history:string[];index:number;layer:number};
type Props={avatar:FanAvatar;identity:string;seat?:number;printName?:string;onAvatar:(patch:AvatarPatch)=>void;
  memory:MutableRefObject<PaintDraft|undefined>};
const tools=['画笔','填色','整笔擦除','吸管','选取移动','平移画布'] as const;
const icons=[Brush,PaintBucket,Eraser,Pipette,Move,Hand];
const hints=['底妆位于五官下方','眼妆随眨眼收合','勾勒发束，选填色点按轮廓内部','阴影和高光只落在手绘前发上','装饰覆盖发束，随头部转动'];
const clamp=(v:number,limit=255)=>Math.min(limit,Math.max(0,v));
type Gesture={id:number;start:Point;points:Point[];selection:number;offset:Point};
const empty:Point=[0,0];

export function FacePaintStudio(props:Props){
  const {avatar,identity,seat,printName,onAvatar,memory}=props;
  const saved=validArt(avatar.art)?avatar.art:'';
  const [state,setState]=useState<PaintDraft>(()=>{
    const d=memory.current;
    return d&&d.identity===identity&&d.saved===saved?d:{identity,saved,history:[saved],index:0,layer:0};
  });
  const {history,index,layer}=state,draft=history[index],pending=draft!==saved;
  const [classic,setClassic]=useState(false);
  const [tool,setTool]=useState(0),[nib,setNib]=useState(1),[alpha,setAlpha]=useState(4);
  const [color,setColor]=useState('#f4808c'),[notice,setNotice]=useState('');
  const [mirror,setMirror]=useState(false),[axis,setAxis]=useState(true),[visible,setVisible]=useState(true);
  const [scale,zoom]=useState(1),[offset,pan]=useState<Point>(empty);
  const [selected,select]=useState(-1),[live,show]=useState<Stroke[]>();
  const gesture=useRef<Gesture|null>(null);
  const a=portrait(avatar),[wide,tall]=headScale(a.headForm);
  const palette=[hairColors[a.color],'#352638','#fff4dc','#f4808c','#ffc165','#76dec4','#7198ef','#b7a0ff'];
  const strokes=decodeArt(draft),active=strokes.filter(s=>s.layer===layer);
  const hasHair=strokes.some(s=>s.layer===2);
  const filtered=(data:Stroke[])=>visible?data:data.filter(s=>s.layer!==layer);
  const value=encodeArt(filtered(strokes))||undefined;
  const covered=a.headwear!=='none'&&layer>=2;
  const view={...avatar,art:value,...(covered?{headwear:'none' as const}:{})};
  function store(next:PaintDraft){
    memory.current=next;setState(next);setNotice('');select(-1);show(undefined);
  }
  function commit(data:Stroke[],pick=-1){
    const encoded=encodeArt(data);
    if(encoded&&!validArt(encoded)){setNotice('画板已满，请删除部分笔迹再试');return}
    if(encoded===draft)return;
    const items=[...history.slice(0,index+1),encoded].slice(-41);
    store({...state,history:items,index:items.length-1});select(pick);
  }
  function area(i:number){
    if(gesture.current)return;
    store({...state,layer:i});setVisible(true);setTool(0);
    if(i===2)setColor(hairColors[a.color]);
    if(i===3){setColor('#fff4dc');setAlpha(2)}
    else setAlpha(4);
  }
  function undo(direction:number){
    const target=index+direction;
    if(!gesture.current&&target>=0&&target<history.length)store({...state,index:target});
  }
  function adjust(factor:number,radians:number){
    const updated=strokes.map((s,i)=>i===selected?transformStroke(s,0,0,factor,radians):s);
    commit(updated,selected);
  }
  function point(e:PointerEvent<HTMLDivElement>):Point{
    const r=e.currentTarget.getBoundingClientRect();
    return [((e.clientX-r.left)/r.width-.5)*256/(scale*wide)+128-offset[0],
      ((e.clientY-r.top)/r.height-.5)*256/(scale*tall)+128-offset[1]];
  }
  function hit([x,y]:Point){
    const ctx=document.createElement('canvas').getContext('2d');
    if(!ctx)return -1;
    for(let l=tool===3?4:layer;l>=(tool===3?0:layer);l--){
      for(let i=strokes.length-1;i>=0;i--){
        const s=strokes[i];
        if(s.layer!==l)continue;
        const path=new Path2D(curve(s));
        ctx.lineCap=ctx.lineJoin='round';
        ctx.lineWidth=widths[s.nib]+5/scale;
        if(ctx.isPointInStroke(path,x,y)||((tool===1||s.fill)&&ctx.isPointInPath(path,x,y)))return i;
      }
    }
    return -1;
  }
  function start(e:PointerEvent<HTMLDivElement>){
    if(gesture.current||e.button!==0||!e.isPrimary)return;
    setNotice('');
    if(!visible&&tool!==5){setNotice('请先显示当前图层');return}
    if(layer===3&&!hasHair&&tool<2){setNotice('请先在「前发」层画出发束');return}
    const p=point(e);
    if(tool<=1&&(layer===0&&Math.hypot(p[0]-128,p[1]-128)>70||
      layer===1&&(p[0]<64||p[0]>192||p[1]<94||p[1]>163))){
      setNotice('请从虚线范围内起笔');return;
    }
    const pick=tool>0&&tool<5?hit(p):-1;
    const target=strokes[pick];
    if(tool===3){
      if(target){setColor(target.color);setAlpha(target.opacity);setTool(0)}
      else setNotice('请点按已有笔迹取色');
      return;
    }
    if(tool===2){if(target)commit(strokes.filter((_,i)=>i!==pick));return}
    if(tool===4){select(pick);if(!target)return}
    const g={id:e.pointerId,start:p,points:[p],selection:pick,offset};
    gesture.current=g;e.currentTarget.setPointerCapture(e.pointerId);
    if(tool===0)show(sketch(g));
  }
  function sketch(g:Gesture):Stroke[]{
    const p=g.points.at(-1)!;
    if(tool===4)return strokes.map((s,i)=>i===g.selection?
      transformStroke(s,p[0]-g.start[0],p[1]-g.start[1]):s);
    if(tool===1&&g.points.length<3){
      const target=strokes[g.selection];
      if(!target||target.points.length<3)return strokes;
      const fill={...target,color,opacity:alpha,fill:true};
      const result=strokes.slice();
      if(target.fill)result[g.selection]=fill;
      else result.splice(g.selection,0,fill);
      return result;
    }
    const points=simplify(g.points);
    if(tool===1&&points.length<3)return strokes;
    const stroke={points,fill:tool===1,nib,layer,color,opacity:alpha};
    const result=[...strokes,stroke];
    if(mirror)result.push({...stroke,points:points.map(([x,y])=>[255-x,y])});
    return result;
  }
  function move(e:PointerEvent<HTMLDivElement>){
    const g=gesture.current;
    if(!g||g.id!==e.pointerId)return;
    const p=point(e);
    if(tool===5){
      const bound=128-128/scale;
      pan(p.map((v,i)=>clamp(offset[i]+v-g.start[i]+bound,2*bound)-bound) as Point);
      return;
    }
    const last=g.points.at(-1)!;
    if(g.points.length>=512||Math.hypot(p[0]-last[0],p[1]-last[1])<1.15/scale)return;
    g.points.push(p);show(sketch(g));
  }
  function end(e:PointerEvent<HTMLDivElement>,cancel=false){
    const g=gesture.current;
    if(!g||g.id!==e.pointerId)return;
    if(!cancel)move(e);
    gesture.current=null;show(undefined);
    if(cancel){pan(g.offset);return}
    if(tool===5)return;
    const data=sketch(g);
    if(tool===1&&data===strokes)setNotice('点按轮廓内部，或拖动画出色块');
    else commit(data,tool===4?g.selection:-1);
  }
  const btn=(label:string,icon:React.ReactNode,action:()=>void,disabled=false,on?:boolean)=>
    <button type="button" key={label} title={label} aria-label={label} aria-pressed={on}
      disabled={disabled||!!live} onClick={action}>{icon}</button>;
  const resize=(next:number)=>{zoom(next);pan(empty);if(next===1&&tool===5)setTool(0)};
  const current=live??strokes;
  const board=encodeArt(filtered(current));
  if(classic)return <ClassicPaint {...props} back={()=>setClassic(false)}/>;
  return <>
    <div className="art-side">
      <AvatarPreview avatar={view} identity={identity} seat={seat} printName={printName} portrait/>
      <div className="art-controls">
        {btn('撤销',<Undo2/>,()=>undo(-1),!index)}
        {btn('重做',<Redo2/>,()=>undo(1),index===history.length-1)}
        {btn('显示当前层',visible?<Eye/>:<EyeOff/>,()=>setVisible(!visible),false,visible)}
        {btn('清空当前层',<Trash2/>,()=>commit(strokes.filter(s=>s.layer!==layer)),!active.length)}
      </div>
      <div className="art-save">
        <button type="button" disabled={!pending||!!live} onClick={()=>store({...state,history:[saved],index:0})}>放弃草稿</button>
        <button type="button" disabled={!pending||!!live} onClick={()=>{
          memory.current=undefined;onAvatar({art:draft||undefined});
        }}><Check size={14}/>应用全部</button>
      </div>
      <p>{pending?'草稿仅本机可见。应用全部后，好友、敲门房主和同房观众可见。':'应用后好友、敲门房主和同房观众可见。'}</p>
      <button type="button" className="art-classic" disabled={pending} onClick={()=>setClassic(true)}>经典脸部涂鸦{avatar.doodle?' · 已绘制':''}</button>
    </div>
    <div className="av-tools av-paint art-tools" onKeyDown={e=>{
      if(e.ctrlKey&&['z','y'].includes(e.key.toLowerCase())){e.preventDefault();undo(e.shiftKey||e.key.toLowerCase()==='y'?1:-1)}
    }}>
      <div className="art-layers" role="group" aria-label="彩绘图层">{layers.map((label,i)=>
        <button key={label} type="button" aria-pressed={layer===i} data-layer={i} data-used={strokes.some(s=>s.layer===i)}
          onClick={()=>area(i)}>{label}</button>)}</div>
      <div className="art-controls">
        {tools.map((label,i)=>{const Icon=icons[i];return btn(label,<Icon/>,()=>{setTool(i);select(-1);setNotice('')},i===5&&scale===1,tool===i)})}
        {btn('镜像绘制',<FlipHorizontal2/>,()=>setMirror(!mirror),tool>1,mirror)}
        {btn('中线',<Axis3D/>,()=>setAxis(!axis),false,axis)}
      </div>
      <div className="art-board" data-tool={tool} tabIndex={0} aria-label="整头彩绘画板"
        onPointerDown={start} onPointerMove={move} onPointerUp={e=>end(e)}
        onPointerCancel={e=>end(e,true)} onLostPointerCapture={e=>end(e,true)}>
        <div style={{transform:`scale(${scale}) translate(${offset[0]*wide/2.56}%,${offset[1]*tall/2.56}%)`}}>
          <Face {...portrait({...view,art:board||undefined})} jacket={avatar.jacketColor} accent={avatar.glowstickColor}
            art={board||undefined} doodle={avatar.doodle} guide/>
          <svg viewBox="0 0 256 256"><g transform={`translate(128 128) scale(${wide} ${tall}) translate(-128 -128)`}
            fill="none" strokeWidth={.9/scale} stroke="#dcfffab0" strokeDasharray="3 3">
            <path d={layer===1?'M64 94H192V163H64Z':layer===0?'M128 58a70 70 0 1 0 .001 0Z':
              'M35 233V128Q35 12 128 12T221 128V233H198L186 175H70L58 233Z'}/>
            {axis&&<path d="M128 2V254"/>}
            {tool===4&&current[selected]&&<path d={curve(current[selected])} stroke="#76ffdc" strokeWidth={1.6/scale}/>}
          </g></svg>
        </div>
      </div>
      <div className="art-controls art-zoom">
        {btn('缩小',<ZoomOut/>,()=>resize(scale-1),scale===1)}
        {btn('复位画布',<><Focus/>{scale}×</>,()=>resize(1))}
        {btn('放大',<ZoomIn/>,()=>resize(scale+1),scale===4)}
        <span>{tools[tool]} · {strokes.length}/64</span>
      </div>
      {tool===4?<div className="art-controls">
        {btn('缩小笔迹',<Minus/>,()=>adjust(.9,0),selected<0)}
        {btn('放大笔迹',<Plus/>,()=>adjust(1.1,0),selected<0)}
        {btn('逆时针旋转',<RotateCcw/>,()=>adjust(1,-Math.PI/18),selected<0)}
        {btn('顺时针旋转',<RotateCw/>,()=>adjust(1,Math.PI/18),selected<0)}
      </div>:<>
        <div className="paint-palette">{palette.map((c,i)=>
          btn(i?'色板 '+i:'取当前发色',<i style={{background:c}}/>,()=>setColor(c),false,color===c))}
          <input aria-label="自定义笔色" type="color" value={color} onChange={e=>setColor(e.target.value)}/>
        </div>
        <div className="art-controls art-nibs">
          {widths.map((w,i)=>btn('笔宽 '+(i+1),<i style={{width:Math.max(w,3),height:Math.max(w,3)}}/>,()=>setNib(i),tool===1,nib===i))}
          <input type="range" min={1} max={4} aria-label="不透明度" value={alpha} onChange={e=>setAlpha(+e.target.value)}/>
          <span>{alpha*25}%</span>
        </div>
      </>}
      <p role="status">{notice||(covered?'预览已临时摘下头饰，佩戴时隐藏前发和装饰':hints[layer])}</p>
    </div>
  </>;
}
