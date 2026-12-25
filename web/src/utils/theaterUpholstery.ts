// Shared hip-relative pattern at all detail levels. The screen is at -Z.
import * as THREE from 'three';
const {smoothstep,lerp}=THREE.MathUtils;
type Add=(geometry:THREE.BufferGeometry,tone:string,finish:number,back:boolean,pad?:boolean)=>void;
type Point=[number,number,number];
type Profile=(u:number,v:number,reverse:boolean)=>[Point,number];
type Sample={p:THREE.Vector3,out:THREE.Vector3,dye:THREE.Vector3};
type Surface=(u:number,v:number,reverse?:boolean,rim?:number)=>Sample;
export type SeatPattern={cloth:Surface,cushion:Surface,backCord?:THREE.TubeGeometry,lipCord?:THREE.TubeGeometry};

// Interpolate to the next coarser pattern on the GPU before swapping the
// index buffer. No second draw, opacity cross-fade or history buffer.
function targets(g:THREE.BufferGeometry,level:number){
  const {position,normal,color}=g.attributes;
  const shift=new THREE.Float32BufferAttribute(new Float32Array(4*position.count),4);
  const shade=new THREE.Int16BufferAttribute(new Int16Array(4*position.count),4,true);
  g.setAttribute('seatShift',shift);
  g.setAttribute('seatShade',shade);
  return (i:number,target:Sample)=>{
    const delta=target.p.clone().sub(new V().fromBufferAttribute(position,i));
    shift.setXYZW(i,delta.x,delta.y,delta.z,level);
    const n=target.out.clone().sub(new V().fromBufferAttribute(normal,i)).multiplyScalar(.5);
    // Transfer the relative occlusion, independent of pigment. The same
    // morph drives either side of a fabric/leather seam.
    const gain=target.dye.z/Math.max(.0001,color.getZ(i));
    shade.setXYZW(i,n.x,n.y,n.z,(gain-1)*.5);
  };
}
const bell=(t:number,width:number)=>Math.exp(-((t/width)**2));
const V=THREE.Vector3;
// Positions in the pattern, shared by the seam, foam, stitches and edge loops.
const seamU=.752, stitchU=seamU+.038, pipingU=.944, jointV=.678;

// Cut the two hides on the existing channel loops. Only the shared seam
// vertices need a second copy. They retain identical normals and LOD offsets.
// Keep the original dye sampler intact for adjacent levels and thread anchors.
function trimWings(g:THREE.BufferGeometry,station:number[],cloth:string,hide:string){
  const index=g.index!,count=station.length;
  const seamCopies=new Map<number,number>();
  for(let i=0;i<index.count;i+=3){
    if(Math.max(station[index.getX(i)],station[index.getX(i+1)],station[index.getX(i+2)])<=seamU)continue;
    for(let j=i;j<i+3;j++){
      const k=index.getX(j);
      if(station[k]!==seamU)continue;
      if(!seamCopies.has(k))seamCopies.set(k,count+seamCopies.size);
      index.setX(j,seamCopies.get(k)!);
    }
  }
  const size=count+seamCopies.size;
  for(const [key,attr] of Object.entries(g.attributes)){
    const data=attr.array instanceof Int16Array ? new Int16Array(size*attr.itemSize) :
      new Float32Array(size*attr.itemSize);
    data.set(attr.array);
    for(const [k,n] of seamCopies)data.copyWithin(n*attr.itemSize,k*attr.itemSize,(k+1)*attr.itemSize);
    g.setAttribute(key,new THREE.BufferAttribute(data,attr.itemSize,attr.normalized));
  }
  const leather=new THREE.Color(hide),base=new THREE.Color(cloth);
  const {color,finish,uv,grainUV}=g.attributes;
  for(let i=0;i<size;i++){
    if(i<count&&station[i]<=seamU)continue;
    const value=color.getZ(i)/base.b;
    color.setXYZ(i,value*leather.r,value*leather.g,value*leather.b);
    finish.setX(i,0);
    // Keep the hide within the leather swatch, clear of the armrest stitch.
    uv.setXY(i,.833+.135*(grainUV.getX(i)-.33),.21+.58*grainUV.getY(i));
  }
}

