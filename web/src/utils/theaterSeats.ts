import { tailor, type SeatPattern } from './theaterUpholstery';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// All dimensions are relative to the seated avatar's hip. -Z faces the movie.
// One indexed mesh per LOD, shared by rows. The finish attribute controls
// cloth (1), shell (.4), arm leather (.25), bolster hide (0), metal (-1), welt (-2).
type Ring = [height:number, halfWidth:number, depth:number, centerZ:number];
type Point = (a:number,b:number)=>[number,number,number];
const pi=Math.PI;
const tau=pi*2;
const signed=(x:number,power:number)=>Math.sign(x)*Math.abs(x)**power;
const clamp=THREE.MathUtils.clamp;

export function seatGeometry(detail:0|1|2|3,patterns?:SeatPattern[]){
  const lod=detail===3?2:detail;
  const parts:THREE.BufferGeometry[]=[];
  const backs=new Set<THREE.BufferGeometry>();
  const consoles=new Map<THREE.BufferGeometry,number>();
  const pos=new THREE.Vector3(),normal=new THREE.Vector3(),color=new THREE.Color();
  function add(g:THREE.BufferGeometry,hex:string,finish=0,lumbar=false,cushion=false){
    if(lumbar)backs.add(g);
    const p=g.getAttribute('position'),n=g.getAttribute('normal');
    const colors=new THREE.BufferAttribute(new Float32Array(3*p.count),3);
    const type=new THREE.BufferAttribute(new Float32Array(p.count),1);
    const uv=new THREE.BufferAttribute(new Float32Array(2*p.count),2);
    const base=new THREE.Color(hex);
    for(let i=0;i<p.count;i++){
      pos.fromBufferAttribute(p,i);normal.fromBufferAttribute(n,i);
      const {x,y,z}=pos;
      const up=Math.max(0,normal.y);
      // Baked occlusion under the head roll, at cushion corners and below arms.
      let ao=clamp(.42+y*.87,.085,1)*(.61+up*.43+normal.x*.045);
      // The lip of the bent shell masks the back from the cove above.
      if(normal.z>0)ao*=1-.42*normal.z*Math.exp(-((y-.645)**2)*90);
      if(y<.04 && Math.abs(x)<.46){
        ao*=1-.43*clamp((Math.abs(x)-.30)*7,0,1);
        ao*=1-.58*clamp((z-.025)*6,0,1);
      }
      if(lumbar)ao*=(1-.27*Math.exp(-((y-.088)**2)*95))*(1-.28*clamp((Math.abs(x)-.37)*8,0,1));
      if(finish<0)ao=(.44+up*.38+normal.x*.13)*clamp(1+y,.46,1);
      color.copy(base).multiplyScalar(ao);
      colors.setXYZ(i,color.r,color.g,color.b);
      type.setX(i,finish);
      // Use the same texel density across LODs. Follow the cushion in
      // depth and roll the back's fabric over the rounded top edge.
      const u=(.5+x*.87)*2/3;
      if(lumbar)uv.setXY(i,u,.53+.435*(y+.48*(z-.3)*THREE.MathUtils.smoothstep(y,.73,.87)));
      else if(cushion)uv.setXY(i,u,.25-.435*(z+.073)+.11*y);
      else if(finish>.5)uv.setXY(i,u,.139+.435*(y-.63*(z-.34)*THREE.MathUtils.smoothstep(y,.56,.76)));
      else if(finish<0)uv.setXY(i,.83+x*.07,.54+y*.36+z*.19);
      else uv.setXY(i,.833+clamp(Math.abs(x)-.55,-.12,.12)*1.17,.49+z*.86+y*.23);
    }
    g.setAttribute('color',colors);g.setAttribute('finish',type);g.setAttribute('uv',uv);
    g.clearGroups();
    parts.push(g);
  }

  function grid(cols:number,rows:number,fn:Point,cyclic=true){
    const count=cyclic?cols:cols+1, xyz:number[]=[], index:number[]=[];
    for(let j=0;j<=rows;j++){
      for(let i=0;i<count;i++){
        xyz.push(...fn(i/cols,j));
        if(j===rows || i===cols)continue;
        const a=j*count+i, b=j*count+(i+1)%count;
        index.push(a,a+count,b,b,a+count,b+count);
      }
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3));
    g.setIndex(index);
    g.computeVertexNormals();
    return g;
  }
  function roll(profile:Ring[],hex:string,bow:number,arch:number){
    const last=profile.length-1;
    const g=grid([12,24,36][lod],last,(u,j)=>{
      const [y,w,d,z]=profile[j];
      const a=Math.cos(u*tau),b=Math.sin(u*tau);
      const x=signed(a,.65);
      const f=signed(b,.69);
      // Use the physical lateral position so the crown does not pinch
      // as the rings taper towards their centre.
      const lateral=(x*w/.5)**2;
      // Extend only the upper back. Keep the lumbar support and the
      // contact points at the hip fixed across all detail levels.
      const lift=.096*THREE.MathUtils.smoothstep(y,.31,.67);
      const flute=.016*Math.exp(-(((Math.abs(x)-.72)/.112)**2))*Math.max(0,f)*clamp(y*5,0,1);
      return [x*w,y+lift-arch*lateral*clamp((y-.30)*3,0,1),z+d*f-bow*lateral-flute];
    });
    add(g,hex,.4);
    const {position,uv}=g.attributes;
    for(let i=0;i<position.count;i++)uv.setXY(i,.83+position.getX(i)*.17,.3+position.getY(i)*.66);
    return g;
  }
  // The upper silhouette narrows at the crown and wraps forward at the shoulders.
  const shell=roll([[-.29,0,0,.29],[-.28,.39,.085,.29],[-.18,.46,.119,.306],
    [.22,.521,.121,.366],[.515,.54,.122,.406],[.614,.54,.116,.43],
    [.657,.525,.105,.43],[.675,.505,.087,.43],[.68,.41,.052,.43],
    [.685,0,0,.43]],'#25333b',.255,.116);
  backs.add(shell);
  const pattern=tailor(add,detail,patterns?.[detail-1]);
  if(patterns)patterns[detail]=pattern;
  function block(w:number,h:number,d:number,r:number,x:number,y:number,z:number,hex:string,finish=0){
    const g=lod===0 || !r ? new THREE.BoxGeometry(w,h,d) :
      new RoundedBoxGeometry(w,h,d,1,r);
    add(g.translate(x,y,z),hex,finish);
  }
  // The forward console is an annulus all the way down to the recessed
  // base. Leave the underlying structural rail below the bottom of the cup.
  function armrest(x:number){
    const n=[8,12,20,32][detail],cz=-.329;
    // Width, length, height, squircle exponent, local light falloff.
    type Band=[number,number,number,number,number];
    function skin(center:number,bands:Band[],tone:string,finish:number,leather=false,count=n){
      const mesh=grid(count,bands.length-1,(u,j)=>{
        const [w,d,y,k]=bands[j],a=-tau*u;
        const z=center+d*signed(Math.sin(a),k);
        return [x+w*signed(Math.cos(a),k),y,z];
      });
      add(mesh,tone,finish);
      const {position:p,color:c,uv}=mesh.attributes;
      const brush=finish<0||leather ? uv.clone() : null;
      for(let i=0;i<p.count;i++){
        const j=Math.floor(i/count),dx=p.getX(i)-x,z=p.getZ(i)-center;
        const glint=Math.max(0,Math.sin(tau*i/count+.45));
        const contact=leather ? 1-.37*THREE.MathUtils.smoothstep(z,.109,.253) : 1;
        const gain=contact*bands[j][4]*(finish<0 ? .77+.29*glint**2+.13*glint**15:1);
        c.setXYZ(i,c.getX(i)*gain,c.getY(i)*gain,c.getZ(i)*gain);
        // Unwrap the leather along the arm rather than mirroring the label
        // at the centre line. The topstitch stays inside the folded edge.
        if(brush&&leather){
          // Match hide grain to the chair, independent of the arm-pad atlas.
          brush.setXY(i,dx*.58,z*.435);
        }else if(brush){
          // Share an exact radial normal around each turned ring. The
          // diagonal of a quad must not tilt the highlight sideways.
          const normal=mesh.attributes.normal;
          const sign=Math.sign(dx*normal.getX(i)+z*normal.getZ(i));
          const y=normal.getY(i), radial=sign*Math.sqrt(Math.max(0,1-y*y))/bands[j][0];
          normal.setXYZ(i,dx*radial,y,z*radial);
          // Sweep the satin texture around the turned edge. The sine
          // projection joins periodically at the last segment.
          brush.setXY(i,dx*.46,j*.033+z*.012);
          uv.setXY(i,.835+dx*.38,.49+.31*z);
        }
        if(leather)uv.setXY(i,5/6+dx*1.52,.50+z*1.52);
        else if(finish===0)uv.setXY(i,.81+dx*.23,.48+z*.36+p.getY(i)*.37);
      }
      if(brush)mesh.setAttribute('grainUV',brush);
    }
    // A dark rounded saddle continues below the joint between the two
    // pads. No exposed square corners or bright metal across the opening.
    skin(-.041,[[0,0,.115,1,.72],[.089,.389,.115,.24,1.03],
      [.094,.395,.1,.24,.81],[.094,.395,-.26,.24,.76],
      [.081,.38,-.289,.27,.45]],'#161e28',0,false,16);
    const radius=.052;
    const bottom=new THREE.CircleGeometry(.046,n).rotateX(-pi/2).translate(x,.121,cz);
    add(bottom,'#393b42');
    const floor=bottom.attributes.color;
    for(let i=0;i<floor.count;i++){
      const dim=i===0 ? .51:.22;
      floor.setXYZ(i,floor.getX(i)*dim,floor.getY(i)*dim,floor.getZ(i)*dim);
    }
    skin(cz,[[.046,.046,.121,1,.23],[.049,.049,.129,1,.40],
      [radius,radius,.187,1,1.25]],'#424653',0);
    // A turned champagne rim, with a dark undercut where it seats in the deck.
    skin(cz,[[radius,radius,.187,1,.26],[.053,.053,.194,1,.56],
      [.054,.054,.196,1,1.32],[.060,.060,.196,1,1.06],[.061,.061,.191,1,.29]],'#d7b282',-1);
    skin(cz,[[.061,.061,.191,1,.12],[.086,.102,.19,.43,.95],
      [.099,.115,.175,.42,1.04],[.098,.114,.122,.42,.64],[.087,.107,.109,.45,.38]],'#1d2b32',0);
    // Roll the hide over a shallow, sprung cushion. The two closely spaced
    // loops just below the crown form the folded welt and its shadow line.
    skin(.079,[[0,0,.224,1,1.02],[.068,.245,.219,.4,1.07],
      [.086,.266,.211,.34,1],[.098,.281,.194,.34,.92],
      [.099,.283,.181,.34,.51],[.097,.281,.177,.34,.19],
      [.099,.283,.172,.34,.96],[.098,.282,.138,.35,.84],
      [.087,.269,.113,.4,.5]],'#325953',.25,true,Math.min(n,20));
  }

  block(.872,.14,.75,0,0,-.229,-.054,'#202431');
  for(const side of [-1,1]){
    const x=side*.55;
    const first=parts.length;
    if(!lod){
      block(.19,.452,.794,0,x,-.064,-.035,'#20242c');
      block(.202,.094,.81,0,x,.165,-.041,'#325953',.25);
    }else{
      armrest(x);
      block(.145,.059,.644,0,x,-.267,.002,'#171519');
      const segments=lod===2?12:10;
      const pivot=new THREE.CylinderGeometry(.061,.061,.019,segments);
      add(pivot.rotateZ(pi/2).translate(x+side*.093,-.086,.212),'#484442',-1);
      if(lod===2){
        const inset=new THREE.CylinderGeometry(.039,.039,.023,segments);
        add(inset.rotateZ(pi/2).translate(x+side*.094,-.086,.212),'#221e1e');
      }
    }
    for(let i=first;i<parts.length;i++)consoles.set(parts[i],side);
  }
  // Inset satin welt. Follow the actual shell edges instead of spanning the
  // facets with spline chords. A shallow crown leaves room for a broad glint.
  if(lod){
    const cols=lod===2?36:24, edge=lod===2?3:2;
    const path:{p:THREE.Vector3,n:THREE.Vector3}[]=[];
    const point=(ring:number,i:number)=>{
      const index=ring*cols+i;
      path.push({p:new THREE.Vector3().fromBufferAttribute(shell.attributes.position,index),
                 n:new THREE.Vector3().fromBufferAttribute(shell.attributes.normal,index)});
    };
    for(let j=2;j<6;j++)point(j,edge);
    for(let i=edge;i<=cols/2-edge;i++)point(6,i);
    for(let j=5;j>=2;j--)point(j,cols/2-edge);
    // Round both returns without smoothing away the long straight runs.
    for(const i of [path.length-5,4]){
      const {p,n}=path[i];
      const into=(j:number)=>path[j].p.clone().sub(p).setLength(.024);
      const left=into(i-1),right=into(i+1);
      const steps=lod===2?[0,.25,.5,.75,1]:[0,.5,1];
      path.splice(i,1,...steps.map(t=>({
        p:p.clone().addScaledVector(left,(1-t)**2).addScaledVector(right,t*t),n,
      })));
    }
    // 15 mm face, 3.4 mm rise. The recessed margins carry the filtered
    // footprint of the face when it projects to less than two pixels.
    const profile=[[-1.5,.0004],[-1,.002],[-.68,.003],[0,.0034],[.68,.003],[1,.002],[1.5,.0004]];
    const xyz:number[]=[],indices:number[]=[],coords:number[]=[];
    const width=profile.length;
    path.forEach(({p,n},i)=>{
      const tangent=new THREE.Vector3();
      for(const k of [-1,1])if(path[i+k])tangent.addScaledVector(path[i+k].p.clone().sub(p).normalize(),k);
      const across=n.clone().cross(tangent).normalize();
      profile.forEach(([s,h],j)=>{
        xyz.push(...p.clone().addScaledVector(n,h).addScaledVector(across,s*.0075).toArray());
        coords.push(s,p.x/.5);
        if(!i||!j)return;
        const b=i*width+j,a=b-width-1;
        indices.push(a,b-1,a+1,a+1,b-1,b);
      });
    });
    const band=new THREE.BufferGeometry();
    band.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3));
    band.setAttribute('grainUV',new THREE.Float32BufferAttribute(coords,2));
    band.setIndex(indices);
    band.computeVertexNormals();
    add(band,'#ceaa79',-2);
    backs.add(band);
  }
  for(const g of parts){
    // One attribute slot: X selects an arm lighting probe, Y marks entire
    // backrest parts (including seams), never just the vertices above a cut.
    const side=new Int8Array(g.attributes.position.count*2);
    const arm=consoles.get(g)??0, back=Number(backs.has(g));
    for(let i=0;i<side.length;i+=2){side[i]=arm;side[i+1]=back;}
    g.setAttribute('armSide',new THREE.Int8BufferAttribute(side,2));
    if(!g.attributes.grainUV)g.setAttribute('grainUV',g.attributes.uv.clone());
    if(!g.attributes.seatShift){
      const size=4*g.attributes.position.count;
      g.setAttribute('seatShift',new THREE.Float32BufferAttribute(new Float32Array(size),4));
      g.setAttribute('seatShade',new THREE.Int16BufferAttribute(new Int16Array(size),4,true));
    }
  }
  // Keep curved surfaces indexed, even when the addon produces triangle soup.
  for(const g of parts)if(!g.index)g.setIndex(Array.from({length:g.getAttribute('position').count},(_,i)=>i));
  const geometry=mergeGeometries(parts);
  parts.forEach(g=>g.dispose());
  geometry.computeBoundingSphere();
  return geometry;
}

// Keep the pattern samplers only while preparing the adjacent levels.
export function seatLevels(){
  const patterns:SeatPattern[]=[];
  return ([0,1,2,3] as const).map(level=>seatGeometry(level,patterns));
}

export function seatLod(distance:number,prior:number,low:boolean):0|1|2|3{
  if(low)return 0;
  if(distance<(prior===3?3.9:3.45))return 3;
  if(distance<(prior===2?8.1:7.5))return 2;
  return distance<(prior===1?11.7:11.1)?1:0;
}
