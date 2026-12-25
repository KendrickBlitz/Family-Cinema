import * as THREE from 'three';
import type {FavoriteTeam} from './favoriteTeams';
import {blgCloth,blgChest,blgBack} from './blgJersey';
import {paintFabric} from './jerseyFabric';
import {tylooCloth,tylooFront,tylooNumberSeal} from './tylooJersey';
import {lynnCloth,lynnFront,whiteTylooCloth,whiteTylooFront,levCloth,levFront} from './clubJerseys';

type Collar='v'|'crew'|'polo'|'zip'|'blg-white'|'tyloo';
type Back='plain'|'league'|'number'|'monogram'|'rings'|'88';
export type Kit=readonly [collar:Collar,side:string,trim:string,cap:string,bands:number,
  body:string,ink:string,tag:string,crest:'left'|'centre',back:Back];

// Club colours for the lamps and lobby remain independent of the season's shirt.
const kits:Record<string,Kit>={
  'val-edg':['crew','#f1aec3','#c1a05d','#211f25',1,'#fffbf7','#945331','EDG','left','plain'],
  'val-blg':['v','#29b5d7','#f378a9','#17243b',1,'#122748','#eaf8ff','BLG','left','plain'],
  'val-prx':['crew','#1379c2','#fa89bf','#12294a',1,'#082857','#ffadd5','PRX','left','plain'],
  'val-t1':['crew','#edecec','#ef293c','#21222b',1,'#15151b','#f9f7f5','T1','left','plain'],
  'val-sen':['crew','#17151e','#18151c','#181927',2,'#e01b36','#111118','SEN','left','plain'],
  'val-fnc':['crew','#31282b','#ff6617','#15151b',1,'#19181c','#ff741b','FNATIC','left','rings'],
  'val-g2':['v','#201820','#fff0df','#231a20',1,'#a61728','#fff2ea','G2','left','plain'],
  'val-tl':['v','#121a32','#eff6fe','#11243a',1,'#203967','#f3f6ff','LIQUID','centre','monogram'],
  'lol-blg':['blg-white','#008ab1','#f9f9fb','#153455',1,'#fcfcfd','#098dbb','BLG','left','league'],
  'lol-tes':['crew','#d93032','#bd934f','#30212c',1,'#f9f7f2','#a21b24','TES','left','league'],
  'lol-jdg':['crew','#cf1437','#ebebef','#241e27',1,'#181721','#f7f5f3','JDG','left','league'],
  'lol-wbg':['v','#d72a2a','#282331','#2a2029',2,'#f6f5f3','#aa1624','WBG','left','league'],
  'lol-edg':['crew','#253c59','#a5ccf0','#121f32',1,'#151c28','#cee5f8','EDG','left','league'],
  'lol-t1':['crew','#deceb0','#81243b','#571529',1,'#f8f4eb','#85213b','T1','left','plain'],
  'lol-gen':['v','#d7c69e','#c8a352','#1e1c20',1,'#f5f2e8','#88672c','GEN.G','left','plain'],
  'lol-hle':['v','#fd6518','#19191e','#1d1a1d',2,'#191921','#ff853f','HLE','left','plain'],
  'lol-g2':['crew','#111116','#111116','#192b2b',1,'#233c39','#edead4','G2','left','plain'],
  'lol-fnc':['crew','#392c2a','#ff6c12','#201e19',1,'#19181c','#ff771b','FNATIC','left','rings'],
  furia:['v','#26262e','#c9994a','#14151a',3,'#111419','#efc468','FURIA','left','number'],
  mouz:['polo','#881028','#fcf1da','#341724',2,'#cb1732','#fff1da','MOUZ','left','plain'],
  spirit:['crew','#8394a8','#748699','#303f50',1,'#d8dde0','#2a384a','SPIRIT','left','plain'],
  vitality:['crew','#ffe134','#ffe134','#191a22',1,'#17191b','#ffe255','VITALITY','left','plain'],
  falcons:['zip','#11352c','#c8a35c','#191c1c',1,'#09271f','#e2bd6c','FALCONS','left','plain'],
  aurora:['crew','#203b3d','#4cdfd6','#0e2931',1,'#131d23','#9ff5e8','AURORA','left','plain'],
  betboom:['crew','#da1e3e','#ebe9e6','#262533',1,'#19191f','#f4efec','BB TEAM','left','number'],
  navi:['crew','#ffcd0a','#18191a','#181a21',1,'#1b1c20','#ffdf19','NAVI','left','plain'],
  fut:['v','#24242a','#f6f3e8','#23232c',3,'#16171b','#f5f0e6','FUT','left','plain'],
  mongolz:['v','#58412d','#d3aa54','#202027',1,'#17161c','#efc678','MONGOLZ','centre','plain'],
  nemiga:['crew','#22212b','#eb5426','#282126',1,'#f7f6f2','#24222c','NEMIGA','left','plain'],
  g2:['v','#16151d','#f8e2d6','#18171d',1,'#a61728','#fff0ec','G2','left','plain'],
  '1win':['crew','#19191f','#a21837','#1f2025',1,'#e4e5e8','#191924','1WIN','left','plain'],
  parivision:['crew','#122229','#61dedc','#0e262b',1,'#14a1a8','#0c1722','PARIVISION','left','plain'],
  legacy:['v','#15191d','#faf3dd','#191b1c',1,'#f1c420','#181d20','LEGACY','left','plain'],
  liquid:['v','#101e39','#e4efff','#142544',1,'#1b3460','#ecf3ff','LIQUID','centre','monogram'],
  nip:['polo','#2b2931','#efeada','#22202a',1,'#19191f','#ece7da','NIP','left','plain'],
  mibr:['crew','#172846','#eff6ff','#151f32',2,'#0e1d3a','#f1f5ff','MIBR','left','plain'],
  '9z':['v','#432979','#7c53b9','#222034',1,'#171528','#d9bdff','9Z','left','plain'],
  'eternal-fire':['polo','#3e3829','#c1a66c','#1d1c22',1,'#191920','#e2ca91','EF','left','plain'],
  '100-thieves':['crew','#b91833','#19151e','#1b1a21',2,'#1b1922','#f7eeea','100T','left','plain'],
  astralis:['crew','#15171d','#b31c2c','#20202a',1,'#ae1a2c','#fff1e4','ASTRALIS','left','plain'],
  faze:['v','#bc1231','#d92535','#17161b',1,'#15151c','#f8eae6','FAZE','left','plain'],
  big:['v','#122342','#d4e8ff','#152643',1,'#1b4479','#f7faff','BIG','left','plain'],
  b8:['crew','#101217','#edece7','#15161c',1,'#17181e','#f7f5ef','B8','left','88'],
  tyloo:['tyloo','#200f20','#101017','#281620',1,'#781a30','#ffffff','TYLOO','left','number'],
  'val-tyloo':['crew','#141519','#1c1b20','#19191d',1,'#fafafa','#121216','TYLOO','left','number'],
  'val-lev':['v','#15223e','#131727','#16213a',1,'#151a30','#86dcff','LEV','centre','plain'],
  'lynn-vision':['crew','#c49c52','#16151a','#18171b',1,'#111114','#f1f0eb','LVG','left','plain'],
};
export function kitFor(team:FavoriteTeam){return kits[team.id]}

