import * as THREE from 'three';
import type {FavoriteTeam} from './favoriteTeams';

// Atlas space runs from the centre front to the side and then centre back.
// Shirt colours are independent of lobby themes and the user's glowstick.
type Kit=readonly [cut:string,side:string,trim:string,cap:string,lines:number,body:string,ink:string,tag:string];
const kits:Record<string,Kit>={
  furia:['stripe','#20212a','#efc25d','#14151a',3,'#11151d','#edbb53','FURIA'],
  mouz:['polo','#a01427','#f8efdd','#341724',2,'#c41830','#ffe4ac','MOUZ'],
  spirit:['scale','#8696a8','#71888b','#303f50',1,'#bcc8d4','#374758','SPIRIT'],
  vitality:['side','#e3bf25','#f9db45','#191a22',1,'#1b1921','#ffe255','VITALITY'],
  falcons:['polo','#252323','#c19d57','#191c1c',2,'#15191a','#d4b268','FALCONS'],
  aurora:['arc','#102733','#5bc4b7','#0e2931',1,'#154147','#a8f2e9','AURORA'],
  betboom:['plain','#e9e7e9','#bec2c8','#262533',1,'#f1f1f1','#c62340','BETBOOM'],
  navi:['claw','#f7cf20','#f7da4b','#181a21',1,'#171a23','#ffe441','NAVI'],
  fut:['stripe','#202128','#f6f3e8','#23232c',3,'#16171b','#f5f0e6','FUT'],
  mongolz:['arc','#24252b','#c7ae74','#202027',1,'#191c22','#eac989','MONGOLZ'],
  nemiga:['brush','#22212b','#ed552a','#282126',2,'#ebe7e9','#dd3922','NEMIGA'],
  g2:['arc','#231e27','#f3d4cb','#18171d',1,'#ac2337','#fff0ec','G2'],
  '1win':['raglan','#171920','#b21f39','#1f2025',1,'#e2e1e4','#181a21','1WIN'],
  parivision:['prism','#101a22','#21bcb9','#0e262b',1,'#108f93','#082b36','PARIVISION'],
  legacy:['raglan','#15191d','#f5f4de','#191b1c',1,'#ebc526','#181d20','LEGACY'],
  liquid:['arc','#122141','#e3ecff','#142544',1,'#163260','#ecf3ff','LIQUID'],
  nip:['polo','#26242e','#f0efe7','#22202a',1,'#1c1b24','#f5e45d','NIP'],
  mibr:['plain','#182645','#f3f6ff','#151f32',1,'#101b37','#f6f7ff','MIBR'],
  '9z':['plain','#212036','#6052a1','#222034',1,'#1d1c29','#c2adeb','9Z'],
  'eternal-fire':['polo','#222226','#bda56b','#1d1c22',2,'#15161b','#dac078','EF'],
  '100-thieves':['chest','#b61731','#d02b43','#1b1a21',2,'#171821','#f7eeea','100T'],
  astralis:['blocks','#131f28','#d74539','#20202a',1,'#9c3033','#fff1e4','ASTRALIS'],
  faze:['side','#b7202a','#e13539','#17161b',1,'#141419','#ff5246','FAZE'],
  big:['arc','#102441','#dee6f5','#152643',1,'#133f72','#e2edff','BIG'],
  b8:['arc','#101217','#f2f2ed','#15161c',1,'#14151a','#f1f2f4','B8'],
  tyloo:['current','#621a34','#eb3656','#60142c',2,'#931d3b','#ffeee8','TYLOO'],
  'lynn-vision':['current','#282436','#454355','#1c1b24',1,'#1b1927','#edb980','LVG'],
};
export function kitFor(team:FavoriteTeam){return kits[team.id]}