// One continuous cover over the foam. Concentrate edge loops at the pull-downs
// instead of subdividing the whole chair down to the size of a stitch.
function stations(steps:number,extra:number[]){
  return [...new Set([...Array.from({length:steps+1},(_,i)=>i/steps),...extra]
    .map(v=>+v.toFixed(5)))].sort((a,b)=>a-b);
}
function shell(add:Add,point:Profile,us:number[],vs:number[],hex:string,back:boolean,bands:number,level:number,next?:Surface):Surface{
  const stride=us.length, count=stride*vs.length;
  const xyz:number[]=[], dim:number[]=[], index:number[]=[];
  for(const reverse of [false,true]){
    for(const [j,v] of vs.entries())for(const [i,u] of us.entries()){
      const [p,shade]=point(u,v,reverse);
      xyz.push(...p);dim.push(shade);
      if(i===stride-1||j===vs.length-1)continue;
      const a=i+stride*j+(reverse?count:0),b=a+1,c=a+stride,d=c+1;
      if(reverse)index.push(a,b,c,b,d,c);
      else index.push(a,c,b,b,c,d);
    }
  }
  // Join the rolled edges to the underside with a continuous side wall.
  const loop:number[]=[];
  for(let i=0;i<stride-1;i++)loop.push(i);
  for(let j=0;j<vs.length-1;j++)loop.push(j*stride+stride-1);
  for(let i=0;i<stride-1;i++)loop.push(count-1-i);
  for(let j=vs.length-1;j>0;j--)loop.push(j*stride);
  // Roll the cover over the edge before it meets the shell. Follow the
  // rounded corners as well, so the top is soft from the row behind.
  let prev=loop;
  for(let k=1;k<=bands;k++){
    const t=k/bands;
    const next=loop.map(a=>{
      if(k===bands)return a+count;
      const idx=xyz.length/3;
      const u=us[a%stride], v=vs[Math.floor(a/stride)];
      const p=new V().fromArray(xyz,3*a), q=new V().fromArray(xyz,3*(a+count));
      const bulge=Math.sin(Math.PI*t);
      const h=(2*v-1)**9, w=u**9;
      const radius=Math.hypot(h,w);
      const f=p.lerp(q,t);
      f.x+=w/radius*bulge*(back ? .019 : .016);
      if(back)f.y+=h/radius*bulge*.022;
      else f.z+=h/radius*bulge*.018;
      xyz.push(...f.toArray());
      dim.push(lerp(dim[a],dim[a+count],t));
      return idx;
    });
    prev.forEach((a,i)=>{
      const j=(i+1)%prev.length,b=prev[j];
      index.push(a,b,next[i],b,next[j],next[i]);
    });
    prev=next;
  }
  // Ease the four corner junctions into an arc. The stitch and piping
  // paths are further inboard and retain their original control points.
  const rings=[loop,...Array.from({length:bands-1},(_,k)=>loop.map((_,i)=>2*count+k*loop.length+i)),loop.map(a=>a+count)];
  for(const ring of rings.slice(1,-1)){
    for(let step=0;step<12;step++){
      const points=ring.map(a=>new V().fromArray(xyz,3*a));
      ring.forEach((a,i)=>{
        const j=loop[i],s=Math.abs(us[j%stride]),t=Math.abs(2*vs[Math.floor(j/stride)]-1);
        const strength=.42*smoothstep(s,.83,1)*smoothstep(t,.74,1);
        const p=points[(i+ring.length-1)%ring.length],q=points[(i+1)%ring.length];
        points[i].clone().lerp(p.clone().lerp(q,.5),strength).toArray(xyz,3*a);
      });
    }
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3));
  g.setIndex(index);g.computeVertexNormals();
  add(g,hex,1,back,!back);
  const color=g.attributes.color;
  // A separate yarn UV follows the arc length of the cloth over the wings.
  // Keep the old atlas coordinates for dye and leather.
  const grain=g.attributes.uv.clone();
  const position=g.attributes.position;
  const length=(a:number,b:number)=>new V().fromBufferAttribute(position,a)
    .distanceTo(new V().fromBufferAttribute(position,b));
  const center=(stride-1)/2;
  for(let j=0;j<vs.length;j++){
    const base=j*stride;
    for(const dir of [-1,1])for(let i=1;i<=center;i++){
      const a=base+center+dir*i;
      grain.setX(a,grain.getX(a-dir)+dir*.58*length(a,a-dir));
    }
  }
  // Use a shared vertical reference through each cut of cloth. Independent
  // arc lengths alone skew the weave where the head roll meets the wings.
  const dirY=back ? 1 : -1;
  for(let j=1;j<vs.length;j++){
    const a=j*stride;
    for(let i=a;i<a+stride;i++){
      grain.setY(i,grain.getY(i-stride)+dirY*.435*length(i,i-stride));
    }
  }
  const axis=us.findIndex(u=>u>=.85);
  for(let j=0;j<vs.length;j++){
    const a=j*stride,mid=grain.getY(a+center),outer=grain.getY(a+axis);
    for(let i=0;i<stride;i++){
      const s=Math.abs(us[i]);
      const ref=lerp(mid,outer,smoothstep(s,.63,.86));
      grain.setY(a+i,lerp(ref,grain.getY(a+i),.28));
    }
  }
  for(let i=0;i<loop.length;i++){
    let last=loop[i];
    const u=us[last%stride],v=vs[Math.floor(last/stride)];
    const du=u**8*Math.sign(u),dv=(2*v-1)**9;
    for(let k=1;k<=bands;k++){
      const a=k===bands?loop[i]+count:2*count+(k-1)*loop.length+i;
      const d=length(a,last)/Math.hypot(du,dv);
      grain.setXY(a,grain.getX(last)+du*.58*d,grain.getY(last)+dv*(back?1:-1)*.435*d);
      last=a;
    }
  }
  g.setAttribute('grainUV',grain);
  for(let i=0;i<dim.length;i++){
    const d=dim[i];
    color.setXYZ(i,color.getX(i)*d,color.getY(i)*d,color.getZ(i)*d);
  }
  // Sample the actual rendered triangles, including between edge loops.
  // Evaluating the analytic profile again made thread float over facets.
  const cell=(values:number[],t:number)=>{
    const edge=values.findIndex(v=>v>=t);
    const lo=edge<0?values.length-2:Math.max(edge-1,0);
    return [lo,THREE.MathUtils.clamp((t-values[lo])/(values[lo+1]-values[lo]),0,1)];
  };
  if(next){
    const set=targets(g,level);
    for(let j=0;j<vs.length;j++)for(let i=0;i<stride;i++){
      const k=j*stride+i;
      set(k,next(us[i],vs[j]));
      set(k+count,next(us[i],vs[j],true));
    }
    // A linear shift of just the boundary vertices would leave the
    // rounded sides visibly bulging until the last frame.
    for(let k=1;k<bands;k++)for(let i=0;i<loop.length;i++){
      const j=loop[i],a=2*count+(k-1)*loop.length+i;
      set(a,next(us[j%stride],vs[Math.floor(j/stride)],false,k/bands));
    }
  }
  const station=dim.map((_,i)=>{
    const anchor=i<count*2 ? i : loop[(i-count*2)%loop.length];
    return Math.abs(us[anchor%stride]);
  });
  trimWings(g,station,hex,back?'#47736f':'#406760');
  return (u,v,reverse=false,rim=0)=>{
    const [i,f]=cell(us,u),[j,h]=cell(vs,v);
    let a=(reverse?count:0)+j*stride+i,b=a+1,c=a+stride,d=c+1;
    let x=f,y=h;
    if(rim>0){
      const w=stride-1,r=vs.length-1;
      const t=v===0?i+f:u===1?w+j+h:v===1?2*w+r-i-f:2*w+2*r-j-h;
      const l=Math.floor(t)%loop.length,m=(l+1)%loop.length;
      const k=Math.floor(rim*bands);
      x=t-Math.floor(t);y=rim*bands-k;
      a=rings[k][l];b=rings[k][m];c=rings[k+1][l];d=rings[k+1][m];
    }
    const lower=x+y<=1;
    const ids=[lower?a:d,b,c],w=[Math.abs(1-x-y),lower?x:1-y,lower?y:1-x];
    const sample=(attr:THREE.BufferAttribute|THREE.InterleavedBufferAttribute)=>{
      const result=new V(),tmp=new V();
      ids.forEach((vertex,k)=>result.addScaledVector(tmp.fromBufferAttribute(attr,vertex),w[k]));
      return result;
    };
    return {p:sample(position),out:sample(g.attributes.normal).normalize(),dye:sample(color)};
  };
}