type Pen=CanvasRenderingContext2D;
const wraps=new Map<string,(c:Pen)=>void>([
  ['tyloo',tylooCloth],['val-tyloo',whiteTylooCloth],
  ['lynn-vision',lynnCloth],['val-lev',levCloth],
]);
export const hasWrappedFabric=(team:FavoriteTeam)=>wraps.has(team.id);
function cloth(canvas:HTMLCanvasElement){
  const map=new THREE.CanvasTexture(canvas);
  map.colorSpace=THREE.SRGBColorSpace;
  map.anisotropy=4;
  return map;
}
export function jerseyMap(team:FavoriteTeam){
  const kit=kitFor(team);
  const canvas=document.createElement('canvas');
  const wrap=wraps.get(team.id);
  canvas.width=wrap?768:384;
  canvas.height=384;
  const c=canvas.getContext('2d')!;
  c.scale(1.5,1.5);
  if(kit[0]==='blg-white')blgCloth(c);
  else if(wrap)wrap(c);
  else paintFabric(c,team.id,kit);
  return cloth(canvas);
}

// The Steam 730 icon is a white silhouette over #fbac18 and #28397f.
// Recover coverage from the channel with the most contrast on each side.
// Do this once per decoded icon, preserving antialiasing around the barrel.
const silhouettes=new WeakMap<HTMLImageElement,HTMLCanvasElement>();
function steamSilhouette(icon:HTMLImageElement){
  const cached=silhouettes.get(icon);
  if(cached)return cached;
  const mask=document.createElement('canvas');
  mask.width=icon.naturalWidth;mask.height=icon.naturalHeight;
  const ctx=mask.getContext('2d')!;
  ctx.drawImage(icon,0,0);
  const pixels=ctx.getImageData(0,0,mask.width,mask.height);
  const p=pixels.data;
  for(let i=0;i<p.length;i+=4){
    const coverage=p[i]>p[i+2]?(p[i+2]-24)/231:(p[i]-40)/215;
    p[i+3]*=coverage;
    p[i]=p[i+1]=p[i+2]=255;
  }
  ctx.putImageData(pixels,0,0);
  silhouettes.set(icon,mask);
  return mask;
}