function cloth(canvas:HTMLCanvasElement){
  const map=new THREE.CanvasTexture(canvas);
  map.colorSpace=THREE.SRGBColorSpace;
  map.anisotropy=4;
  return map;
}
export function jerseyMap(team:FavoriteTeam){
  const [cut,side,edge,,lines,body]=kitFor(team);
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=384;
  const c=canvas.getContext('2d')!;
  c.scale(1.5,1.5);
  function path(d:string,color:string,stroke=0,opacity=1){
    const shape=new Path2D(d);
    c.globalAlpha=opacity;
    if(stroke){
      c.lineJoin='round';c.lineWidth=stroke;c.strokeStyle=color;c.stroke(shape);
    }else{c.fillStyle=color;c.fill(shape)}
    c.globalAlpha=1;
  }
  c.fillStyle=body;c.fillRect(0,0,256,256);
  c.save();c.beginPath();c.rect(0,0,256,190);c.clip();
  const raglan='M48 0C56 36 98 43 93 71L67 194H189L163 71C158 43 200 36 208 0';
  const stripe='M70 0L88 45Q102 80 78 200H178Q154 80 168 45L186 0';
  switch(cut){
    case 'arc':case 'raglan':case 'prism':
      if(cut==='prism'){
        for(let i=-1;i<9;i++)for(let j=0;j<7;j++)
          path('M'+(j*41+i%2*18)+' '+i*26+'h38l-11 25h-38Z',edge,0,(j+i)%3===0?.34:.13);
      }
      path(raglan,side);
      path(raglan,edge,cut==='arc'?1.8:3,cut==='arc'?.74:.9);
      if(team.id==='aurora')path('M67 7Q135 61 76 192M189 7Q121 61 180 192',edge,8,.24);
      break;
    case 'blocks':
      for(let i=0;i<12;i++)for(let j=0;j<15;j++){
        const code=(i*57+j*73+i*j*31)%23;
        path('M'+i*22+' '+j*14+'l-5 24h27l3 -23Z',side,0,code<10?.91:code*.009);
      }
      break;
    case 'chest':
      c.fillStyle=side;c.fillRect(0,76,256,46);
      path('M0 71H256M0 127H256',edge,3);
      break;
    case 'scale':case 'current':
      for(let j=-1;j<8;j++)for(let i=-1;i<12;i++){
        const p='M'+(i*24+j%2*12)+' '+j*30;
        if(cut==='scale')path(p+'l12 18 12 -18',side,2,.26);
        else if(i%3===0)path(p+'q-21 31 6 48t14 46',edge,2,.32);
      }
      break;
    case 'side':case 'claw':
      path(stripe,side);
      if(cut==='claw')for(let j=0;j<4;j++)path('M77 '+(78+23*j)+'l64 42 -18 -28Z',body);
      break;
    case 'brush':
      path('M0 15L78 0H144L89 50 112 42 23 98 43 70 0 82Z',side);
      path('M0 85L65 40 58 59 162 0V46L68 69 0 98Z',edge,0,.88);
      break;
    case 'stripe':
      for(const j of [-1,0,1]){
        path('M45 '+(13+j*6)+'Q128 '+(37+j*6)+' 211 '+(13+j*6),edge,j===0?5:1.8);
      }
      break;
    default:
      path(stripe,side);
      path('M44 10L84 39M212 10L172 39',edge,1.6,.62);
  }
  // The real collar sits under a large head. Continue its piping onto
  // the visible part of the shirt, leaving space for the small chest crest.
  if(['stripe','side','claw','current','scale','raglan','arc'].includes(cut)){
    path('M0 47L47 7',side,9);
    path('M0 47L47 7',edge,3.2);
  }
  c.restore();
  c.fillStyle=['prism','raglan','arc'].includes(cut)?side:body;
  c.fillRect(0,190,256,66);
  if(cut==='stripe'){
    for(const j of [-1,0,1]){
      const x=128+j*21;
      path('M'+x+' 191v'+(j===0?32:27),edge,j===0?16:6);
    }
  }else if(cut==='chest')path('M0 225H256V252H0Z',side);
  else if(cut==='arc'||cut==='prism'||cut==='raglan'){
    path('M0 190L80 237 91 194H165L176 237 256 190Z',body);
    path('M13 200L108 225M243 200L148 225',edge,2.2,.84);
  }else if(cut==='brush')path('M0 201H256V247H0Z',edge);
  else if(cut==='blocks')path('M0 203L135 214 256 198V231L148 222 96 237 0 231Z',side);
  if(lines===2)path('M0 244H256',edge,1.6);
  return cloth(canvas);
}

// Non-mirrored graphics replace the old badge patches, keeping the same
// draw count. Only the small number plate is individual to a seated fan.
export function chestPrint(team:FavoriteTeam,logo:HTMLImageElement){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=256;
  const c=canvas.getContext('2d')!;
  const [cut,,,,,,ink,tag]=kitFor(team);
  const furia=team.id==='furia';
  const center=team.id==='liquid'||team.id==='mongolz';
  const x=center?90:161;
  c.drawImage(logo,x,30,78,78);
  if(furia||team.id==='spirit'||team.id==='legacy'||team.id==='mouz'){
    c.globalCompositeOperation=furia?'multiply':'source-in';
    c.fillStyle=ink;c.fillRect(0,0,256,256);
    if(furia){
      c.globalCompositeOperation='destination-in';
      c.drawImage(logo,x,30,78,78);
    }
    c.globalCompositeOperation='source-over';
  }
  // A punched cinema ticket and a play aperture occupy the small right
  // chest area. The transparent cutouts show the colour of the fabric.
  if(!center){
    c.save();
    c.translate(41,69);
    c.fillStyle=ink;
    c.fill(new Path2D('M-21 -14H21V-4Q13 0 21 4V14H-21V4Q-13 0 -21 -4Z'));
    c.globalCompositeOperation='destination-out';
    c.fill(new Path2D('M-9 -8L4 0 -9 8Z'));
    for(let i=-9;i<=9;i+=6)c.fillRect(8,i-1.5,2.5,3);
    c.restore();
  }
  c.fillStyle=ink;
  if(furia){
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
  }else{
    c.textAlign='center';
    c.font=(['polo','plain','scale','raglan'].includes(cut)?'':'italic ')+'900 37px Arial';
    c.letterSpacing=tag.length<5?'3px':'1px';
    c.fillText(tag,128,160,196);
    if(tag.length<=4){
      const half=Math.min(77,c.measureText(tag).width/2)+9;
      c.fill(new Path2D('M23 149L'+(128-half)+' 146v5ZM233 149L'+(128+half)+' 146v5Z'));
    }
  }
  return cloth(canvas);
}

export function numberPrint(team:FavoriteTeam,seat:number,label:string){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=160;
  const c=canvas.getContext('2d')!;
  const [,,,,,,ink,tag]=kitFor(team);
  c.textAlign='center';
  c.fillStyle=ink;
  c.font='900 22px "Microsoft YaHei", Arial';
  c.fillText(label?Array.from(label).slice(0,10).join('').toUpperCase():tag,80,32,140);
  // Condensed athletic numerals with small negative-space breaks.
  c.save();
  c.translate(80,0);c.scale(.73,1);
  c.font='900 126px Arial';
  c.fillText(String(seat),0,140,177);
  c.restore();
  if(team.id==='furia'){
    c.globalCompositeOperation='destination-out';
    c.beginPath();c.moveTo(15,77);c.lineTo(145,97);c.lineTo(145,101);c.lineTo(15,81);c.fill();
  }
  return cloth(canvas);
}
