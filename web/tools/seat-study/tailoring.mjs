// Study only. Coordinates follow theaterSeats (hip origin, screen at -Z).
import * as THREE from 'three';
const {smoothstep,lerp}=THREE.MathUtils;
const bell=(t,width)=>Math.exp(-((t/width)**2));
const V=THREE.Vector3;
// Positions in the pattern, shared by the seam, foam, stitches and edge loops.
const seamU=.752, stitchU=seamU+.038, pipingU=.944, jointV=.678;

// One continuous cover over the foam. Concentrate edge loops at the pull-downs
// instead of subdividing the whole chair down to the size of a stitch.
function stations(steps,extra){
  return [...new Set([...Array.from({length:steps+1},(_,i)=>i/steps),...extra]
    .map(v=>+v.toFixed(5)))].sort((a,b)=>a-b);
}
function shell(add,point,us,vs,hex,back){
  const stride=us.length, count=stride*vs.length;
  const xyz=[], dim=[], index=[];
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
  const loop=[];
  for(let i=0;i<stride-1;i++)loop.push(i);
  for(let j=0;j<vs.length-1;j++)loop.push(j*stride+stride-1);
  for(let i=0;i<stride-1;i++)loop.push(count-1-i);
  for(let j=vs.length-1;j>0;j--)loop.push(j*stride);
  // Roll the cover over the edge before it meets the shell. Follow the
  // rounded corners as well, so the top is soft from the row behind.
  let prev=loop;
  const bands=back?8:6;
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
  const length=(a,b)=>new V().fromBufferAttribute(position,a)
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
  const cell=(values,t)=>{
    const edge=values.findIndex(v=>v>=t);
    const lo=edge<0?values.length-2:Math.max(edge-1,0);
    return [lo,THREE.MathUtils.clamp((t-values[lo])/(values[lo+1]-values[lo]),0,1)];
  };
  return (u,v)=>{
    const [i,f]=cell(us,u),[j,h]=cell(vs,v);
    const a=j*stride+i,b=a+1,c=a+stride,d=c+1,lower=f+h<=1;
    const ids=[lower?a:d,b,c],w=[Math.abs(1-f-h),lower?f:1-h,lower?h:1-f];
    const sample=attr=>{
      const result=new V(),tmp=new V();
      ids.forEach((vertex,k)=>result.addScaledVector(tmp.fromBufferAttribute(attr,vertex),w[k]));
      return result;
    };
    return {p:sample(position),out:sample(g.attributes.normal).normalize()};
  };
}

function cover(u,v,reverse=false){
  const s=Math.abs(u), top=smoothstep(v,.72,1);
  const width=.439+.048*smoothstep(v,0,.56)-.004*bell(v-.44,.20)-.055*v**10;
  const x=u*width;
  const y=-.039+.908*v-.020*v**12-.073*(x/.49)**2*smoothstep(v,.34,.98)
    -.030*s**6*top**2+.046*s**6*bell(v,.12);
  const z=.194+.181*v-(.143+.049*smoothstep(v,.22,.8))*(x/.49)**2;
  if(reverse)return [[x*.992,y*.993,z+.095-.030*s**8-.029*v**18],.88];
  // Shoulder channels roll into the waist. The centre panel has a convex
  // head roll, a shallow curved joint, and a separate lumbar bulge.
  const side=s-seamU, join=v-jointV;
  const inner=1-smoothstep(s,seamU-.043,seamU+.014);
  const roll=.091+.036*bell(v-.206,.143)+.049*bell(v-.835,.154);
  const wing=.033*bell(s-.863,.105)*(.56+.44*bell(v-.48,.32));
  const crown=.028*(1-s*s)*(.68+.32*bell(v-.32,.22));
  const edge=.103*(1-(1-.91*s**14)*(1-.91*v**20-.5*(1-v)**16));
  const tension=smoothstep(v,0,.11)*(1-smoothstep(v,.888,.982));
  const channel=tension*(.017*bell(side,.041)+.006*bell(side,.011));
  const tuck=(.018*bell(join,.042)+.007*bell(join,.009))*inner;
  // Short, gently tapered fabric pulls where the seam changes direction.
  let pleat=0;
  for(const [origin,slope,length] of [[.16,.38,.14],[.21,.27,.08],[.636,-.20,.11],[.708,.32,.09],[.837,-.36,.08]]){
    const d=v-origin-slope*side, fade=bell(side,length)*tension;
    pleat+=fade*(.0031*bell(d,.009)-.0018*bell(d-.015,.013));
  }
  const depth=z-roll-crown-wing+edge+channel+tuck+pleat;
  const occlusion=1-.49*bell(side,.021)*tension-.46*bell(join,.017)*inner;
  return [[x,y,depth],occlusion];
}