function gameMark(c:Pen,game:FavoriteTeam['game'],ink:string,steamIcon?:HTMLImageElement){
  if(game==='cs2'){
    if(!steamIcon)return;
    const mask=steamSilhouette(steamIcon);
    const patch=document.createElement('canvas');
    patch.width=mask.width;patch.height=mask.height;
    const ctx=patch.getContext('2d')!;
    ctx.drawImage(mask,0,0);
    ctx.globalCompositeOperation='source-in';
    ctx.fillStyle=ink;ctx.fillRect(0,0,patch.width,patch.height);
    c.imageSmoothingQuality='high';
    c.drawImage(patch,-30,-31,62,62);
  }else if(game==='val'){
    c.fillStyle=ink;
    c.fill(new Path2D('M-26 -21L7 21H-10L-26 1ZM26 -21V1L18 11H1Z'));
  }else{
    c.fillStyle='#0d465e';
    c.beginPath();c.arc(0,0,17,0,Math.PI*2);c.fill();
    c.strokeStyle='#be9c52';c.lineWidth=2.4;c.stroke();
    c.fillStyle='#e4b458';
    c.fill(new Path2D('M-14 -23H1L-3 -19V12H10L16 6L12 21H-14L-10 17V-19Z'));
  }
}

function word(c:Pen,s:string,y:number,size:number,maxWidth:number,color:string,italic=false){
  c.fillStyle=color;c.textAlign='center';
  c.font=(italic?'italic ':'')+'900 '+size+'px Arial, "Microsoft YaHei"';
  c.fillText(s,128,y,maxWidth);
}
function stars(c:Pen,x:number,count:number,color:string){
  c.save();
  c.translate(x-10*(count-1),10);c.fillStyle=color;
  const star=new Path2D('M0 -8L2 -2H8L3 1L5 7L0 3L-5 7L-3 1L-8 -2H-2Z');
  for(let i=0;i<count;i++){c.fill(star);c.translate(20,0)}
  c.restore();
}

// The cream G2 jersey crest has solid cheek guards, unlike the outlined cap badge.
function prestigeChest(c:Pen,ink:string){
  c.save();
  c.translate(196,54);
  c.fillStyle=ink;
  for(const s of [1,-1]){
    c.save();c.scale(s,1);
    c.fill(new Path2D('M-.4 -23L7 -29L10 -24Q12 -28 10 -32Q17 -28 12 -19L24 -16Q10 -15 -.4 -6Z M-.4 -3Q4 -10 14 -12L13 2Q12 14 -.4 22V19Q12 11 11 -9Q6 -8 -.4 0Z M16 -12Q17 3 29 6L17 20L12 17L15 21L3 30L-.4 28V24Q14 17 15 3Z'));
    c.restore();
  }
  c.fill(new Path2D('M-10 -5L-4 1L-1 2V5L-7 3L-6 8L-4 10V7L-1 8V17L-9 9Z M10 -5L9 5L5 8L8 8L1 17L2 10L7 3L1 5V2L4 1Z'));
  c.translate(-136,0);
  c.strokeStyle=ink;c.lineWidth=2.6;
  c.beginPath();c.arc(0,0,16,0,Math.PI*2);c.stroke();
  c.fill(new Path2D('M-14 -23H1L-3 -19V12H10L16 6L12 21H-14L-10 17V-19Z'));
  c.restore();
}