function cover(u:number,v:number,reverse=false):[Point,number]{
  const s=Math.abs(u), top=smoothstep(v,.72,1);
  const width=.439+.048*smoothstep(v,0,.56)-.018*bell(v-.40,.17)-.067*v**10;
  const x=u*width;
  // Continue the sewn channel over the crown, so the end of the
  // leather cut is recessed even where the front tension has eased out.
  const joinDepth=bell(s-seamU,.019)*smoothstep(v,.886,.995);
  const y=-.039-.0045*joinDepth+.908*v-.020*v**12-.073*(x/.49)**2*smoothstep(v,.34,.98)
    -.030*s**6*top**2+.046*s**6*bell(v,.12);
  const z=.194+.181*v-(.143+.049*smoothstep(v,.22,.8))*(x/.49)**2;
  if(reverse)return [[x*.992,y*.993,z+.095-.030*s**8-.029*v**18-.002*joinDepth],.88-.23*joinDepth];
  // Shoulder channels roll into the waist. The centre panel has a convex
  // head roll, a shallow curved joint, and a separate lumbar bulge.
  const side=s-seamU, join=v-jointV;
  const inner=1-smoothstep(s,seamU-.043,seamU+.014);
  const roll=.091+.036*bell(v-.206,.143)+.049*bell(v-.835,.154);
  const wing=.039*bell(s-.863,.105)*(.56+.44*bell(v-.48,.32));
  const crown=.028*(1-s*s)*(.68+.32*bell(v-.32,.22));
  const edge=.103*(1-(1-.91*s**14)*(1-.91*v**20-.5*(1-v)**16));
  const tension=smoothstep(v,0,.11)*(1-smoothstep(v,.888,.982));
  const channel=tension*(.019*bell(side,.041)+.006*bell(side,.011));
  const tuck=(.018*bell(join,.042)+.007*bell(join,.009))*inner;
  // Short, gently tapered fabric pulls where the seam changes direction.
  let pleat=0;
  for(const [origin,slope,length] of [[.16,.38,.14],[.21,.27,.08],[.636,-.20,.11],[.708,.32,.09],[.837,-.36,.08]]){
    const d=v-origin-slope*side, fade=bell(side,length)*tension;
    pleat+=fade*(.0031*bell(d,.009)-.0018*bell(d-.015,.013));
  }
  // The stitch presses into the hide and rolls off towards each end.
  const track=bell(s-stitchU,.009)*smoothstep(v,.08,.14)*(1-smoothstep(v,.88,.915))
    +bell(join-.018,.004)*inner*smoothstep(seamU-s,.024,.06);
  // Three softly fluted lumbar pads run into a floating shoulder roll.
  // The recesses take material away from the hip and head contact envelope.
  const split=bell(s-(.34+.085*v),.051)*inner*smoothstep(v,.04,.18)*(1-smoothstep(v,.56,.68));
  const pillow=bell(v-.81,.14)*inner;
  const fold=bell(v-(.32-.065*s*s),.034)*inner;
  const depth=z-roll-crown-wing+edge+channel+tuck+pleat+.0013*track+.018*split+.009*fold+.009*pillow*s*s;
  // Tight seat joins and a wider soft contact where the cushion
  // presses against the bolster. Keep the crown clear of the lower shadow.
  const crease=1-.38*joinDepth-.61*bell(side,.021)*tension-.56*bell(join,.017)*inner;
  const contact=(1-.31*bell(v-.037,.093))*(1-.15*bell(side,.068)*tension);
  const occlusion=crease*contact*(1-.23*track)*(1-.46*split-.31*fold+.23*pillow);
  return [[x,y,depth],occlusion];
}

