import {validArt,validDoodle} from './avatarPreferences';

export const pigments=['#342435','#fff7e7','#ef5060','#ff8bbe','#ffc341','#13b598','#368eff','#ad7df4'];
export const nibs=[5,10,17];

// A fixed 256-square coordinate system for SVG, the editor and the skin shader.
// Only decoded integers and fixed commands enter Path2D or SVG.
export function facePaint(value?:string) {
  if(!validDoodle(value))return [];
  return value.split('.').map(stroke=>{
    const coord=(i:number)=>parseInt(stroke.slice(i,i+2),16);
    let x=coord(2),y=coord(4),d='M'+x+' '+y;
    for(let i=6;i<stroke.length;i+=4){
      const nx=coord(i),ny=coord(i+2);
      d+='Q'+x+' '+y+' '+(x+nx)/2+' '+(y+ny)/2;
      x=nx;y=ny;
    }
    d+=stroke.length===6?'l.01 0':'L'+x+' '+y;
    return {color:pigments[+stroke[0]],width:nibs[+stroke[1]],d};
  });
}

export type Point=[number,number];
export type Stroke={layer:number;fill:boolean;nib:number;opacity:number;color:string;points:Point[]};
export const widths=[1.6,3.2,6,11,20];
export const layers=['底妆','眼妆','前发','发色','装饰'];
const hex=(n:number)=>Math.min(255,Math.max(0,Math.round(n))).toString(16).padStart(2,'0');
export function encodeArt(strokes:Stroke[]){
  if(!strokes.length)return '';
  return '1:'+strokes.map(s=>''+s.layer+Number(s.fill)+s.nib+s.opacity+s.color.slice(1).toLowerCase()+
    s.points.map(([x,y])=>hex(x)+hex(y)).join('')).join('.');
}
export function decodeArt(value?:string):Stroke[]{
  if(!validArt(value))return [];
  return value.slice(2).split('.').map(s=>{
    const points:Point[]=[];
    for(let i=10;i<s.length;i+=4)points.push([parseInt(s.slice(i,i+2),16),parseInt(s.slice(i+2,i+4),16)]);
    return {layer:+s[0],fill:s[1]==='1',nib:+s[2],opacity:+s[3],color:'#'+s.slice(4,10),points};
  });
}
export function curve({points:p,fill}:Stroke){
  let d='M'+p[0];
  for(let i=1;i<p.length-1;i++){
    d+='Q'+p[i]+' '+(p[i][0]+p[i+1][0])/2+','+(p[i][1]+p[i+1][1])/2;
  }
  return d+(p.length===1?'l.01 0':'L'+p[p.length-1])+(fill?'Z':'');
}
export function drawLayer(ctx:CanvasRenderingContext2D,strokes:Stroke[],layer:number){
  ctx.save();
  ctx.lineJoin=ctx.lineCap='round';
  if(layer===3)ctx.globalCompositeOperation='source-atop';
  for(const stroke of strokes)if(stroke.layer===layer){
    ctx.globalAlpha=stroke.opacity/4;
    ctx.strokeStyle=ctx.fillStyle=stroke.color;
    ctx.lineWidth=widths[stroke.nib];
    const path=new Path2D(curve(stroke));
    if(stroke.fill)ctx.fill(path);
    else ctx.stroke(path);
  }
  ctx.restore();
}
// Remove redundant samples while retaining tapers and sharp turns.
export function simplify(points:Point[]):Point[]{
  if(points.length<3)return points;
  const keep=new Set([0,points.length-1]),todo=[[0,points.length-1]];
  while(todo.length){
    const [first,last]=todo.pop()!,[x,y]=points[first];
    const dx=points[last][0]-x,dy=points[last][1]-y;
    let best=.85,at=0;
    for(let i=first+1;i<last;i++){
      const u=points[i][0]-x,v=points[i][1]-y;
      const t=Math.min(1,Math.max(0,(u*dx+v*dy)/(dx*dx+dy*dy||1)));
      const distance=Math.hypot(u-t*dx,v-t*dy);
      if(distance>best){best=distance;at=i}
    }
    if(at){keep.add(at);todo.push([first,at],[at,last])}
  }
  return points.filter((_,i)=>keep.has(i));
}
export function transformStroke(s:Stroke,dx:number,dy:number,scale=1,angle=0):Stroke{
  const center=(n:number)=>s.points.reduce((sum,p)=>sum+p[n],0)/s.points.length;
  const x=center(0),y=center(1),c=Math.cos(angle)*scale,k=Math.sin(angle)*scale;
  return {...s,points:s.points.map(([u,v])=>[x+dx+c*(u-x)-k*(v-y),y+dy+c*(v-y)+k*(u-x)])};
}