// The chest patch faces the viewer. Uniform left therefore maps to image right.
// Only draw lettering where it belongs to the club's kit.
export function chestPrint(team:FavoriteTeam,logo:HTMLImageElement,steamIcon?:HTMLImageElement){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=256;
  const c=canvas.getContext('2d')!;
  const [collar,,,,,,ink,,position]=kitFor(team);
  if(collar==='blg-white'){
    blgChest(c,logo);
    return cloth(canvas);
  }
  const id=team.id;
  if(id==='val-lev'){
    levFront(c,logo);
    c.translate(36,22);c.scale(.52,.52);
    gameMark(c,team.game,ink);
    return cloth(canvas);
  }
  if(hasWrappedFabric(team)){
    if(id==='val-tyloo')whiteTylooFront(c,logo);
    else if(id==='lynn-vision')lynnFront(c,logo);
    else tylooFront(c,logo);
    c.translate(48,53);
    if(id==='val-tyloo')c.scale(.68,.68);
    gameMark(c,team.game,id==='val-tyloo'?'#ffffff':ink,steamIcon);
    return cloth(canvas);
  }
  if(id==='lol-g2'){
    prestigeChest(c,ink);
    return cloth(canvas);
  }
  const centered=position==='centre';
  const size=centered?92:id==='val-sen'?85:76;
  const scale=size/Math.max(logo.naturalWidth,logo.naturalHeight);
  const w=logo.naturalWidth*scale,h=logo.naturalHeight*scale;
  const x=centered?128:206;
  const y=centered?71:53;
  const crest=()=>c.drawImage(logo,x-w/2,y-h/2,w,h);
  const tint:Record<string,string>={
    furia:ink,spirit:ink,legacy:ink,mouz:'#ffe1a4',falcons:ink,
    'lol-t1':'#af771e','lol-gen':'#af8632','val-edg':'#a27735',
    parivision:'#0b1d27',nip:'#f3eee0',astralis:'#ffffff',
  };
  c.save();
  if(id==='val-sen'||id==='1win'){
    c.shadowColor='#100d1b';c.shadowBlur=6;
  }
  crest();
  if(tint[id]){
    c.globalCompositeOperation=id==='furia'?'multiply':'source-in';
    c.fillStyle=tint[id];c.fillRect(0,0,256,256);
    if(id==='furia'){c.globalCompositeOperation='destination-in';crest()}
  }
  c.restore();
  if(id==='furia'||id==='falcons'||id==='vitality')stars(c,x,id==='falcons'?2:id==='vitality'?3:1,ink);
  c.save();
  c.translate(centered?129:48,centered?165:53);
  if(centered)c.scale(.76,.76);
  // Nemiga's dark yoke is the inverse of its light body.
  gameMark(c,team.game,id==='nemiga'?'#fff7ee':ink,steamIcon);
  c.restore();

  c.fillStyle=ink;
  if(id==='furia'){
    // Custom gold lettering shares the bevels of the back numerals.
    c.save();
    c.translate(37,130);
    c.transform(1,0,-.105,1,3,0);
    c.fill(new Path2D(
      'M0 0H32L27 7H9V15H25L20 22H9V36H0Z '+
      'M37 0H46V28H60V0H69V30L63 36H43L37 30Z '+
      'M77 0H104L110 6V18L105 23L113 36H102L95 24H86V36H77Z M86 7V17H101V7Z '+
      'M119 0H128V36H119Z M134 36L148 0H161L177 36H166L163 28H147L144 36Z M150 21H160L155 8Z'
    ),'evenodd');
    c.restore();
    c.fill(new Path2D('M61 179L117 176L126 181Z M195 179L139 176L130 181Z'));

  }else if(id==='lol-jdg'){
    word(c,'MAKE IT REAL',104,12,120,ink);
    word(c,'JD GAMING',148,40,224,'#ea2347',true);
  }else if(id==='lol-tes'){
    c.lineWidth=4;c.textAlign='center';c.font='italic 900 39px Arial';
    c.strokeStyle='#e0b069';c.strokeText('TOP ESPORTS',128,149,223);
    word(c,'TOP ESPORTS',149,39,223,ink,true);
  }else if(id==='lol-edg'){
    word(c,'EDG',158,72,178,ink,true);
  }else if(id==='lol-wbg'){
    word(c,'WEIBO GAMING',145,33,224,ink);
  }else if(id==='lol-hle'){
    word(c,'HLE',154,63,186,ink,true);
  }else if(id==='val-blg'){
    word(c,'BILIBILI',132,42,203,'#50cdea',true);
    word(c,'GAMING',173,42,204,'#f883ae',true);
  }else if(id==='val-fnc'||id==='lol-fnc'){
    c.letterSpacing='3px';word(c,'FNATIC',150,39,190,'#f7f6ea');
  }else if(id==='fut'){
    word(c,'TEN YEARS',128,20,148,ink);
    word(c,'OF PASSION',150,20,144,ink);
  }else if(id==='100-thieves'){
    // Two-tone script on the woven middle stripe.
    c.textAlign='center';c.font='italic 900 34px "Segoe Script",cursive';
    c.fillText('100 Thieves',128,151,215);
  }else if(id==='betboom'){
    word(c,'BB TEAM',149,42,194,'#ed2945',true);
  }else if(id==='nip'){
    word(c,'25ᵀᴴ',146,27,106,ink);
  }
  return cloth(canvas);
}