function pad(u:number,v:number,reverse=false):[Point,number]{
  // v increases towards the back. The tangent plane faces +Y.
  const s=Math.abs(u), t=2*v-1, end=Math.abs(t);
  const x=.435*u*(1-.09*end**8),z=-.073+.38*t*(1-.088*s**8);
  const seam=bell(s-seamU,.033);
  if(reverse)return [[x*.987,-.175+.028*(s**14+end**14),z],.78];
  const tuck=bell(s-.38,.045)*smoothstep(v,.02,.15)*(1-smoothstep(v,.48,.76));
  const y=-.016-.015*t-.013*tuck+.039*s*s+.012*bell(s-.862,.099)
    -.014*seam-.078*s**18-.068*end**16-.017*bell(v,.115);
  const contact=(1-.56*smoothstep(v,.55,.84))*(1-.23*smoothstep(s,.86,1));
  return [[x,y,z],(1-.54*seam-.32*tuck)*contact];
}

function pathAt(fn:(t:number)=>[number[],number?],samples=65){
  const points=Array.from({length:samples},(_,i)=>new V(...fn(i/(samples-1))[0]));
  return new THREE.CatmullRomCurve3(points);
}

// Every stitch is a short raised arch with both ends buried in the cloth.
// One indexed buffer for all runs; no per-stitch objects in the scene.
function sew(add:Add,paths:((t:number)=>[number,number])[],cloth:Surface){
  const positions=[],index=[],anchors:Sample[]=[];
  // Form the arch perpendicular to the actual cloth even on the returns.
  const lift=[-.00105,.00014,.00031,.00031,.00014,-.00105];
  for(const pattern of paths){
    const path=pathAt(t=>cover(...pattern(t)),129);
    const n=Math.floor(path.getLength()/.0108);
    for(let j=0;j<n;j++){
      const start=positions.length/3;
      for(let k=0;k<lift.length;k++){
        const t=(j+.14+.72*k/(lift.length-1))/n;
        const fraction=path.getUtoTmapping(t,0);
        const [u,v]=pattern(fraction);
        const anchor=cloth(u,v);
        const {p,out}=anchor;
        const lateral=path.getTangent(fraction).cross(out).normalize();
        const height=lift[k];
        for(let f=0;f<6;f++){
          anchors.push(anchor);
          const a=f*Math.PI/3;
          positions.push(...p.clone().addScaledVector(lateral,.00071*Math.cos(a))
            .addScaledVector(out,height+.00048*Math.sin(a)).toArray());
          if(k===lift.length-1)continue;
          const i=start+6*k+f,next=start+6*k+(f+1)%6;
          index.push(i,i+6,next,next,i+6,next+6);
        }
      }
    }
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  g.setIndex(index);g.computeVertexNormals();
  add(g,'#a3b6ac',1,true);
  const set=targets(g,4);
  anchors.forEach((surface,i)=>set(i,surface));
}

export function tailor(add:Add,lod:0|1|2|3,next?:SeatPattern):SeatPattern{
  const high=lod===3;
  const sides=lod===0?[0,.54,seamU,.88,1]:
    lod===1?[0,.34,.62,seamU,.86,pipingU,1]:
    lod===2?[0,.29,.55,.697,seamU,stitchU,.86,pipingU,.98,1]:
    stations(18,[.63,.68,.708,.727,seamU-.011,seamU,seamU+.011,
    stitchU,.815,.86,.905,pipingU,.97,.985,.997]);
  const us=[...sides.slice(1).reverse().map(x=>-x),...sides];
  const vs=lod===0?[0,.19,.44,.614,jointV,.81,.95,1]:
    lod===1?[0,.15,.32,.49,.62,jointV,.74,.838,.95,1]:
    lod===2?[0,.11,.2,.38,.48,.6,.652,jointV,.707,.77,.85,.92,.95,.98,1]:
    stations(32,[.01,.03,.625,.65,.666,.672,.678,.684,.69,.696,.709,.74,.935,.95,.963,.98,.993,.999]);
  const cloth=shell(add,cover,us,vs,'#3b5364',true,high?8:2,lod,next?.cloth);
  const lip=high?stations(16,[.004,.016,.036,.055,.95,.98,.996]):
    lod===0?[0,.14,.8,1]:[0,.016,.09,.32,.72,.94,1];
  const seatUs=high?us:lod===0?[-1,-seamU,0,seamU,1]:[-1,-.94,-.85,-seamU,-.5,0,.5,seamU,.85,.94,1];
  const cushion=shell(add,pad,seatUs,lip,'#395667',false,high?6:2,lod,next?.cushion);
  if(!lod)return {cloth,cushion};
  // Keep the piping on its matching low-detail curve throughout the blend.
  // Interpolate the ring centres, retaining the small circular section.
  function cord(curve:THREE.Curve<THREE.Vector3>,r:number,steps:number,back:boolean,tone:string){
    const radial=high?8:4;
    const tube=new THREE.TubeGeometry(curve,steps,r,radial);
    add(tube,tone,1,back,!back);
    const other=back?next?.backCord:next?.lipCord;
    if(other){
      const set=targets(tube,lod);
      const coarse=other.parameters;
      for(let i=0;i<=steps;i++){
        const f=i/steps,t=f*coarse.tubularSegments;
        const k=Math.min(Math.floor(t),coarse.tubularSegments-1);
        const offset=coarse.path.getPointAt(k/coarse.tubularSegments)
          .lerp(coarse.path.getPointAt((k+1)/coarse.tubularSegments),t-k)
          .sub(curve.getPointAt(f));
        for(let j=0;j<=radial;j++){
          const idx=i*(radial+1)+j;
          const {position,normal,color}=tube.attributes;
          set(idx,{p:new V().fromBufferAttribute(position,idx).add(offset),
            out:new V().fromBufferAttribute(normal,idx),dye:new V().fromBufferAttribute(color,idx)});
        }
      }
    }
    return tube;
  }
  const border:THREE.Vector3[]=[];
  function welt(u:number,v:number){
    const {p,out}=cloth(u,v);
    border.push(p.addScaledVector(out,.00072));
  }
  for(const sign of [-1,1]){
    for(let j=0;j<=36;j++){
      const t=sign<0?j/36:1-j/36;
      welt(sign*pipingU,.05+.84*t);
    }
    if(sign===1)break;
    for(let i=1;i<=12;i++){
      const a=i*Math.PI/24;
      welt(-.824-(pipingU-.824)*Math.cos(a),.89+.06*Math.sin(a));
    }
    for(let i=1;i<=48;i++)welt(.824*(i/24-1),.95);
    for(let i=1;i<=11;i++){
      const a=i*Math.PI/24;
      welt(.824+(pipingU-.824)*Math.sin(a),.89+.06*Math.cos(a));
    }
  }
  const backCord=cord(new THREE.CatmullRomCurve3(border),.0036,high?180:40,true,'#ba9972');
  const lipCord=cord(pathAt(t=>[cushion(1.96*t-.98,.016).p.toArray()]),.0035,high?64:20,false,'#957d60');
  if(high)sew(add,[
    t=>[-stitchU,.097+.806*t],
    t=>[stitchU,.097+.806*t],
    t=>[(seamU-.045)*(2*t-1),jointV+.018],
  ],cloth);
  return {cloth,cushion,backCord,lipCord};
}
