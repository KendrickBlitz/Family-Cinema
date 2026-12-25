import * as T from 'three';
import { portrait, eyeScale, jawScale, shadows, lipColors, hairColors, irisColors, skinTones } from './avatarTones';
export { portrait } from './avatarTones';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Seated coordinates, metres. All rigid pieces sharing a finish are batched.
// Face geometry stays shared. Only painted skin uses a separate texture.
type P = [number,number,number];
type Row = [y:number,w:number,d:number,z:number,shade?:number];
type Geometry = T.BufferGeometry;
const pi = Math.PI, tau = 2*pi;
const power = (n:number,p:number)=>Math.sign(n)*Math.abs(n)**p;
type Look=ReturnType<typeof portrait>;

// Coordinates in the portrait plane. Project the ink onto the cheek curve
// so the brow, sclera and iris remain separate even in three-quarter views.
export function jaw(look:Look):Row[]{
  const {shape}=look;
  const w=[.181,.193,.157,.172][shape];
  const rows:Row[]=[
    [-.011,.001,.002,-.015],[-.006,w*.32,.055,-.02],[.004,w*.54,.09,-.023],[.024,w*.82,.125,-.02],
    [.055,w,.150,-.008],[.083,(w+.197)*.5,.167,-.003],[.117,.194,.176,0],
    [.157,.197,.179,0],[.202,.195,.177,0],[.242,.19,.17,.003],
    [.285,.176,.151,.006],[.322,.149,.125,.009],[.35,.11,.091,.01],
    [.374,.046,.04,.008],[.38,.001,.001,0]
  ];
  if(!look.faceCut&&!look.faceWidth&&!look.faceLength&&!look.chin&&!look.cheek)return rows;
  const {wide,long,point,round}=jawScale(look);
  for(const row of rows){
    const y=row[0],lower=1-T.MathUtils.smoothstep(y,.03,.155);
    const chin=1-T.MathUtils.smoothstep(y,.004,.062);
    const cheek=Math.exp(-(((y-.076)/.037)**2));
    row[0]=y-Math.max(0,.137-y)*(long-1);
    row[1]*=1+(wide-1)*lower+point*chin+round*cheek;
  }
  // Ease extreme width/cheek combinations back into the temple and
  // prevent a narrow band above a wide chin (including on the beard).
  for(let i=6;i>=3;i--)rows[i][1]=Math.min(rows[i][1],rows[i+1][1]+.003);
  for(let i=3;i<=6;i++)rows[i][1]=.25*rows[i-1][1]+.5*rows[i][1]+.25*rows[i+1][1];
  return rows;
}

export function skinDepth(rows:Row[],shape:number,x:number,y:number){
  const index=rows.findIndex(row=>row[0]>=y);
  const i=index<0?rows.length-1:Math.max(1,index),lo=rows[i-1],hi=rows[i];
  const t=T.MathUtils.clamp((y-lo[0])/(hi[0]-lo[0]),0,1),p=shape===1?.93:.985;
  const w=T.MathUtils.lerp(lo[1],hi[1],t),d=T.MathUtils.lerp(lo[2],hi[2],t);
  return T.MathUtils.lerp(lo[3],hi[3],t)-d*Math.max(0,1-(Math.abs(x)/w)**(2/p))**(p/2);
}

export const hairTops=[.41,.409,.414,.43,.419,.406,.393,.411,.423] as const;
export function hairPoint(style:number,a:number,y:number,offset=0):P{
  const top=hairTops[style],long=style===8,bob=style===2,curl=style===3;
  const h=Math.max(0,y-.18)/(top-.18);
  const r=Math.sqrt(Math.max(0,1-h*h));
  const curlWave=curl?.015+.009*Math.sin(14*a+2*Math.sin(y*40)):0;
  const flare=long?.021*T.MathUtils.smoothstep(-y,.04,.16):0;
  const taper=T.MathUtils.smoothstep(-y,-.15,.1);
  const short=!long&&!bob&&!curl;
  const temple=short?.012*T.MathUtils.smoothstep(-y,-.184,-.082):0;
  const w=.215+curlWave+flare+(style===6?-.004:0)-temple;
  const sweep=long?1-T.MathUtils.smoothstep(Math.abs(a),1.08,1.6):0;
  const d=.198+(curl?.012:0)-(long?.099-.083*sweep:.012)*taper;
  // The nape ends above the collar. Only the side locks drape over
  // the shoulders, keeping the front of the neck clear when looking up.
  return [(w*r+offset)*Math.sin(a),y,(long?.032-.076*sweep:0)*taper-(d*r+offset)*Math.cos(a)];
}

function tint(g:Geometry,hex:string,shade?:(x:number,y:number,z:number)=>number){
  const col = new T.Color(hex), p = g.attributes.position;
  const colors = new T.BufferAttribute(new Float32Array(p.count*3),3);
  for(let i=0;i<p.count;i++){
    const k = shade?.(p.getX(i),p.getY(i),p.getZ(i))??1;
    colors.setXYZ(i,k*col.r,k*col.g,k*col.b);
  }
  g.deleteAttribute('uv');
  g.setAttribute('color',colors);
  return g;
}

function batch(parts:Geometry[]){
  const mesh = mergeGeometries(parts);
  for(const g of parts)g.dispose();
  return mesh;
}

