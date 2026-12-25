import {facePaint,decodeArt,curve,widths} from '../utils/facePaint';
import {memo,useId,useSyncExternalStore} from 'react';
import {displayedAvatar,hiddenPaint,listenPaint} from '../utils/avatarPreferences';
import type {Friend} from '../hooks/useCinemaFriends';
import {browLift,headScale,eyeScale,jawScale,shadows,lipColors,hairColors,irisColors,portrait,skinTones} from '../utils/avatarTones';
import {findFavoriteTeam} from '../utils/favoriteTeams';

// Front silhouettes in the same order as the seated cuts. The 44px version
// omits fabric detail, eyelid animation and any identifying text.
const bangs=[
  'M6 24Q3 4 21 4Q39 4 38 24L36 26Q36 12 31 13L28 14L25 13L22 16L19 14L14 15L12 12Q8 14 8 26Z',
  'M6 25Q3 4 22 4Q40 5 38 25L36 26Q36 16 32 12Q26 12 12 17Q9 18 8 26Z',
  'M5 35L6 18Q6 4 22 4Q38 4 38 18L39 35L35 34L34 16L27 17L25 15L23 17L10 16L9 34Z',
  'M6 30Q1 28 5 23Q2 20 5 17Q4 11 9 9Q12 2 21 3Q29 1 34 8Q41 11 39 18Q42 22 39 24Q43 30 36 30L34 16Q31 17 28 14Q24 18 20 15Q16 17 13 14L10 16L9 30Z',
  'M6 25Q3 4 22 4Q41 4 38 25L36 26Q37 17 30 16Q25 15 22 10Q19 15 14 16Q7 17 8 26Z',
  'M6 24Q4 4 22 5Q40 4 38 24L36 26Q36 15 31 14Q26 15 22 12Q15 12 12 15Q9 16 8 26Z',
  'M6 23Q5 5 22 5Q39 5 38 23L36 24Q35 14 32 13Q22 11 12 13Q9 14 8 24Z',
  'M6 25Q4 4 22 4Q40 4 38 25L36 26Q36 18 33 15Q25 13 19 16Q14 17 12 12Q9 13 8 26Z',
  'M3 42Q7 38 5 26Q2 3 22 3Q41 3 39 26Q37 38 41 42L36 41Q33 34 35 26Q36 19 29 10Q25 16 13 19Q7 21 10 32L8 41Z'
];
const mouth=['M-2.6 0Q0 2.4 2.6 0','M-3 0Q0 4 3 0','M-2 0H2','M-3 0Q-1.5 2 0 .4Q1.5 2 3 0'];
type Look=ReturnType<typeof portrait>;
function jaw(a:Look){
  const {wide,long,point,round}=jawScale(a);
  const w=[13.4,14.4,11.4,12.3][a.shape]*wide+round*12;
  const tip=[7,10,4,6][a.shape]*wide+point*15;
  const y=23+long*(a.shape===3?13:12);
  return `M8 23C8 26 ${22-w} ${y} ${22-tip} ${y}H${22+tip}C${22+w} ${y} 36 26 36 23`;
}

const ink='#241c27';
type Traits=ReturnType<typeof portrait> & {jacket:string;accent:string;guide?:boolean;art?:string;doodle?:string};