export function numberPrint(team:FavoriteTeam,seat:number,label:string){
  const canvas=document.createElement('canvas');
  const density=team.id==='lol-g2'||hasWrappedFabric(team)?2:1;
  canvas.width=canvas.height=160*density;
  const c=canvas.getContext('2d')!;
  c.scale(density,density);
  const [,,,,,,ink,tag,,back]=kitFor(team);
  if(back==='league'){
    blgBack(c,label,ink,tag);
    return cloth(canvas);
  }
  const nickname=Array.from(label.trim()).slice(0,10).join('');
  if(team.id==='lynn-vision'||team.id==='val-lev'){
    c.textAlign='center';c.fillStyle='#f8f8fa';
    c.font='bold 24px "Segoe UI", "Microsoft YaHei"';
    c.fillText(nickname||tag,80,team.id==='val-lev'?57:39,143);
    return cloth(canvas);
  }
  if(team.id==='tyloo'||team.id==='val-tyloo'){
    c.fillStyle=ink;c.textAlign='center';
    c.font='bold 24px "Segoe UI", "Microsoft YaHei"';
    c.fillText(nickname||tag,80,29,142);
    c.save();c.translate(80,135);c.scale(.96,1);
    c.font='112px Impact, Arial';
    c.fillText(String(seat),0,0,146);
    c.restore();
    if(team.id==='tyloo')tylooNumberSeal(c,seat);
    return cloth(canvas);
  }
  const name=nickname.toUpperCase()||tag;
  if(team.id==='lol-g2'){
    // Small league emblem at the nape and a narrow, high-set gamer tag.
    c.fillStyle='#faf8f2';
    c.fill(new Path2D('M80 4L83 9L88 7L86 13L90 16L81 25L70 16L74 13L72 8L77 10Z M80 7L78 12L75 11L76 14L73 16L79 22L78 16L84 12L85 10L82 11Z M81 16L82 22L88 16L85 14Z'),'evenodd');
    c.textAlign='center';c.font='24px Impact,Arial,"Microsoft YaHei"';
    c.letterSpacing='1px';
    c.save();c.translate(80,56);c.scale(.8,1);
    c.fillText(name,0,0,125);
    c.restore();
    return cloth(canvas);
  }
  const numbered=back==='number'||back==='88';
  c.textAlign='center';
  c.fillStyle=ink;
  c.font=numbered?'900 22px "Microsoft YaHei",Arial':'bold 29px Arial,"Microsoft YaHei"';
  c.fillText(name,80,numbered?32:63,144);
  if(!numbered){
    if(label.trim()&&(back==='rings'||back==='monogram')){
      c.font='900 12px Arial';c.letterSpacing='2px';
      c.fillText(back==='rings'?'FNATIC':'TEAM LIQUID',80,146,138);
    }
    return cloth(canvas);
  }
  // Condensed athletic numerals with small negative-space breaks.
  c.save();
  c.translate(80,0);c.scale(.73,1);
  c.font='900 126px Arial';
  c.fillText(back==='88'?'88':String(seat),0,140,177);
  c.restore();
  if(team.id==='furia'){
    c.globalCompositeOperation='destination-out';
    c.beginPath();c.moveTo(15,77);c.lineTo(145,97);c.lineTo(145,101);c.lineTo(15,81);c.fill();
  }
  return cloth(canvas);
}