function pad(u,v,reverse=false){
  // v increases towards the back. The tangent plane faces +Y.
  const s=Math.abs(u), t=2*v-1, end=Math.abs(t);
  const x=.435*u*(1-.09*end**8),z=-.073+.38*t*(1-.088*s**8);
  const seam=bell(s-seamU,.033);
  if(reverse)return [[x*.987,-.175+.028*(s**14+end**14),z],.78];
  const y=-.016-.015*t+.039*s*s+.012*bell(s-.862,.099)
    -.014*seam-.078*s**18-.068*end**16-.017*bell(v,.115);
  return [[x,y,z],1-.43*seam];
}

function pathAt(fn,samples=65){
  const points=Array.from({length:samples},(_,i)=>new V(...fn(i/(samples-1))[0]));
  return new THREE.CatmullRomCurve3(points);
}

// Every stitch is a short raised arch with both ends buried in the cloth.
// One indexed buffer for all runs; no per-stitch objects in the scene.
function sew(add,paths,cloth){
  const positions=[],index=[];
  // Form the arch perpendicular to the actual cloth even on the returns.
  const lift=[-.00105,.00014,.00031,.00031,.00014,-.00105];
  for(const pattern of paths){
    const path=pathAt(t=>cover(...pattern(t)),129);
    const n=Math.floor(path.getLength()/.0108);
    for(let j=0;j<n;j++){
      const start=positions.length/3;
      for(let k=0;k<lift.length;k++){
        const t=(j+.14+.72*k/(lift.length-1))/n;
        const fraction=path.getUtoTmapping(t);
        const [u,v]=pattern(fraction);
        const {p,out}=cloth(u,v);
        const lateral=path.getTangent(fraction).cross(out).normalize();
        const height=lift[k];
        for(let f=0;f<6;f++){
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
  add(g,'#495f7e',1,true);
}

export function tailor(add,lod){
  const high=lod===2;
  const sides=stations(high?18:9,[.63,.68,.708,.727,seamU-.011,seamU,seamU+.011,
    stitchU,.815,.86,.905,pipingU,.97,.985,.997]);
  const us=[...sides.slice(1).reverse().map(x=>-x),...sides];
  const vs=stations(high?32:15,[.01,.03,.625,.65,.666,.672,.678,.684,.69,.696,.709,.74,.935,.95,.963,.98,.993,.999]);
  const cloth=shell(add,cover,us,vs,'#2e405e',true);
  const cushion=shell(add,pad,us,stations(high?16:8,[.004,.016,.036,.055,.95,.98,.996]),'#415575',false);
  if(!lod)return;
  const cord=(curve,r,steps,back,tone)=>add(new THREE.TubeGeometry(curve,steps,r,high?8:5),tone,1,back,!back);
  const border=[];
  function welt(u,v){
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
  cord(new THREE.CatmullRomCurve3(border),.0036,high?180:90,true,'#465978');
  cord(pathAt(t=>[cushion(1.96*t-.98,.016).p.toArray()]),.0035,64,false,'#465a77');
  if(high)sew(add,[
    t=>[-stitchU,.097+.806*t],
    t=>[stitchU,.097+.806*t],
    t=>[(seamU-.045)*(2*t-1),jointV+.018],
  ],cloth);
}