// Primitive props let React reuse each mounted picture across status, badge
// and message changes. No shared account cache or GPU context is retained.
export const Face=memo(function Face(a:Traits){
  const color=/^#[0-9a-f]{6}$/i;
  const jacket=color.test(a.jacket)?a.jacket:'#3b82f6',accent=color.test(a.accent)?a.accent:'#22d3ee';
  const skin=skinTones[a.skin],hair=hairColors[a.color],iris=irisColors[a.irisColor];
  const cap=a.headwear==='cap',hat=cap||a.headwear==='beanie';
  const glasses=a.eyewear!=='none',round=a.eyewear==='round';
  const y=22-a.height*.46;
  const clip=useId(),paint=facePaint(a.doodle);
  const art=decodeArt(a.art),[wide,tall]=headScale(a.headForm);
  const front=!hat&&a.headwear!=='band';
  const layer=(id:number)=>art.filter(s=>s.layer===id).map((stroke,i)=>
    <path key={id+'-'+i} d={curve(stroke)} opacity={stroke.opacity/4}
      fill={stroke.fill?stroke.color:'none'} stroke={stroke.fill?'none':stroke.color} strokeWidth={widths[stroke.nib]}/>);
  const outline=jaw(a),face=outline+'Q37 7 22 7Q7 7 8 23Z';
  const eye=eyeScale(a),dot=a.eyes===0;
  const jewel=a.eyeCut===1,almond=a.eyeCut===2;
  const radius=dot?.88:jewel?2.24:almond?1.55:2.14;
  const lift=browLift(a);
  const rim=dot?'M-1.5 0Q0-5 1.5 0':jewel?'M-2.55 0A2.55 2.55 0 0 1 2.55 0':
    almond?'M-3.6 0C-3.6-2.85 3.6-2.85 3.6 0':'M-3.4 2.4C-3.4-4.8 3.4-4.8 3.4 2.4';
  const brow=[0,-1,-.5,-.25][a.brows]-.42*a.browCurve;
  const rise=(a.brows===3?1.2:0)+a.browTilt*.42;
  const bottom=23+jawScale(a).long*(a.shape===3?13:12);
  const nose=1+.15*a.noseSize;
  return <svg aria-hidden="true" viewBox="0 0 44 44" className="fc-portrait" strokeLinecap="round">
    <circle cx="22" cy="22" r="22" fill={jacket} opacity=".24"/>
    <g transform={`translate(22 22) scale(${wide} ${tall}) translate(-22 -22)`} strokeLinejoin="round">
    {a.style===8&&<path d="M6 41L9 19H35L38 41Z" fill={hair}/>}
    {a.style===1&&<path d="M27 26Q39 31 35 42L25 35Z" fill={hair}/>}
    {a.style===5&&!hat&&<ellipse cx="22" cy="5.5" rx="7" ry="5.4" fill={hair}/>}
    {a.style===7&&<path d="M9 17Q-2 14 2 35Q8 32 9 17M35 17Q46 14 42 35Q36 32 35 17" fill={hair}/>}
    <path d="M5 45Q7 33 22 33T39 45" fill={jacket}/>
    <path d="M16 34Q22 40 28 34" fill="#261827" opacity=".28"/>
    <g fill={skin}><path d={face}/><circle cx="8" cy="24" r="2.3"/><circle cx="36" cy="24" r="2.3"/></g>
    {[-1,1].map(s=><g key={s} transform={'translate('+(22+s*7.2)+' 27) scale('+s+' 1)'}>
      {a.blush>0&&[1,.74,.5].map(r=><ellipse key={r} rx={3.6*r} ry={2.1*r}
        fill={a.blush===3?'#ef577d':'#ff8273'} opacity={a.blush===1?.10:.21}/>)}
      {a.freckles>0&&[[-1.5,.2],[0,.7],[1,-.1],[2,.5],[-.6,-.5],[1.3,1]].slice(0,a.freckles*3)
        .map(([x,y],i)=><circle key={i} cx={x} cy={y} r=".24" fill="#995747"/>)}
      {a.beautyMark===(s===1?1:2)&&<circle cx=".65" cy="1.5" r=".36" fill="#693c30"/>}
    </g>)}
    {art.length>0&&<g>
      <defs><clipPath id={clip+'skin'}><circle cx="22" cy="22" r="12"/></clipPath></defs>
      <g clipPath={'url(#'+clip+'skin)'}><g transform="scale(.171875)">{layer(0)}</g></g>
    </g>}
    {paint.length>0&&<g transform="translate(10 10) scale(.09375)" fill="none" strokeLinejoin="round">
      <defs><clipPath id={clip}><circle cx="128" cy="128" r="128"/></clipPath></defs>
      <g clipPath={'url(#'+clip+')'}>{paint.map(({d,color,width},i)=>
        <path key={i} d={d} stroke={color} strokeWidth={width}/>)}</g>
    </g>}
    <path d={outline+(a.beard===3?'Q33 24 30 30Q27 33 22 32Q17 33 14 30Q11 24 8 23Z':
      `Q35 ${bottom-2} 22 ${bottom-2}Q9 ${bottom-2} 8 23Z`)} fill={a.beard===3?hair:'#733624'} opacity={a.beard===3?1:.21}/>
    {a.beard===2&&<path transform={'translate(0 '+(bottom-35)+')'} d="M18 32H26L24 35H20Z" fill={hair}/>}
    {(a.beard===1||a.beard===3)&&<path d="M18 29Q22 26.7 26 29" stroke={hair} strokeWidth="1.55" fill="none"/>}
    <g transform={'translate(22 26) scale('+nose+') translate(-22 -26)'}>
      {a.nose===0&&<path d="M22 25L21.4 27H22.6Z" fill="#703928"/>}
      {a.nose===1&&<ellipse cx="22" cy="26.4" rx=".62" ry=".47" fill="#703928"/>}
      {a.nose===2&&<path d="M22 25.4Q20.7 27.2 22.5 26.8" stroke="#703928" strokeWidth=".5" fill="none"/>}
    </g>
    <path d={mouth[a.mouth]} transform={'translate(22 '+(30-a.mouthHeight*.4+a.faceLength*.32)+') scale('+(1+a.mouthWidth*.13)+' 1)'}
      stroke={lipColors[a.lipColor]} strokeWidth=".86" fill="none"/>
    {a.irisShade>0&&a.eyes!==3&&<defs><linearGradient id={clip+'iris'} x2="0" y2="1">
      <stop stopColor={ink} stopOpacity={a.irisShade===2?.93:.53}/><stop offset="1" stopColor={ink} stopOpacity="0"/>
    </linearGradient></defs>}
    {[-1,1].map(s=><g key={s} transform={'translate('+(22+s*(6+a.spacing*.4))+' '+y+') scale('+s+' 1)'}>
      <path d={`M-3 ${rise}Q0 ${brow*2} 3 ${-rise}`}
        transform={'translate(0 '+(-5-lift*76)+') scale('+(1+.11*a.browWidth)+' 1)'}
        stroke={ink} fill="none" strokeWidth={(a.brows===2?.55:.84)*(1+.18*a.browWeight)}/>
      <g transform={`rotate(${-eye.angle}) scale(${eye.x} ${eye.y})`}>
        {a.eyes===3?<path d="M-3 1Q0-3 3 1" stroke={ink} strokeWidth="1.25" fill="none"/>:<>
          {a.eyeShadow>0&&<path d={rim}
            fill="none" stroke={shadows[a.eyeShadow]} strokeWidth="1.3"/>}
          {dot?<ellipse rx="1.65" ry="2.2" fill={ink}/>:<>
            {jewel?<circle r="2.55" fill={ink}/>:<path d={rim+(almond?'Q0 3.4 -3.6 0':'')} fill="#fffaf3"/>}
            <path d={rim} fill="none" stroke={ink} strokeWidth=".76"/>
          </>}
          <g transform={'translate(0 '+(dot?1:0)+') scale('+eye.iris+')'}>
            <circle r={radius} fill={iris}/>
            {a.irisShade>0&&<circle r={radius} fill={'url(#'+clip+'iris)'}/>}
            {!dot&&<circle cy="-.2" r={almond?.92:1.2} fill="#151628"/>}
          </g>
          {a.shine!==3&&<g transform={'translate('+(-s*.55)+' -.95)'} fill="white">
            {a.shine===2?<path d="M0-1L.24-.25L1 0L.24.25L0 1L-.24.25L-1 0L-.24-.25Z"/>:<circle r=".51"/>}
            {a.shine===0&&<circle cx={s*.9} cy="1.1" r=".22"/>}
          </g>}
          {a.lid>0&&<path d="M-1.8 0Q0-1.2 1.8 0" transform={'translate(0 '+(-3.5-.29*a.lidOffset)+')'}
            stroke={ink} fill="none" strokeWidth={a.lid===1?.32:.54}/>}
          <g transform={dot?'scale(.55 .8)':jewel?'scale(.74 .98)':almond?'scale(1 .7)':undefined} stroke={ink} strokeWidth=".62">
            {[0,1,2].slice(0,a.upperLash).map(i=><path key={i} d={`M${2.57-i*.82} ${-.94-i*.65}l${1.36-i*.32} -1.12`}/>)}
            {[0,1,2].slice(0,a.lowerLash).map(i=><path key={i} d={`M${2.85-i*.75} ${jewel||almond||dot?1.25+i*.45:2.31}l${.54-i*.16} .56`} strokeWidth=".42"/>)}
          </g>
        </>}
      </g>
    </g>)}
    {art.length>0&&<g>
      <defs><clipPath id={clip+'eye'}><rect x="11" y="16.15" width="22" height="11.9"/></clipPath></defs>
      <g clipPath={'url(#'+clip+'eye)'}><g transform="scale(.171875)">{layer(1)}</g></g>
    </g>}
    <path opacity={a.guide?.64:1} d={a.customFringe&&front?
      'M6 25L6 18C6 -1 38 -1 38 18L38 25H36Q36 8 29 9Q22 10 15 9Q8 8 8 25Z':bangs[a.style]} fill={hair}/>
    {!hat&&!a.customFringe&&a.style!==6&&<path d="M10 12L13 9L17 8L15 10ZM28 9L31 10L32 12L29 11Z" fill="#fff3d9" opacity=".21"/>}
    {art.length>0&&front&&<g>
      <defs>
        <clipPath id={clip+'bounds'}><path d="M6 40V22Q6 2 22 2T38 22V40H34L32 30H12L10 40Z"/></clipPath>
        <mask id={clip+'locks'} maskUnits="userSpaceOnUse" x="0" y="0" width="256" height="256" style={{maskType:'alpha'}}>{layer(2)}</mask>
      </defs>
      <g clipPath={'url(#'+clip+'bounds)'}><g transform="scale(.171875)">
        {layer(2)}<g mask={'url(#'+clip+'locks)'}>{layer(3)}</g>{layer(4)}
      </g></g>
    </g>}
    {a.headwear==='band'&&<path d="M6 14Q22 16 38 14" fill="none" stroke={accent} strokeWidth="2.6"/>}
    {hat&&<g fill={jacket}>
      <path d="M5 15Q6 2 22 2T39 15Z"/>
      <rect x="4.5" y={cap?13:11} width="35" height={cap?2.5:5} rx="1.4"/>
      <path d="M6 15H38" stroke={ink} opacity=".4"/>
    </g>}
    {glasses&&<g transform={'translate(22 '+y+') scale('+(1+a.glassesSize*.055)+')'} stroke="#302737" strokeWidth="1.35" fill={a.eyewear==='sun'?'#263042':'none'}>
      <path d="M-14-1H-11M-1.4-.5H1.4M11-1H14"/>
      {[-6,6].map(x=><rect key={x} x={x-4.96} y="-4.18" width="9.92" height="8.36" rx={round?4.5:2}/>)}
    </g>}
    </g>
  </svg>;
});

export function Portrait({person}:{person:Friend}){
  const hide=useSyncExternalStore(listenPaint,hiddenPaint,hiddenPaint);
  const a=displayedAvatar(person.avatar,hide),team=findFavoriteTeam(person.teamId);
  const jacket=team?.jacketColor??a.jacketColor,accent=team?.accentColor??a.glowstickColor;
  return <Face {...portrait(a)} art={a.art} doodle={a.doodle} jacket={jacket} accent={accent}/>;
}
