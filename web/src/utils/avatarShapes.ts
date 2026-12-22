import * as T from 'three';
import { avatarDefaults, hairColors, skinTones } from './avatarTones';
import type { FanAvatar } from '../types';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Seated coordinates, metres. All rigid pieces sharing a finish are batched.
// No per-member texture, render target, or canvas is needed for a face.
type P = [number,number,number];
type Row = [y:number,w:number,d:number,z:number,shade?:number];
type Geometry = T.BufferGeometry;
const pi = Math.PI, tau = 2*pi;
const power = (n:number,p:number)=>Math.sign(n)*Math.abs(n)**p;
// Resolve once per appearance change, never inside the animation loop.
// A room may still contain old clients or invalid numeric styles.
export function portrait(a:Partial<FanAvatar>, fallback=0){
  const pick=(v:number|undefined,max:number,d:number,min=0)=>
    typeof v==='number'&&Number.isInteger(v)&&v>=min&&v<=max?v:d;
  const style=pick(a.hairStyle,7,fallback&3);
  const d=avatarDefaults(style);
  return {
    style,shape:pick(a.faceShape,3,d.faceShape),skin:pick(a.skinTone,5,d.skinTone),
    color:pick(a.hairColor,5,d.hairColor),eyes:pick(a.eyes,3,d.eyes),
    brows:pick(a.brows,3,d.brows),mouth:pick(a.mouth,3,d.mouth),
    spacing:pick(a.eyeSpacing,2,0,-2),height:pick(a.eyeHeight,2,0,-2),
    eyewear:a.eyewear==='sun'||a.eyewear==='square'||a.eyewear==='round'?a.eyewear:
      a.eyewear==='none'||a.accessory!=='glasses'?'none':'round',
    headwear:a.headwear==='beanie'||a.headwear==='band'||a.headwear==='cap'?a.headwear:
      a.headwear==='none'?'none':a.accessory==='cap'?'cap':a.accessory==='headband'?'band':'none',
  };
}
type Look=ReturnType<typeof portrait>;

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
  function face(shape:number,tone:number,covered:boolean){
    const skin=skinTones[tone];
    const w=[.197,.202,.188,.19][shape];
    const lower=[.165,.183,.139,.155][shape];
    const rows:Row[]=[
      [-.012,.004,.005,-.034,.64],[-.006,.062,.072,-.031,.76],[.008,.105,.104,-.025,.84],[.026,lower*.86,.13,-.017,.89],
      [.05,lower,.147,-.011,.94],[.087,w*.944,.167,-.005],[.125,w,.179,0],
      [.167,w,.18,.001],[.209,w*.983,.176,.003],[.244,w*.951,.169,.004,.96],
      [.28,w*.89,.153,.008,.86],[.312,w*.78,.13,.01,.8],[.35,.107,.09,.01,.8],
      [.374,.046,.04,.008],[.38,.001,.001,0]];
    const skull=shell(rows,skin,shape===1?.87:.91,(x,y,z)=>{
      const chin=1-T.MathUtils.smoothstep(y,0,.09);
      const chinDrop=[0,.002,.008,.019][shape];
      return [x,y-chin*chinDrop,z];
    });
    const p=skull.attributes.position, c=skull.attributes.color,blush=new T.Color(['#fba08a','#ed826c','#e77965','#d06758','#a25442','#803d37'][tone]);
    for(let i=0;i<p.count;i++){
      if(p.getZ(i)>-.07)continue;
      const s=.6*Math.exp(-(((Math.abs(p.getX(i))-.112)/.046)**2+((p.getY(i)-.111)/.026)**2));
      c.setXYZ(i,T.MathUtils.lerp(c.getX(i),blush.r,s),T.MathUtils.lerp(c.getY(i),blush.g,s),T.MathUtils.lerp(c.getZ(i),blush.b,s));
    }
    const parts=[skull,oval(0,.13,-.177,.018,.015,.018,skin)];
    for(const side of [-1,1]){
      if(!covered)parts.push(oval(side*(w+.007),.126,-.004,.033,.045,.026,skin),oval(side*(w+.015),.125,-.019,.017,.027,.013,blush.getStyle()));
      if(shape===1){
        for(const [u,v,z] of [[.091,.114,-.16],[.108,.12,-.155],[.112,.105,-.149]])
          parts.push(oval(side*u,v,z,.0036,.0036,.0036,tone<3?'#b66447':'#733631'));
      }
    }
    return batch(parts);
  }

  // Keep the eye pivot centred for blinking. Widening the eyes follows
  // the cheek curve so that neither the whites nor the glints disappear.
  function eyes(style:number,spacing:number){
    const parts:Geometry[]=[];
    const ex=.077+.006*spacing;
    const z=-.168+spacing*.002;
    const ink='#251d2b';
    for(const side of [-1,1]){
      const x=ex*side;
      if(style===3){
        parts.push(line([[x-.022,-.006,z-.003*side],[x,.009,z-.004],[x+.022,-.006,z+.003*side]],.0067,ink));
      }else{
        const h=[.024,.029,.024][style];
        const w=style===1?.023:.017;
        parts.push(oval(x,0,z,w,h,.012,ink),
          oval(x+.005,.009,z-.011,.0057,.006,.003,'#fff8ed'));
        if(style===1)parts.push(oval(x-.004,-.013,z-.01,.009,.006,.002,'#946559'));
        if(style===2)parts.push(line([[x,.012,z-.004],[x+side*.014,.018,z+.002],[x+side*.024,.027,z+.008]],.0044,ink));
      }
    }
    return batch(parts);
  }
  function eyebrows(style:number){
    const [inner,middle,outer,r]=[
      [.211,.213,.21,.0054],[.207,.22,.204,.0058],
      [.211,.218,.214,.0037],[.203,.214,.22,.0064]
    ][style];
    return batch([-1,1].map(s=>line([[s*.046,inner,-.172],[s*.078,middle,-.163],[s*.11,outer,-.151]],r,'#35212b')));
  }
  const hairHighlights=['#423954','#874634','#bd7352','#f1c885','#949ac8','#e99cb6'];
  function haircut(style:number,color:number){
    const hair=hairColors[color],highlight=hairHighlights[color];
    const w=.199;
    const capHair:Geometry[]=[],free:Geometry[]=[];
    // Back and temple hair ends at the hairline. Keep the nape under hats.
    const cut=style===2?.014:style===0||style===6?.091:.064;
    const base=surface(n,13,(u,i)=>{
      const a=tau*u,t=Math.max(0,(i-2)/10);
      const front=Math.cos(a);
      const line=T.MathUtils.smoothstep(front,.12,.82);
      const neckline=cut+((style===6?.24:.254)-cut)*line+.005*Math.cos(6*a);
      // Clear the ears on short cuts. Return the lower edge into the
      // scalp to avoid a paper-thin wedge seen at oblique angles.
      const ear=1-T.MathUtils.smoothstep(Math.abs(front),.13,.43);
      const y=style===2?neckline:T.MathUtils.lerp(neckline,.183,ear);
      const angle=T.MathUtils.lerp(Math.asin((y-.172)/.224),pi/2,t);
      const r=Math.cos(angle)*(i===0?.83:i===1?1.01:1.045);
      return [(w+.009)*Math.sin(a)*r,.172+.224*Math.sin(angle)+(i<2?.004:.009),.008-.192*Math.cos(a)*r];
    });
    capHair.push(tint(base,hair,(_,y)=>.72+y));
    for(const s of [-1,1]){
      capHair.push(oval(s*(w-.023),.209,-.061,.033,.082,.049,hair,-s*.13));
      if(style===2){
        capHair.push(oval(s*.174,.128,.042,.046,.142,.112,hair,s*.12));
        capHair.push(lock([[s*.17,.219,-.071],[s*.187,.147,-.085],[s*.166,.039,-.091]],.024,.022,highlight));
      }
      if(style===3){
        for(let j=0;j<3;j++)capHair.push(oval(s*(.161-j*.043),.142-j*.014,.082+j*.035,.067,.071,.06,hair));
      }
    }
    if(style===0){
      for(let j=-2;j<=2;j++){
        const x=j*.054,z=.19-j*j*.008;
        capHair.push(lock([[x,.184,z-.021],[x,.133,z-.005],[x-.033,.058+.005*j*j,z-.029]],.036,.014,j===-1?highlight:hair));
      }
    }
    if(style===1){
      capHair.push(oval(.005,.112,.156,.09,.071,.054,hair),
        oval(.007,.072,.159,.065,.027,.049,'#a15d44'),
        oval(.009,.023,.154,.081,.077,.063,hair,-.18));
    }
    if(style===4 || style===5 || style===7)for(const s of [-1,1]){
      capHair.push(lock([[s*.153,.27,-.075],[s*.181,.174,-.09],[s*.167,.099,-.079]],.022,.024,highlight));
      if(style===7){
        capHair.push(oval(s*.189,.179,.074,.053,.05,.052,'#755364'),
          oval(s*.209,.094,.088,.066,.105,.067,hair,-s*.23),
          lock([[s*.197,.16,.055],[s*.223,.087,.024],[s*.236,-.014,.061]],.024,.02,highlight));
      }
    }
    const fringe=(a:P,b:P,c:P,d:number,color=hair)=>free.push(lock([a,b,c],d,.037,color));
    if(style===0){
      fringe([.11,.329,-.091],[.025,.294,-.166],[-.131,.23,-.14],.049);
      fringe([.124,.324,-.078],[.112,.286,-.135],[.168,.211,-.097],.046);
      fringe([.106,.34,-.069],[.002,.333,-.135],[-.17,.24,-.105],.047,highlight);
    }else if(style===1){
      fringe([-.076,.351,-.067],[.052,.289,-.164],[.179,.184,-.098],.052);
      fringe([-.066,.348,-.07],[-.135,.268,-.132],[-.174,.192,-.079],.046);
      fringe([-.072,.356,-.081],[.064,.332,-.129],[.156,.268,-.109],.035,highlight);
    }else if(style===2){
      for(let i=-2;i<=2;i++){
        const x=i*.06;
        fringe([x,.343,-.088],[x,.28,-.164+.013*i*i],[x-.018,.231,-.183+.012*i*i],.044);
      }
    }else if(style===3){
      for(let i=-2;i<=2;i++)free.push(oval(i*.068,.287+.019*Math.cos(i*3),-.156+.014*i*i,.061,.054,.05,i===1?highlight:hair));
      for(let i=-2;i<=2;i++)free.push(oval(i*.075,.354-.012*i*i,-.057,.067,.053,.068,hair));
    }else if(style===4){
      for(const s of [-1,1]){
        fringe([0,.34,-.104],[s*.075,.282,-.165],[s*.159,.18,-.102],.056);
        fringe([0,.35,-.086],[s*.09,.309,-.14],[s*.18,.233,-.087],.04,highlight);
        fringe([0,.37,-.07],[s*.102,.331,-.109],[s*.187,.242,-.064],.041);
      }
    }else if(style===5){
      fringe([.078,.329,-.091],[-.037,.295,-.16],[-.148,.224,-.125],.04);
    }else if(style===6){
      // Short taper at the front, kept below the crown of the hats.
      free.push(shell([[.235,.16,.169,.003,.7],[.252,.174,.188,.006,.93],[.285,.174,.172,.005],
        [.328,.15,.131,.006],[.37,.104,.079,.005],[.391,.056,.038,.004],[.399,.001,.001,.004]],hair));
    }else if(style===7){
      fringe([.103,.315,-.112],[.032,.28,-.17],[-.044,.227,-.169],.043);
      fringe([-.083,.321,-.075],[-.105,.278,-.153],[-.163,.195,-.095],.048);
      fringe([.084,.34,-.095],[.127,.263,-.129],[.166,.206,-.088],.036,highlight);
    }
    return {hair:batch(capHair),fringe:batch(free)};
  }
  const outline='#2a2232';
  set('glasses',loop(-.079,.156,-.19,.061,.045,.0055,outline),loop(.079,.156,-.19,.061,.045,.0055,outline),
    line([[-.02,.157,-.19],[0,.164,-.19],[.02,.157,-.19]],.005,outline),
    ...[-1,1].map(s=>line([[s*.14,.163,-.19],[s*.186,.164,-.125],[s*.2,.153,.002]],.005,outline)));
  for(const shades of [false,true]){
    const parts=[line([[-.023,.162,-.193],[0,.167,-.194],[.023,.162,-.193]],.005,outline)];
    for(const side of [-1,1]){
      const cx=side*.079;
      const points:P[]=Array.from({length:24},(_,j)=>{
        const a=tau*j/24;
        return [cx+.059*power(Math.cos(a),.42),.157+.043*power(Math.sin(a),.42),-.193];
      });
      parts.push(line(points,shades?.007:.005,outline,true),
        line([[side*.137,.174,-.193],[side*.182,.168,-.119],[side*.199,.157,.003]],.005,outline),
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
  set('grin',line([[-.037,.01,.003],[-.024,-.005,.001],[0,-.011,0],[.024,-.005,.001],[.037,.01,.003]],.0055,outline));
  set('calm',line([[-.023,0,.002],[0,0,0],[.023,0,.002]],.005,outline));
  set('cat',line([[-.034,.004,.003],[-.02,-.006,0],[0,.001,0],[.02,-.006,0],[.034,.004,.003]],.0051,outline));
  set('smile',line([[-.032,.005,.003],[-.017,-.003,.001],[0,-.005,0],[.017,-.003,.001],[.032,.005,.003]],.0055,outline));
  set('mouth',oval(0,0,0,.031,.022,.006,'#572633'),oval(0,-.009,-.003,.021,.01,.005,'#ee8382'));

  const shirt:Row[]=[
    [-.021,.157,.107,0,.55],[-.012,.184,.133,0,.72],[.032,.2,.148,0,.85],
    [.105,.19,.144,0,.89],[.216,.199,.155,0],[.297,.213,.16,0],
    [.353,.207,.148,0,.97],[.388,.18,.128,0,.94],[.409,.108,.096,0,.7],[.409,0,0,0,.62]];
  const scoop=(x:number,y:number,z:number):P=>[x,y-.043*Math.max(0,-z/.12)-.036*Math.max(0,-z/.15)*(1-Math.min(1,Math.abs(x)/.095)),z];
  set('jersey',shell(shirt,white,.82),
    shell([[-.012,.19,.14,0,.56],[.001,.2,.149,0,.66],[.035,.202,.151,0,.91]],white,.82),
    shell([[.375,.132,.153,0,.43],[.393,.133,.151,0,.79],[.414,.113,.141,0],[.42,.078,.077,0,.55]],white,.9,scoop));
  set('trim',shell([[.392,.136,.156,0,.65],[.396,.134,.155,0,.9],[.402,.129,.154,0]],white,.9,scoop),
    shell([[.004,.204,.153,0,.66],[.009,.205,.155,0,.8]],white,.82));
  set('sleeve',shell([[-.181,.072,.073,0,.66],[-.175,.084,.085,0,.84],[-.058,.09,.096,0],
    [.008,.087,.091,0],[.05,.066,.07,0],[.068,.038,.043,0],[.075,.001,.001,0]]));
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
  set('band',shell([[-.174,.087,.088,0,.86],[-.166,.089,.093,0],[-.164,.088,.091,0,.72]]));
  const legs:Geometry[]=[];
  for(const s of [-1,1]){
    const x=s*.122;
    legs.push(oval(x,.073,-.316,.111,.111,.288,'#30354a'),
      oval(x,-.078,-.58,.094,.224,.101,'#272b3b'),
      oval(x,-.25,-.582,.102,.077,.155,'#303342'),
      oval(x,-.287,-.59,.104,.045,.156,'#c8c3be'),
      oval(x,-.246,-.659,.092,.044,.088,'#ebe5da'),
      line([[x-.055,-.207,-.636],[x,-.195,-.648],[x+.055,-.207,-.636]],.007,'#ece2d9'));
  }
  legs.push(shell([[-.022,.126,.102,-.181,.68],[.013,.191,.126,-.167],[.086,.206,.139,-.166],[.158,.178,.129,-.161]],'#272d42'));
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
  function get(id:string,look:Look):Geometry{
    const {style,shape,skin,color}=look;
    if(id==='glasses'&&(look.eyewear==='sun'||look.eyewear==='square'))return fixed[look.eyewear];
    if(id==='smile')return fixed[['smile','grin','calm','cat'][look.mouth]];
    if(fixed[id])return fixed[id];
    if(id==='face')return fixed['face'+shape+skin+(style===2?'bob':'')]??=face(shape,skin,style===2);
    if(id==='eyes')return fixed['eyes'+look.eyes+look.spacing]??=eyes(look.eyes,look.spacing);
    if(id==='brows')return fixed['brows'+look.brows]??=eyebrows(look.brows);
    if(id==='bun')return fixed['bun'+color]??=batch([
      oval(.009,.368,.041,.081,.038,.067,'#755364'),
      oval(.008,.408,.042,.084,.059,.072,hairColors[color]),
      lock([[-.043,.377,-.008],[-.018,.443,-.011],[.047,.428,-.004]],.015,.012,hairHighlights[color])
    ]);
    if(id==='hair'||id==='fringe'){
      const key=style+':'+color;
      if(!fixed['hair'+key]){
        const cut=haircut(style,color);
        fixed['hair'+key]=cut.hair;
        fixed['fringe'+key]=cut.fringe;
      }
      return fixed[id+key];
    }
    if(!fixed['neck'+skin]){
      const tone=skinTones[skin];
      set('neck'+skin,oval(0,.406,0,.086,.114,.079,tone));
      set('arm'+skin,oval(0,.019,0,.059,.094,.061,tone),oval(0,-.074,0,.054,.121,.054,tone));
      set('hand'+skin,oval(0,-.015,0,.06,.068,.06,tone),oval(-.038,-.004,-.028,.027,.039,.028,tone));
    }
    return fixed[id+skin];
  }
  return {get,dispose(){for(const g of Object.values(fixed))g.dispose()}};
}