// A closed ring has no UV seam. The first column points at the screen.
function surface(cols:number,rows:number,point:(a:number,i:number)=>P,closed=true){
  const positions:number[]=[], indices:number[]=[];
  const step=closed?cols:cols+1;
  for(let i=0;i<rows;i++)for(let j=0;j<step;j++){
    positions.push(...point(j/cols,i));
    if(i && j<cols){
      const b=i*step+j, c=i*step+(j+1)%step;
      indices.push(b-step,b,c,c,c-step,b-step);
    }
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

// A rig holds at most one geometry per customized part. Avoid a global
// cartesian product of every face/eye/colour combination ever seen.
export type DetailMeshes=Map<string,{signature:string;geometry:Geometry}>;
export function avatarShapes(fine:boolean){
  const n=fine?48:24;
  const white='#ffffff';
  function shell(rows:Row[],hex=white,p=.9,deform?:(x:number,y:number,z:number,a:number)=>P){
    const g=surface(n,rows.length,(u,i)=>{
      const [y,w,d,cz]=rows[i],a=tau*u;
      const x=power(Math.sin(a),p)*w,z=cz-power(Math.cos(a),p)*d;
      return deform?deform(x,y,z,a):[x,y,z];
    });
    tint(g,hex);
    const colors=g.attributes.color;
    for(let i=0;i<colors.count;i++){
      const k=rows[Math.floor(i/n)][4]??1;
      colors.setXYZ(i,colors.getX(i)*k,colors.getY(i)*k,colors.getZ(i)*k);
    }
    return g;
  }
  function oval(x:number,y:number,z:number,w:number,h:number,d:number,color:string,angle=0){
    const g=new T.SphereGeometry(1,fine?18:10,fine?12:7);
    tint(g,color,(_,v)=>.93+v*.12);
    return g.scale(w,h,d).rotateZ(angle).translate(x,y,z);
  }
  function line(pts:P[],radius:number,color:string,closed=false){
    const curve=new T.CatmullRomCurve3(pts.map(v=>new T.Vector3(...v)),closed);
    return tint(new T.TubeGeometry(curve,(fine?4:2)*pts.length,radius,fine?7:4,closed),color);
  }
  function loop(x:number,y:number,z:number,w:number,h:number,r:number,color:string){
    return line(Array.from({length:12},(_,i)=>[x+w*Math.cos(tau*i/12),y+h*Math.sin(tau*i/12),z]),r,color,true);
  }
  // Soft, tapering locks rather than separate round beads.
  function lock(pts:P[],width:number,depth:number,color:string){
    const curve=new T.CatmullRomCurve3(pts.map(v=>new T.Vector3(...v)));
    const steps=fine?13:7;
    return tint(surface(fine?12:8,steps+1,(u,i)=>{
      const t=i/steps,at=curve.getPoint(t),v=curve.getTangent(t);
      const side=new T.Vector3(-v.y,v.x,0).normalize();
      const profile=Math.max(.003,Math.sin(pi*t)**.62)*(1.37-.81*t);
      at.addScaledVector(side,width*profile*Math.sin(u*tau));
      at.z+=depth*profile*Math.cos(u*tau);
      return [at.x,at.y,at.z];
    }),color);
  }
  const fixed:Record<string,Geometry>={};
  function set(key:string,...parts:Geometry[]){fixed[key]=batch(parts)}
  function face(look:Look,covered:boolean){
    const {skin:tone,shape}=look,skin=skinTones[tone];
    const rows=jaw(look),exponent=shape===1?.93:.985;
    const skull=shell(rows,skin,exponent);
    // Feather a little warmth into the cheek and a contact shade under
    // the jaw using existing vertices. No floating blush discs in profile.
    const {position,color}=skull.attributes;
    const blush=new T.Color(look.blush===3?'#ef577d':'#ff8273');
    for(let i=0;i<position.count;i++){
      const x=Math.abs(position.getX(i)),y=position.getY(i),z=position.getZ(i);
      const cheek=z<-.055?Math.exp(-(((x-.099)/.05)**2+((y-.092)/.031)**2)):0;
      const shade=.82+.18*T.MathUtils.smoothstep(y,.004,.065);
      color.setXYZ(i,color.getX(i)*shade*(1+.04*cheek),color.getY(i)*shade*(1-.17*cheek),
        color.getZ(i)*shade*(1-.11*cheek));
      if(look.blush){
        const mix=(look.blush===1?.39:.76)*cheek;
        color.setXYZ(i,T.MathUtils.lerp(color.getX(i),blush.r,mix),T.MathUtils.lerp(color.getY(i),blush.g,mix),
          T.MathUtils.lerp(color.getZ(i),blush.b,mix));
      }
    }
    const parts=[skull];
    if(!covered)for(const s of [-1,1]){
      parts.push(oval(s*.195,.13,0,.024,.036,.021,skin),
        oval(s*.204,.129,-.015,.01,.017,.008,'#ad6252'));
    }
    // Interpolate the same cross-sections used for the cheek. Keep marks
    // on the skin as the user narrows the chin or fills out the cheeks.
    const depth=(x:number,y:number)=>skinDepth(rows,shape,x,y);
    if(look.freckles)for(const s of [-1,1]){
      for(const [x,y] of [[.075,.097],[.095,.091],[.11,.101],[.125,.089],[.087,.106],[.114,.08]].slice(0,3*look.freckles)){
        parts.push(oval(s*x,y,depth(x,y)-.002,.003,.003,.0025,tone>3?'#613526':'#aa6550'));
      }
    }
    if(look.beautyMark){
      const x=look.beautyMark===1?-.108:.108;
      parts.push(oval(x,.074,depth(x,.074)-.002,.0045,.0045,.003,'#693c30'));
    }
    const size=1+.15*look.noseSize,ink=tone>3?'#442221':'#754232';
    if(look.nose===0){
      const nose=surface(1,2,(u,i)=>[size*(-.009+.01*u+.008*i*(1-u)),.105+size*(i-.5)*.015,-.178-.003*i],false);
      parts.push(tint(nose,ink));
    }else if(look.nose===1){
      parts.push(oval(0,.105,-.179,.007*size,.0055*size,.003,ink));
    }else if(look.nose===2){
      parts.push(line([[0,.106+.01*size,-.182],[.006*size,.101,-.18],[-.007*size,.106-.01*size,-.18]],.0027*size,ink));
    }
    return batch(parts);
  }
  function beard(look:Look){
    const {shape,beard:style,color}=look;
    const hair=hairColors[color],parts:Geometry[]=[];
    const rows=jaw(look);
    if(style>=2){
      // Follow the same rings as the jaw instead of drawing a flat chin patch.
      const limit=style===3?7:5;
      parts.push(tint(surface(n,limit+1,(u,i)=>{
        const a=(u-.5)*pi*1.25,y=rows[i][0];
        const p=shape===1?.93:.985;
        const top=style===3?.024+.108*T.MathUtils.smoothstep(Math.abs(a),.65,1.5):.031;
        const yy=Math.max(rows[0][0],Math.min(y,top));
        const j=Math.max(1,rows.findIndex(r=>r[0]>=yy));
        const lo=rows[j-1],hi=rows[j],t=(yy-lo[0])/(hi[0]-lo[0]);
        const size=(k:1|2|3)=>T.MathUtils.lerp(lo[k],hi[k],t);
        const taper=style===2?.19:1;
        return [(size(1)+.004)*power(Math.sin(a*taper),p),yy-.001,
          size(3)-(size(2)+.005)*power(Math.cos(a*taper),p)];
      },false),hair));
    }
    if(style!==2)for(const s of [-1,1]){
      // Follow the upper lip on short faces, leaving the smile unobstructed.
      const lift=Math.max(0,look.mouthHeight*.005-look.faceLength*.0039-.003)*.63;
      const points:P[]=[[.002,.083],[.028,.082],[.049,.075]].map(([x,y])=>
        [s*x,y+lift,skinDepth(rows,shape,x,y+lift)-.006]);
      parts.push(line(points,.0065,hair));
    }
    return batch(parts);
  }
  function eyes(look:Look,closed=false){
    const {eyes:style,spacing,irisColor}=look;
    const size=eyeScale(look),angle=size.angle*pi/180,cos=Math.cos(angle),sin=Math.sin(angle);
    const parts:Geometry[]=[],ink='#211821';
    const detail=fine?22:12;
    for(const side of [-1,1]){
      const cx=(.078+spacing*.0055)*side;
      function project(x:number,y:number,layer:number):P{
        const px=cx+cos*x*size.x-side*sin*y*size.y;
        const py=cos*y*size.y+side*sin*x*size.x;
        return [px,py,-.188+px*px*1.97-layer*.0015];
      }
      // Always advance from left to right in model space for consistent winding.
      function patch(color:string,layer:number,width:number,fn:(x:number,t:number)=>[number,number]){
        parts.push(tint(surface(detail,2,(u,t)=>{
          const x=(u*2-1)*width;
          const [px,py]=fn(x,t);
          return project(px,py,layer);
        },false),color));
      }
      function irisFill(rx:number,ry:number,cx:number,cy:number){
        // A few horizontal strips produce a soft upper tint without a texture.
        const rows=look.irisShade?6:2;
        const g=surface(detail,rows,(u,i)=>{
          const q=2*u-1;
          return project(cx+q*rx,cy+(2*i/(rows-1)-1)*ry*Math.sqrt(Math.max(0,1-q*q)),style===0?2:1);
        },false);
        tint(g,irisColors[irisColor]);
        const attr=g.attributes.color;
        for(let i=0;i<attr.count&&look.irisShade;i++){
          const t=Math.floor(i/(detail+1))/(rows-1),k=look.irisShade===1?1.17-.69*t:1.25-1.14*t;
          attr.setXYZ(i,attr.getX(i)*k,attr.getY(i)*k,attr.getZ(i)*k);
        }
        parts.push(g);
      }
      function disc(x:number,y:number,rx:number,ry:number,color:string,layer:number){
        patch(color,layer,rx,(q,t)=>[q+x,y+(2*t-1)*ry*Math.sqrt(Math.max(0,1-(q/rx)**2))]);
      }
      if(closed){
        patch(ink,2,.033,(x,t)=>[x,-.008+.007*(x/.033)**2+t*.007]);
        continue;
      }
      if(style===3){
        patch(ink,1,.038,(x,t)=>[x,.011-.021*(x/.038)**2+t*.008]);
        continue;
      }
      const dot=style===0,round=look.eyeCut===1,almond=look.eyeCut===2;
      const w=dot?.019:round?.033:almond?.047:style===2?.041:.044;
      const bottom=dot||round||almond?0:-.030;
      const rise=dot?.026:round?.033:almond?.027:.068;
      const profile=(x:number)=>Math.max(0,1-(x/w)**2);
      const arc=(x:number)=>bottom+rise*Math.sqrt(profile(x));
      const lower=(x:number)=>round||dot?-arc(x):almond?-.022*profile(x):bottom;
      const cxI=dot||round?0:-side*.003;
      if(dot){
        disc(0,0,.019,.026,ink,1);
        irisFill(.012*size.iris,.008*size.iris,0,-.012);
      }else{
        patch(round?ink:'#fffaf2',0,w,(x,t)=>[x,t?arc(x):lower(x)]);
        // Keep the ink rim visible at maximum iris size, including the vertical offset.
        const radius=(round?.029:almond?.021:.028)*size.iris;
        irisFill(radius,almond?.89*radius:radius,cxI,.001);
        disc(cxI,.004,(almond?.012:.015)*size.iris,(almond?.013:.017)*size.iris,'#151628',2);
      }
      const x=cxI+(dot?.005:.008),y=dot?.009:.013,r=dot?.004:.006;
      if(look.shine===2){
        disc(x,y,r*1.45,r*.46,white,3);
        disc(x,y,r*.46,r*1.55,white,4);
      }else if(look.shine!==3){
        disc(x,y,r,r,white,3);
        if(look.shine===0)disc(cxI-.004,-.003,.0026,.0026,white,3);
      }
      if(look.eyeShadow){
        patch(shadows[look.eyeShadow],1,w*.94,(x,t)=>[x,arc(x)-.002+t*.011]);
      }
      if(!dot)parts.push(line(Array.from({length:detail+1},(_,i)=>{
        const a=pi*i/detail;
        return project(w*Math.cos(a),bottom+rise*Math.sin(a),3);
      }),.0042,ink));
      if(look.lid){
        const h=bottom+rise+.013+look.lidOffset*.004;
        parts.push(line([project(-w*.61,h-.007,2),project(0,h,2),project(w*.61,h-.007,2)],
          look.lid===1?.0019:.0033,ink));
      }
      for(let j=0;j<look.upperLash;j++){
        const x=w*(.72-.24*j),y=arc(x);
        parts.push(line([project(side*x,y,3),project(side*(x+.009-j*.002),y+.004,3),
          project(side*(x+.019-j*.005),y+.012+j*.001,3)],.0035,ink));
      }
      for(let j=0;j<look.lowerLash;j++){
        const x=w*(.87-.25*j),y=lower(x);
        parts.push(line([project(side*x,y+.001,2),project(side*(x+.006-j*.002),y-.007,2)],.0024,ink));
      }
    }
    return batch(parts);
  }
  function eyebrows(look:Look){
    const [inner,middle,outer,r]=[
      [.216,.216,.216,.005],[.214,.226,.219,.004],
      [.214,.222,.22,.003],[.206,.224,.239,.0046]
    ][look.brows];
    const w=1+.11*look.browWidth,tilt=.005*look.browTilt;
    return batch([-1,1].map(s=>{
      const point=(x:number,y:number):P=>{
        const px=.074+(x-.074)*w;
        return [s*px,y,-.184+px*px*2.18+Math.max(0,y-.218)*.21];
      };
      return line([point(.032,inner-tilt),point(.071,middle+.005*look.browCurve),
        point(.117,outer+tilt)],r*(1+.18*look.browWeight),'#3e2324');
    }));
  }
  const hairHighlights=['#423954','#874634','#bd7352','#f1c885','#949ac8','#e99cb6'];
  function haircut(style:number,color:number,custom:boolean){
    const hair=hairColors[color],highlight=hairHighlights[color];
    const base:Geometry[]=[],free:Geometry[]=[];
    const long=style===8,bob=style===2,curl=style===3;
    const top=hairTops[style];
    // Y of the fringe at each azimuth, continuing into the side and nape.
    function edge(a:number){
      const k=Math.abs(a);
      const fringe=[
        .267+.014*Math.sin(3*a)-.02*Math.cos(5*a)+.018*Math.abs(Math.sin(9*a)),
        .305-.08*Math.abs(Math.sin(a-.58))**1.6,
        .224+.022*Math.exp(-(((a-.3)/.078)**2))+.005*Math.sin(16*a),
        .257-.017*Math.cos(15*a)+.008*Math.sin(7*a),
        .213+.126*Math.exp(-k*3.2)-.008*Math.sin(a*6),
        .312-.04*k+.009*Math.sin(5*a),
        .285-.018*k,
        .263+.032*Math.sin(4*a)+.014*Math.cos(10*a),
        .341-.106*Math.abs(a+.44)-.023*Math.max(0,-a-.44)
      ][style];
      const side=T.MathUtils.smoothstep(k,.71,long||bob?1.09:1.5);
      const back=long?-.107+.069*T.MathUtils.smoothstep(k,1.05,1.48)+.083*T.MathUtils.smoothstep(k,1.61,2.26)+.007*Math.sin(a*11)+.005*Math.cos(a*15):
        bob?.002+.009*Math.cos(10*a):curl?.061:.083;
      return T.MathUtils.lerp(custom?.331:fringe,back,side);
    }
    const point=(a:number,y:number,offset=0)=>hairPoint(style,a,y,offset);
    // Return the perimeter under the shell to give bangs and tips thickness.
    const steps=fine?19:12;
    const scalp=surface(fine?80:48,steps+2,(u,i)=>{
      const a=(u-.5)*tau,t=Math.max(0,i-1)/steps;
      const y=T.MathUtils.lerp(edge(a),top,Math.sin(t*pi/2));
      return point(a,y+(i===0?.011:0),i===0?-.062:0);
    });
    base.push(tint(scalp,hair,(_,y)=>y<.04?.62:1));
    if(bob)base.push(oval(0,.096,.088,.188,.102,.089,hair));
    if(curl){
      for(const s of [-1,1])for(let i=0;i<3;i++){
        base.push(oval(s*(.189+i*.013),.222-i*.057,-.06+i*.025,.044,.047,.055,hair));
      }
      for(let i=-2;i<=2;i++){
        const [x,y,z]=point(i*.305,.287+.012*Math.cos(3*i));
        free.push(oval(x,y,z+.017,.046,.042,.043,hair));
      }
    }
    if(style===1)base.push(lock([[0,.165,.13],[-.056,.057,.137],[-.121,-.044,.134],[-.105,-.119,.11]],.072,.052,hair));
    if(style===7)for(const s of [-1,1]){
      base.push(oval(s*.211,.19,.059,.034,.037,.042,'#c45b51'),
        lock([[s*.206,.202,.062],[s*.246,.128,.049],[s*.261,.012,.056],[s*.239,-.079,.037]],.05,.057,hair));
    }
    // Graphic streaks stay tangent to the same surface as the hairline.
    for(const [start,end] of [[-.94,-.83],[-.76,-.59],[.35,.49],[.54,.87]]){
      free.push(tint(surface(6,2,(u,i)=>{
        const a=T.MathUtils.lerp(start,end,u)+i*.045;
        const y=top-.102-.021*a*a+.014*i+.006*u;
        return point(a,Math.max(edge(a)+.007+i*.012,y),.0027);
      },false),highlight));
    }
    if(long||style===1||style===4)for(const s of [-1,1]){
      free.push(tint(surface(18,2,(u,i)=>{
        const a=(long?-.44:style===1?.58:0)*(1-u)+s*.93*u;
        return point(a,edge(a)+.019*(1-u)+i*.003,.003);
      },false),hair,()=>.5));
    }
    return {hair:batch(base),fringe:batch(free)};
  }
  const outline='#2a2232';
  set('glasses',loop(-.079,.156,-.19,.065,.055,.006,outline),loop(.079,.156,-.19,.065,.055,.006,outline),
    line([[-.02,.157,-.19],[0,.164,-.19],[.02,.157,-.19]],.005,outline),
    ...[-1,1].map(s=>oval(s*.143,.163,-.196,.006,.003,.002,'#d9bd8f')));
  for(const shades of [false,true]){
    const parts=[line([[-.023,.162,-.193],[0,.167,-.194],[.023,.162,-.193]],.005,outline)];
    for(const side of [-1,1]){
      const cx=side*.079;
      const points:P[]=Array.from({length:24},(_,j)=>{
        const a=tau*j/24;
        return [cx+.063*power(Math.cos(a),.42),.157+.051*power(Math.sin(a),.42),-.193];
      });
      parts.push(line(points,shades?.007:.005,outline,true),
        oval(side*.132,.175,-.2,.008,.003,.002,'#d9bd8f'));
      if(shades){
        parts.push(tint(surface(24,3,(u,i)=>{
          const [x,y]=points[(24-Math.round(u*24))%24];
          const r=[0,.92,1][i];
          return [cx+(x-cx)*r,.157+(y-.157)*r,-.2+.007*r*r];
        }),'#263042',(_,y)=>.4+(y-.11)*12),
          line([[cx+.012,.17,-.2],[cx+.024,.183,-.2]],.003,'#8996a9'));
      }
    }
    set(shades?'sun':'square',...parts);
  }
  set('grin',line([[-.037,.01,.003],[-.024,-.005,.001],[0,-.011,0],[.024,-.005,.001],[.037,.01,.003]],.0035,outline));
  set('calm',line([[-.023,0,.002],[0,0,0],[.023,0,.002]],.0035,outline));
  set('cat',line([[-.034,.004,.003],[-.02,-.006,0],[0,.001,0],[.02,-.006,0],[.034,.004,.003]],.0035,outline));
  set('smile',line([[-.032,.005,.003],[-.017,-.003,.001],[0,-.005,0],[.017,-.003,.001],[.032,.005,.003]],.0035,outline));
  set('mouth',oval(0,0,0,.031,.022,.006,'#572633'),oval(0,-.009,-.003,.021,.01,.005,'#ee8382'));

  const shirt:Row[]=[
    [-.021,.157,.107,0,.55],[-.012,.184,.133,0,.72],[.032,.2,.148,0,.85],
    [.105,.193,.147,0,.94],[.216,.199,.155,0],[.297,.217,.16,0],
    [.329,.235,.157,0],[.349,.231,.152,0],[.365,.22,.145,0],
    [.386,.179,.127,0],[.402,.13,.108,0],[.415,.086,.087,0],[.415,0,0,0]];
  const scoop=(x:number,y:number,z:number):P=>[x,y-.022*Math.max(0,z/.15)-.043*Math.max(0,-z/.12)-.036*Math.max(0,-z/.15)*(1-Math.min(1,Math.abs(x)/.095)),z];
  set('jersey',shell(shirt,white,.82),
    shell([[-.012,.19,.14,0,.56],[.001,.2,.149,0,.66],[.035,.202,.151,0,.91]],white,.82),
    shell([[.375,.132,.153,0,.43],[.393,.133,.151,0,.79],[.414,.113,.141,0],[.42,.078,.077,0,.55]],white,.9,scoop));
  set('trim',shell([[.392,.136,.156,0,.65],[.396,.134,.155,0,.9],[.402,.129,.154,0]],white,.9,scoop),
    shell([[.004,.204,.153,0,.66],[.009,.205,.155,0,.8]],white,.82));
  // The sleeve rolls into the sloping yoke. Return the hem under the
  // fabric so a raised arm never reveals a hollow cylinder at the cuff.
  set('sleeve',shell([[-.134,.048,.048,0,.43],[-.171,.061,.066,0,.5],
    [-.182,.081,.088,0,.61],[-.18,.087,.094,0,.88],[-.163,.087,.094,0],
    [-.085,.08,.091,0],[-.025,.077,.09,0],[.001,.073,.086,0],
    [.023,.064,.076,0],[.041,.049,.06,0],[.053,.026,.04,0],[.057,.001,.001,0]],white,.96));
  // Wrap a continuous half-pattern from the chest to the back without an
  // atlas seam on the shoulders. Leave margin for minification filtering.
  for(const id of ['jersey','sleeve']){
    const p=fixed[id].attributes.position;
    const uv=new T.Float32BufferAttribute(new Float32Array(p.count*2),2);
    for(let i=0;i<p.count;i++){
      const y=p.getY(i);
      const u=id==='sleeve'?.5+p.getZ(i)/.194:Math.atan2(Math.abs(p.getX(i)),-p.getZ(i))/pi;
      const v=id==='jersey'? 6+(.42-y)*399 : 195+(.075-y)*219;
      uv.setXY(i,u,1-v/256);
    }
    fixed[id].setAttribute('uv',uv);
  }
  set('band',shell([[-.179,.088,.095,0,.78],[-.171,.088,.095,0],[-.169,.087,.094,0,.84]],white,.96));
  // Sweep one trouser leg around the bend. A shared section at each end
  // of the arc keeps a smooth silhouette from the seat down to the cuff.
  const legs:Geometry[]=[];
  const path=[[.066,-.091,.077,0],[.071,-.173,.097,0],[.069,-.32,.089,0]];
  for(let i=0;i<=6;i++){
    const a=pi*i/12;
    path.push([-.037+.105*Math.cos(a),-.448-.105*Math.sin(a),.083-i*.002,a]);
  }
  path.push([-.147,-.553,.068,pi/2],[-.213,-.553,.065,pi/2]);
  for(const s of [-1,1]){
    const x=s*.109;
    legs.push(tint(surface(n,path.length,(u,i)=>{
      const [y,z,r,angle]=path[i],v=r*Math.cos(tau*u);
      return [x-r*Math.sin(tau*u),y+v*Math.cos(angle),z-v*Math.sin(angle)];
    }),'#383a50',(_,y,z)=>.64+.36*T.MathUtils.smoothstep(-z,.19,.48)-.13*T.MathUtils.smoothstep(-y,.14,.21)),
      shell([[-.307,.082,.138,-.603],[-.281,.083,.14,-.603],[-.261,.077,.133,-.6],
        [-.246,.073,.116,-.586],[-.226,.072,.083,-.553],[-.189,.071,.079,-.553],
        [-.187,.06,.061,-.553]],'#303342',.77).translate(x,0,0),
      shell([[-.325,.001,.001,-.603],[-.323,.079,.134,-.603],[-.316,.085,.142,-.603],
        [-.297,.085,.142,-.603],[-.294,.082,.14,-.603]],'#e9e4de',.77).translate(x,0,0),
      // Follow the instep from the toe box up to the ankle.
      ...[.28,.72].map(t=>{
        const y=-.246+.02*t,z=-.702+.066*t;
        return line([[x-.036,y,z+.003],[x-.018,y,z-.003],[x,y,z-.004],
          [x+.018,y,z-.003],[x+.036,y,z+.003]],.0035,'#c6c9d7');
      }),
      shell([[-.209,.072,.082,-.553],[-.2,.072,.081,-.553]],'#686984',.77).translate(x,0,0));
  }
  legs.push(shell([[-.022,.126,.102,-.181,.68],[.013,.183,.126,-.167],[.086,.193,.139,-.166],[.145,.176,.129,-.161]],'#383a50'));
  set('legs',...legs);
  const crown:Row[]=[[.244,.199,.187,0,.58],[.251,.214,.202,0,.83],[.27,.216,.204,0,.94],
    [.305,.211,.201,.002],[.334,.201,.192,.004],[.36,.184,.176,.005],[.384,.158,.151,.005],[.405,.12,.115,.005],
    [.418,.078,.073,.005],[.424,.041,.041,.005],[.426,.001,.001,0]];
  // Raised panels follow the crown profile. Small ventilation eyelets are
  // included only in the detailed mesh; both use the same base silhouette.
  const seams=Array.from({length:6},(_,j)=>{
    const a=tau*(j+.5)/6;
    return line(crown.slice(1).map(([y,w,d,z])=>[power(Math.sin(a),.94)*w,y,z-power(Math.cos(a),.94)*d]),.0022,'#aaaab2');
  });
  if(fine)for(const a of [1.1,-1.1,2.04,-2.04]){
    const x=power(Math.sin(a),.94)*.186,z=.005-power(Math.cos(a),.94)*.178;
    seams.push(oval(x,.36,z,.008,.007,.008,'#a5a5ac'),oval(x*1.018,.362,z*1.018,.005,.005,.005,'#3b3e4b'));
  }
  set('cap',shell(crown,white,.94),...seams,
    oval(0,.425,.004,.02,.011,.02,'#bcbcc2'),
    shell([[.248,.214,.204,0,.7],[.257,.217,.205,0,.92]],white,.94));

  // Evaluate the same superellipse used for the torso and cap shell.
  // Three separate tangent planes used to float above the outer edges.
  function patch(id:string,rows:Row[],power:number,cx:number,cy:number,width:number,front=true){
    const across=fine?12:8;
    // Match the vertical breaks of the jersey. A wider print spanning two
    // segments otherwise cuts through the high point of the chest.
    const breaks=rows.map(r=>r[0]).filter(y=>y>cy-width/2&&y<cy+width/2).reverse();
    const heights=[cy+width/2,...breaks,cy-width/2];
    const g=new T.PlaneGeometry(width,width,across,heights.length-1);
    if(front)g.rotateY(pi);
    g.translate(cx,cy,0);
    const p=g.attributes.position;
    for(let i=0;i<p.count;i++){
      const x=p.getX(i),y=heights[Math.floor(i/(across+1))];
      p.setY(i,y);
      g.attributes.uv.setY(i,.5+(y-cy)/width);
      const j=rows.findIndex(r=>r[0]>=y);
      const a=rows[j-1],b=rows[j],t=(y-a[0])/(b[0]-a[0]);
      const [w,d,z]=[1,2,3].map(k=>T.MathUtils.lerp(a[k]!,b[k]!,t));
      const radius=d*Math.pow(1-Math.pow(Math.abs(x)/w,2/power),power/2);
      p.setZ(i,z+(front?-1:1)*(radius+(fine?.0022:.0035)));
    }
    g.computeVertexNormals();
    fixed[id]=g;
  }
  patch('chestLogo',shirt,.82,0,.202,.275);
  patch('backLogo',shirt,.82,0,.213,.266,false);
  patch('capLogo',crown,.94,0,.329,.111);
  // Crown follows the temples, with a swept bill and rounded edge.
  const brim=surface(n,7,(u,i)=>{
    const a=tau*u,r=[.001,.9,1,1,.96,.82,.001][i];
    const x=.199*power(Math.sin(a),.84)*r;
    return [x,.253+[0,0,.004,.014,.019,.02,.02][i]-.033*(x/.199)**2,-.171-.132*power(Math.cos(a),.84)*r];
  });
  set('bill',tint(brim,'#dfddea',(_,y)=>y<.236?.75:1));
  const edge:P[]=Array.from({length:17},(_,j)=>{
    const a=(j/16-.5)*pi;
    const x=.199*power(Math.sin(a),.84);
    return [x,.262-.033*(x/.199)**2,-.171-.132*power(Math.cos(a),.84)];
  });
  set('strap',line([[-.087,.269,.19],[0,.269,.206],[.087,.269,.19]],.009,white),
    oval(.039,.269,.206,.011,.013,.004,'#868891'),
    line(edge,.0029,white),oval(0,.432,.004,.014,.006,.014,'#dbdbe6'));
  set('beanie',shell([[.241,.203,.201,0,.64],[.269,.212,.202,.004],[.32,.211,.198,.008],[.344,.206,.19,.012],
    [.368,.193,.179,.016],[.39,.173,.161,.021],[.41,.148,.136,.027],
    [.426,.12,.109,.032],[.439,.083,.077,.036],[.446,.045,.042,.037],[.448,.001,.001,.035]],white,.96),
    shell([[.229,.204,.199,0,.49],[.235,.222,.209,0,.69],[.243,.225,.214,0,.87],
      [.287,.223,.214,0,.93],[.296,.217,.21,.002],[.297,.206,.198,.003,.52]],white,.93),
    ...Array.from({length:fine?36:18},(_,j)=>{
      const a=tau*j/(fine?36:18);
      return oval(.223*power(Math.sin(a),.93),.264,-.213*power(Math.cos(a),.93),.0037,.029,.0037,'#ecebec');
    }));
  set('headband',shell([[.232,.188,.166,0,.65],[.233,.217,.205,0,.76],[.237,.222,.211,0],
    [.26,.221,.209,0],[.265,.217,.206,0,.87],[.267,.191,.171,0,.64]],white,.87));
  set('grip',shell([[-.08,.005,.005,0],[-.076,.022,.022,0],[-.07,.024,.024,0],[.04,.024,.024,0],[.047,.021,.021,0]],'#252731'),
    shell([[.027,.024,.024,0],[.031,.026,.026,0],[.046,.026,.026,0],[.055,.018,.018,0]],'#aaaeb8'),
    shell([[.034,.0263,.0263,0],[.04,.0263,.0263,0]],'#3c4252'));
  set('stick',shell([[.049,.018,.018,0,.5],[.056,.021,.021,0,.78],[.065,.021,.021,0],
    [.268,.021,.021,0],[.278,.02,.02,0],[.287,.013,.013,0],[.291,0,0,0]],white,1));
  // Independent finite caches avoid generating a face for every outfit,
  // eye-height change or new combination of accessories in the room.
  function get(id:string,look:Look,local?:DetailMeshes):Geometry{
    const {style,shape,skin,color}=look;
    function variant(base:string,changes:number[],create:()=>Geometry){
      const custom=changes.some(Boolean);
      const signature=custom?base+':'+changes.join(':'):base;
      if(!local)return fixed[signature]??=create();
      const key=Number(fine)+signature;
      const old=local.get(id);
      if(old?.signature===key)return old.geometry;
      if(old){old.geometry.dispose();local.delete(id)}
      if(!custom)return fixed[base]??=create();
      const geometry=create();
      local.set(id,{signature:key,geometry});
      return geometry;
    }
    if(id==='glasses'){
      // The frame scales with the size slider. Keep both temple tips by
      // the ears even on the smallest frame instead of scaling into the head.
      const round=look.eyewear==='round'||look.eyewear==='none';
      const frame=round?'glasses':look.eyewear;
      const key=frame+':'+look.glassesSize;
      if(fixed[key])return fixed[key];
      const scale=1+.055*look.glassesSize;
      // Wrap both lenses and hinges back towards the temples in profile.
      // Compute in scaled coordinates so the bridge still clears the painted bangs.
      const rim=fixed[frame].clone(),vertices=rim.attributes.position;
      const wrap=(x:number)=>1.48*(x*scale)**2;
      for(let i=0;i<vertices.count;i++)vertices.setZ(i,vertices.getZ(i)+wrap(vertices.getX(i)));
      rim.computeVertexNormals();
      const hinge=round?.143:.14;
      const stems=[-1,1].map(s=>line([
        [s*hinge,round?.163:.174,(round?-.19:-.193)+wrap(hinge)],
        [s*.187/scale,.17,-.126],[s*.205/scale,.168,-.058],
        [s*.207/scale,.163,.008],[s*.204/scale,.146,.035]
      ],.005,outline));
      return fixed[key]=batch([rim,...stems]);
    }
    if(id==='smile'){
      const base=['smile','grin','calm','cat'][look.mouth];
      if(!look.lipColor)return fixed[base];
      return fixed[base+look.lipColor]??=tint(fixed[base].clone(),lipColors[look.lipColor]);
    }
    if(fixed[id])return fixed[id];
    if(id==='plainSleeve'){
      // The unlettered LVG arm samples a clean strip of the same cloth.
      const sleeve=fixed.sleeve.clone();
      const uv=sleeve.attributes.uv;
      for(let i=0;i<uv.count;i++)uv.setX(i,.05);
      return fixed[id]=sleeve;
    }
    if(id==='wrapJersey'||id==='wrapSleeve'){
      // Unfold the artwork around the body, with the join at the side
      // of the torso or the back of the sleeve.
      const torso=id==='wrapJersey';
      const wrapped=fixed[torso?'jersey':'sleeve'].toNonIndexed();
      const {position,uv}=wrapped.attributes;
      for(let i=0;i<position.count;i+=3){
        for(let j=i;j<i+3;j++){
          const angle=Math.atan2(-position.getX(j),-position.getZ(j));
          const u=(angle/tau+(torso?.25:.5)+1)%1;
          uv.setX(j,u>1-1e-6?0:u);
        }
        // A triangle touching the join must sample just one end of the atlas.
        const a=uv.getX(i),b=uv.getX(i+1),d=uv.getX(i+2);
        if(Math.max(a,b,d)-Math.min(a,b,d)>.5){
          for(let j=i;j<i+3;j++)if(uv.getX(j)<1e-6)uv.setX(j,1);
        }
      }
      return fixed[id]=wrapped;
    }
    // A diagonal on the front of the sleeve needs a left/right UV pair.
    // The normal sleeve's depth coordinate folds across the front centre.
    if(id==='sleeveLeft'||id==='sleeveRight'){
      const sleeve=fixed.sleeve.clone();
      const {position,uv}=sleeve.attributes;
      const side=id==='sleeveLeft'?-1:1;
      for(let i=0;i<position.count;i++){
        const u=.5+side*position.getX(i)/.2;
        // The back half samples an unprinted strip of the same atlas.
        uv.setXY(i,u,position.getZ(i)>.001?1-195/256:uv.getY(i));
      }
      return fixed[id]=sleeve;
    }
    if(id==='face'||id==='beard'){
      const contour=[look.faceCut,look.faceWidth,look.faceLength,look.chin,look.cheek];
      if(id==='beard'){
        if(!look.beard){
          local?.get(id)?.geometry.dispose();local?.delete(id);
          return fixed.empty??=new T.BufferGeometry();
        }
        return variant('beard'+shape+look.beard+color,[...contour,look.mouthHeight],()=>beard(look));
      }
      const covered=style===2||style===8;
      return variant('face'+shape+skin+(covered?'covered':''),[...contour,look.nose,look.noseSize,look.blush,
        look.freckles,look.beautyMark],()=>face(look,covered));
    }
    if(id==='lids')return variant('lids'+look.spacing+':'+look.eyeSize,
      [look.eyeAspect,look.eyeTilt],()=>eyes(look,true));
    if(id==='eyes'){
      const iris=look.eyes===3?0:look.irisColor;
      return variant('eyes'+[look.eyes,look.spacing,iris,look.eyeSize].join(':'),
        [look.eyeCut,look.eyeAspect,look.eyeTilt,look.irisSize,look.irisShade,look.shine,look.upperLash-(look.eyes===2?1:0),
          look.lowerLash,look.lid,look.lidOffset,look.eyeShadow],()=>eyes(look));
    }
    if(id==='brows')return variant('brows'+look.brows,
      [look.browTilt,look.browWidth,look.browWeight,look.browCurve],()=>eyebrows(look));
    if(id==='bun')return fixed['bun'+color]??=batch([
      oval(.009,.368,.041,.081,.038,.067,'#755364'),
      oval(.008,.408,.042,.084,.059,.072,hairColors[color]),
      lock([[-.043,.377,-.008],[-.018,.443,-.011],[.047,.428,-.004]],.015,.012,hairHighlights[color])
    ]);
    if(id==='hair'||id==='fringe'){
      const key=style+':'+color+(look.customFringe?':paint':'');
      if(!fixed['hair'+key]){
        const cut=haircut(style,color,look.customFringe);
        fixed['hair'+key]=cut.hair;
        fixed['fringe'+key]=cut.fringe;
      }
      return fixed[id+key];
    }
    if(!fixed['neck'+skin]){
      const tone=skinTones[skin];
      set('neck'+skin,oval(0,.406,0,.086,.114,.079,tone));
      set('upperArm'+skin,shell([[-.267,.001,.001,0],[-.258,.029,.029,0],
        [-.239,.045,.045,0],[-.219,.05,.05,0],[-.19,.05,.05,0,.85],
        [-.16,.049,.049,0,.61],[-.13,.045,.045,0,.54]],tone));
      set('arm'+skin,shell([[-.18,.035,.035,0,.86],[-.151,.038,.038,0],
        [-.06,.046,.046,0],[-.02,.049,.049,0],[0,.049,.049,0],
        [.022,.043,.043,0],[.039,.027,.027,0],[.048,.001,.001,0]],tone));
      set('hand'+skin,shell([[-.05,.001,.001,0],[-.047,.026,.026,0],
        [-.038,.041,.04,0],[-.023,.047,.046,0],[.009,.047,.046,0],
        [.025,.041,.041,0],[.034,.026,.026,0],[.036,.001,.001,0]],tone,.77));
    }
    return fixed[id+skin];
  }
  return {get,dispose(){for(const g of Object.values(fixed))g.dispose()}};
}
