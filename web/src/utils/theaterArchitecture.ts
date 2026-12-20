import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getSeatPosition3D, tierHalf, tierOffset } from '../types';
import type { ScreenLight } from './screenLight';
import { canopyHeight, carpetSurface, ceilingSurface, boothSurface, ashSurface, treadSurface, wallSurface } from './theaterSurfaces';

import { apronProfile, vault, vaultScale, vaultSection, rearZ, portal, port, bearingZ, frameRake, screenFrame } from './screenTransport';

const halfTurn = Math.PI / 2;

// A second, non-repeating set of UVs. Atlas coordinates are in texels,
// bottom left first. The six-texel gutter survives filtering at chart edges.
type Chart = [number,number,number,number];
function chart(g:THREE.BufferGeometry,[x,y,w,h]:Chart,at?:(i:number)=>number[]){
  const uv=g.getAttribute('uv');
  const out=new THREE.Uint16BufferAttribute(new Uint16Array(uv.count*2),2,true);
  for(let i=0;i<uv.count;i++){
    const [u,v]=at ? at(i) : [uv.getX(i),uv.getY(i)];
    out.setXY(i,(x+6+u*(w-12))/2048,(y+6+v*(h-12))/2048);
  }
  g.setAttribute('hallUV',out);
  return g;
}

// Merge the permanent fixtures by finish, including the reveal lights. No dynamic
// lights, bloom pass or shadow maps are needed. Geometry stays in room coordinates.
export type HallLamp = {
  name:string, pos:number[], target:number[], axis:number[], width:number, depth:number, power:number, guide?:boolean
};
export function architecture(root: THREE.Group, field: ScreenLight, lamps?:HallLamp[]) {
  const wall = new THREE.MeshLambertMaterial({map:wallSurface(),vertexColors:true});
  const wood = new THREE.MeshBasicMaterial({map:ashSurface(),vertexColors:true});
  const ceiling = new THREE.MeshBasicMaterial({map:ceilingSurface(),vertexColors:true});
  const steps = new THREE.MeshBasicMaterial({vertexColors:true});
  const guides = new THREE.MeshBasicMaterial({vertexColors:true});
  const booth = new THREE.MeshBasicMaterial({map:boothSurface()});
  const floor = new THREE.MeshLambertMaterial({map:carpetSurface(false)});
  const treads = new THREE.MeshBasicMaterial({map:treadSurface(),vertexColors:true});
  const carpet = new THREE.MeshLambertMaterial({map:carpetSurface(true),vertexColors:true});
  const batches = new Map<THREE.Material,THREE.BufferGeometry[]>();
  let rearFixture=false;
  const finishes=new Map<THREE.Material,string>([[wall,'panel'],[ceiling,'vault'],[wood,'ash'],
    [booth,'booth'],[floor,'apron'],[treads,'tread'],[carpet,'row']]);
  const {base,start}=vault;
  const {lerp,smoothstep}=THREE.MathUtils;
  // Solve each inclined frame against the same curved liner. Use the
  // section normal for the offsets so the timber and its light reveal
  // run parallel even where the turn tightens.
  function rakeAt(z:number){
    return frameRake*THREE.MathUtils.smootherstep(z,start,start+4.25);
  }
  function shell(side:number,t:number,bearing:number,inset=0):[number,number,number]{
    const rake=rakeAt(bearing);
    let z=bearing;
    for(let j=0;j<5;j++){
      const p=vaultSection(t,z);
      const next=bearing-rake*(p.y+inset*p.ny-base);
      if(Math.abs(next-z)<.00001)break;
      z=next;
    }
    const p=vaultSection(t,z);
    return [side*(p.x+inset*p.nx),p.y+inset*p.ny,z];
  }
  function add(mat:THREE.Material,g:THREE.BufferGeometry){
    if(!batches.has(mat))batches.set(mat,[]);
    if(g.index){
      const original=g;
      g=original.toNonIndexed();
      original.dispose();
    }
    g.clearGroups();
    if(mat===wood||mat===steps){
      const zone=new Uint8Array(g.attributes.position.count);
      if(rearFixture)zone.fill(1);
      g.setAttribute('rearFixture',new THREE.Uint8BufferAttribute(zone,1));
    }
    if((mat===wood||mat===steps)&&!g.hasAttribute('brassMask')){
      g.setAttribute('brassMask',new THREE.Uint8BufferAttribute(new Uint8Array(g.attributes.position.count),1,true));
    }
    if(finishes.has(mat)&&!g.hasAttribute('hallUV')){
      g.setAttribute('hallUV',new THREE.Uint16BufferAttribute(new Uint16Array(g.attributes.position.count*2),2,true));
    }
    // Keep the tiling pile independent of the painted UV and the static
    // atlas. The landing carries distance to the actual bowed rear wall.
    const p=g.attributes.position;
    if(mat===floor){
      const gap=new Float32Array(p.count);
      for(let i=0;i<p.count;i++)gap[i]=rearZ(p.getX(i))-p.getZ(i);
      g.setAttribute('wallGap',new THREE.BufferAttribute(gap,1));
    }
    if(mat===treads&&!g.hasAttribute('pileRoll')){
      g.setAttribute('pileRoll',new THREE.BufferAttribute(new Float32Array(p.count*2),2));
    }
    batches.get(mat)!.push(g);
  }
  // Parametric sheet. Winding is explicit so the stepped reveals and the
  // interior of the vault are visible from the room with single-sided materials.
  type Sample = [number,number,number,number,number,THREE.Color?,number?];
  function sheet(mat:THREE.Material,nu:number,nv:number,point:(i:number,j:number)=>Sample,flip=false,rect?:Chart,
    project?:(i:number,j:number)=>number[]){
    const xyz:number[]=[],uv:number[]=[],rgb:number[]=[],index:number[]=[],metal:number[]=[];
    for(let j=0;j<=nv;j++)for(let i=0;i<=nu;i++){
      const [x,y,z,u,v,c,mask=0]=point(i,j);
      if(mat===steps||mat===wood)metal.push(Math.round(mask*255));
      xyz.push(x,y,z);
      uv.push(u,v);
      if(c)rgb.push(c.r,c.g,c.b);
      if(!i||!j)continue;
      const d=j*(nu+1)+i,c0=d-1,b=d-nu-1,a=b-1;
      if(flip)index.push(a,d,b,a,c0,d);
      else index.push(a,b,d,a,d,c0);
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3));
    g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    if(metal.length)g.setAttribute('brassMask',new THREE.Uint8BufferAttribute(metal,1,true));
    if(rgb.length)g.setAttribute('color',new THREE.Float32BufferAttribute(rgb,3));
    g.setIndex(index);
    g.computeVertexNormals();
    if(rect)chart(g,rect,k=>project ? project(k%(nu+1),Math.floor(k/(nu+1))) : [k%(nu+1)/nu,Math.floor(k/(nu+1))/nv]);
    add(mat,g);
  }
  function block(mat:THREE.Material,w:number,h:number,d:number,x:number,y:number,z:number,hex:string,r=0,curved=false,metal=false){
    const shape=r ? new RoundedBoxGeometry(w,h,d,1,r) : new THREE.BoxGeometry(w,h,d,curved?34:1);
    const {position:p,normal:n}=shape.attributes;
    const color=new THREE.Color(hex),col=new THREE.Color();
    const colors=new THREE.BufferAttribute(new Float32Array(p.count*3),3);
    for(let i=0;i<p.count;i++){
      if(curved)p.setZ(i,p.getZ(i)+tierOffset(p.getX(i)));
      const rise=p.getY(i)/h+.5;
      const shade=mat===guides ? 1 : (.71+.29*rise)*(.83+.24*n.getY(i)+.12*n.getZ(i)-.18*n.getX(i));
      col.copy(color).multiplyScalar(shade);
      colors.setXYZ(i,col.r,col.g,col.b);
    }
    shape.setAttribute('color',colors);
    if(metal)shape.setAttribute('brassMask',new THREE.Uint8BufferAttribute(new Uint8Array(p.count).fill(255),1,true));
    add(mat,shape.translate(x,y,z));
  }

  // Sample from crown to floor. Arc length drives the grain and light
  // falloff, avoiding abrupt changes of scale at the shoulder.
  const halfPath:{side:number,t:number,s:number}[]=[];
  let length=0, prev=vaultSection(1,2);
  const arcSteps=60,stemSteps=8;
  for(let i=0;i<=arcSteps+stemSteps;i++){
    const t=i<=arcSteps ? 1-i/arcSteps : (arcSteps-i)/stemSteps;
    const p=vaultSection(t,2);
    length+=Math.hypot(p.x-prev.x,p.y-prev.y);
    halfPath.push({side:1,t,s:length});
    prev=p;
  }
  const path=[...halfPath.slice(1).reverse().map(({t,s})=>({side:-1,t,s:-s})),...halfPath];
  // Axial width, projection, light level and location of the brightest
  // part of each cove. The centre frame spans the main seating area.
  const mains=[
    {width:.92, relief:.90, light:.025, shoulder:6.8, crown:.00},
    {width:.74, relief:.82, light:.32,  shoulder:7.9, crown:.016},
    {width:1.23,relief:1.16,light:.92,  shoulder:7.2, crown:.087},
    {width:.76, relief:.85, light:.55,  shoulder:7.7, crown:.033},
    {width:1.05,relief:1,   light:.18,  shoulder:6.6, crown:.027},
  ].map((spec,i)=>({...spec,z:bearingZ[i],main:true}));
  // Leave the two end bays free of intermediate ribs. In the wide
  // bays a recessed, unlit fillet separates the two pools of light.
  const beams=mains.flatMap((frame,i)=>{
    const next=mains[i+1];
    if(!next || next.z-frame.z<3)return [frame];
    return [frame,{...frame,main:false,z:(frame.z+next.z)/2,width:.82,relief:.72,light:0}];
  });
  const depths=[start,start+.10,start+.28,start+.55,start+.92,start+1.32,start+1.83,start+2.42,start+3.05,start+3.56];
  for(const {z,width,main} of beams){
    depths.push(z);
    const samples=main ? [.155,.205,.27,.36,.44,.54,.68,.85,1.06,1.28] : [.072,.14];
    for(const d of samples)depths.push(z-width*d,z+width*d);
  }
  // Extend past the back skin to close the high end of the raked vault.
  for(let z=8;z<12.6;z+=.25)depths.push(z);
  const zs=[...new Set(depths)].sort((a,b)=>a-b);
  const warm=new THREE.Color('#ffd5a5');
  const soft=warm.clone().lerp(new THREE.Color('#b6ced6'),.44);
  const reflected=new THREE.Color('#95cabe');
  const blue=new THREE.Color('#213449');
  const ash=new THREE.Color('#424f53');
  const ink=new THREE.Color('#111c2a');
  const gauss=(t:number)=>Math.exp(-t*t);
  // Follow the actual curved junction, including the shift of each
  // vertex towards the screen as the inclined frame rises.
  function rearShade([x,,z]:[number,number,number]){
    return .12+.88*smoothstep(rearZ(x)-z,0,1.65);
  }
  // Screen-facing surfaces remain darker. Carry the warmest light
  // across the centre and let it die away before the rear canopy.
  function ambient(z:number){
    return .43+.65*smoothstep(z,-5.4,1.85)-.37*smoothstep(z,1.85,8.55);
  }
  function wash(s:number,beam:typeof beams[number]){
    const d=Math.abs(s);
    // Keep a quiet crown between the illuminated shoulders. Long light
    // tails are on the walls, not across the centre of the arch.
    const peak=gauss((d-beam.shoulder)/(1.48+.49*beam.light));
    const sweep=beam.crown+.22*gauss((d-5.8)/3.02)+.78*peak;
    return beam.light*sweep*(1-smoothstep(d,8.4,12.3));
  }
  // Export only. Sample the same raked sections and falloff as the
  // visible coves. Each strip points away from the timber onto the liner.
  if(lamps)for(const beam of mains)for(const side of [-1,1]){
    for(let k=0;k<arcSteps;k+=10){
      const {t,s}=halfPath[k+5], z=beam.z+beam.width*.205;
      const a=shell(side,halfPath[k].t,z,.115),b=shell(side,halfPath[k+10].t,z,.115);
      const axis=b.map((v,i)=>v-a[i]),width=Math.hypot(...axis)*.94;
      lamps.push({name:'Cove',pos:shell(side,t,z,.115),target:shell(side,t,z+.24,0),
        axis,width,depth:.058,power:width*62*wash(s,beam)});
    }
  }
  // Back-painted light at a recessed lip, shadow at each bearing. The
  // colour field is static vertex data, never recomputed during playback.
  sheet(ceiling,path.length-1,zs.length-1,(i,j)=>{
    const {side,t,s}=path[i],z=zs[j];
    let direct=0,indirect=0,shade=1;
    for(const beam of beams){
      const d=(z-beam.z)/beam.width;
      if(Math.abs(d)>1.4)continue;
      if(beam.main){
        // Soft shoulder beyond the warm lip, with a longer, cooler tail.
        const distance=Math.abs(d)-.165;
        const spread=d<0 ? .168 : .226;
        const flux=wash(s,beam)*(d<0 ? .51 : .8);
        direct+=flux*.72*gauss(distance/spread);
        indirect+=flux*.28*gauss(distance/(spread*3.8))*(1-smoothstep(Math.abs(d),1.08,1.4));
      }
      shade*=1-.82*gauss(d/(beam.main ? .139 : .07));
    }
    const color=ink.clone().lerp(blue,.60).multiplyScalar(shade*ambient(z))
      .add(warm.clone().multiplyScalar(direct*shade))
      .add(soft.clone().multiplyScalar(indirect*shade))
      .add(reflected.clone().multiplyScalar(.013*gauss((Math.abs(s)-8.1)/3.1)*shade*ambient(z)));
    const setback=smoothstep(z,start,-3.8);
    const point=shell(side,t,z);
    color.multiplyScalar((.11+.89*setback)*rearShade(point));
    return [...point,s/2.2,z/2.2,color];
  },false,[0,0,1008,760],(i,j)=>[.5+.5*path[i].s/length,(zs[j]-start)/(zs[zs.length-1]-start)]);

  type Section=[depth:number,dz:number,level:number][];
  // The section runs from the liner to a recessed light tray, then folds
  // back under a graphite baffle. A narrow brass return separates the
  // baffle from the radiused walnut fascia. Mirror it about the beam axis.
  const moulding:Section=[
    [-.012,-.119,.12],[.046,-.119,.31],[.065,-.128,.52],
    [.068,-.169,.96],[.077,-.175,1.10],[.085,-.172,.98],
    [.087,-.131,.41],[.105,-.127,.18],[.135,-.127,.32],
    [.144,-.175,.72],[.153,-.181,1.04],[.167,-.179,.64],
    [.173,-.172,.30],[.174,-.146,.14],[.185,-.146,.24],
    [.19,-.158,.55],[.201,-.159,.86],[.205,-.154,.46],
    [.205,-.145,.23],[.215,-.145,.54],[.224,-.157,.86],
    [.25,-.157,.97],[.267,-.15,1.12],[.277,-.136,1.05],
    [.281,-.113,.94],[.284,-.060,.81],[.285,0,.78]
  ];
  const graphite=new THREE.Color('#303646');
  const brass=new THREE.Color('#b9aa8c');
  const primary:Section=[...moulding,...moulding.slice(0,-1).reverse().map(([d,z,l]):Section[number]=>[d,-z,l])];
  const rib:Section=[[-.01,-.039,.18],[.086,-.039,.44],[.097,-.029,1.13],[.097,.029,.71],[.086,.039,.44],[-.01,.039,.18]];
  beams.forEach((beam,k)=>{
    const {z,main,width,relief}=beam,profile=main?primary:rib;
    const offsets=[0];
    for(let j=1;j<profile.length;j++)offsets.push(offsets[j-1]+Math.hypot(
      (profile[j][0]-profile[j-1][0])*relief,(profile[j][1]-profile[j-1][1])*width));
    const gain=ambient(z)*(main ? 1 : .22);
    sheet(wood,path.length-1,profile.length-1,(i,j)=>{
      const {side,t,s}=path[i];
      const [d,dz,level]=profile[j];
      const edge=Math.min(j,profile.length-1-j);
      const tray=main && edge<=12, trim=main && edge>=15 && edge<=17;
      const light=wash(s,beam);
      const cove=main ? 1.16*gauss((edge-4.25)/1.14)+.13*gauss((edge-9)/2.4) : 0;
      const tone=trim ? brass : main && edge<19 ? graphite : ash;
      const color=tone.clone().multiplyScalar((trim ? .41:.36)*gain+(tray ? .35:.32)*light)
        .add(warm.clone().multiplyScalar(light*cove*(dz<0 ? .70 : .96)));
      color.multiplyScalar(level*(.19+.81*smoothstep(t,-.73,.39)));
      const point=shell(side,t,z+dz*width,d*relief);
      return [...point,s/2.7+z,offsets[j]*1.3+k*.17,color,trim?1:0];
    },false,[0,760+k*54,1008,54],(i,j)=>[.5+.5*path[i].s/length,offsets[j]/offsets[profile.length-1]]);
  });

  // Fit each upholstered panel between consecutive inclined ribs. The dark
  // liner stays visible in narrow joints. All offsets follow the shell
  // normal and every panel gets its own inset chart, including its returns.
  const returnCount=3, returnPitch=.90;
  const dadoStart=start+returnCount*returnPitch;
  const bays=[{z:dadoStart,width:0,main:false},...beams];
  const panels:{lo:number,hi:number}[]=[];
  for(let i=1;i<bays.length;i++){
    const a=bays[i-1],b=bays[i];
    const lo=a.z+a.width*(a.main ? .185:.044)+.014;
    const hi=b.z-b.width*(b.main ? .185:.044)-.014;
    const count=hi-lo>1.42 ? 2 : 1;
    for(let k=0;k<count;k++)panels.push({
      lo:lerp(lo,hi,k/count)+.007,hi:lerp(lo,hi,(k+1)/count)-.007
    });
  }
  // Return, rolled leather-like edge, flat sound-absorbing centre. The
  // inner backing never protrudes in front of the unlit dividing ribs.
  const edging=[0,.005,.016,.036,.077,.23,.50,.77,.923,.964,.984,.995,1];
  const depth=[.004,.034,.054,.062,.065,.068,.069];
  const shade=[.085,.23,.73,1.22,1.035,1,1];
  const panelTop=(z:number)=>2.47+.93*smoothstep(z,-2.94,3.75);
  const panelBottom=(z:number)=>base+.035+1.15*smoothstep(z,-3.04,2.4);
  function linerAt(side:number,z:number,h:number,inset:number){
    return shell(side,h/(vaultSection(0,z-rakeAt(z)*h).y-base)-1,z,inset);
  }
  const yStops=[0,.006,.015,.033,.105,.38,.67,.88,.964,.986,.994,1];
  const chartWidth=Math.floor(1024/panels.length);
  const panelBounce=new THREE.Color(1.23,1.14,1.05);
  for(const side of [-1,1]){
    panels.forEach(({lo,hi},index)=>{
      const felt=1+.033*Math.sin(index*4.38+side*1.74);
      sheet(wall,edging.length-1,yStops.length-1,(i,j)=>{
        const u=edging[i],v=yStops[j],bearing=lerp(lo,hi,u);
        // Round in the plane of the upholstery before following the risers.
        const r=.047,d=Math.min(v,1-v)*(panelTop(bearing)-panelBottom(bearing));
        const cut=d<r ? r-Math.sqrt(d*(2*r-d)) : 0;
        const z=lerp(lo+cut,hi-cut,u);
        const a=Math.min(i,edging.length-1-i),b=Math.min(j,yStops.length-1-j);
        const y=lerp(panelBottom(z),panelTop(z),v);
        const inset=Math.min(depth[a],depth[b])+.006*Math.sin(Math.PI*u)*Math.sin(Math.PI*v);
        const point=linerAt(side,z,y-base,inset);
        const fade=(.16+.84*smoothstep(z,start,-3.2))*ambient(z)*rearShade(point);
        const edgeDistance=Math.min(z-lo,hi-z);
        const contact=(1-.38*gauss(edgeDistance/.061))*(1-.44*gauss(v/.065)-.24*gauss((1-v)/.036));
        const gain=shade[a]*shade[b]*contact*(.64+.78*v+.23*gauss((v-.85)/.23));
        // A hint of the same cove gradient reaches the upholstered wall
        // near its upper edge. Keep the base and stage returns neutral.
        const bounce=v*v*smoothstep(z,-4,1.2)*(1-smoothstep(z,3.9,6.6));
        const c=new THREE.Color(.94,1.06,1.09).lerp(panelBounce,bounce)
          .multiplyScalar(fade*gain*felt);
        return [...point,(z+8.4)/2.2,(y-base)/2.2,c];
      },side<0,[(side<0?0:1024)+index*chartWidth,1664,chartWidth,384]);
    });
    // Continuous recessed plinth behind the front and rear risers. Reuse
    // the dark trim batch, leaving the stage and aisle lamps unchanged.
    const zsBase=[dadoStart,...zs.filter(z=>z>dadoStart&&z<=bays[bays.length-1].z)];
    // A slim cap returns into the shell above the shadow joint, passing
    // behind the ribs. No light strip along the horizontal seam.
    const cap=[[.004,.004,.12],[.014,.041,.25],[.031,.043,.67],[.037,.039,.91],[.042,.001,.22]];
    sheet(steps,zsBase.length-1,cap.length-1,(i,j)=>{
      const z=zsBase[i],[offset,inset,gain]=cap[j];
      const h=panelTop(z)-base+offset;
      const point=linerAt(side,z,h,inset);
      return [...point,z,h,graphite.clone().multiplyScalar(gain*ambient(z)*rearShade(point))];
    },side<0);
    const baseProfile=[[0,.012,.42],[.84,.018,.62],[.95,.036,.97],[1,.036,.28],[1.03,.01,.14]];
    sheet(steps,zsBase.length-1,baseProfile.length-1,(i,j)=>{
      const z=zsBase[i],[p,inset,gain]=baseProfile[j];
      const h=(.042+1.15*smoothstep(z,-3.04,2.4))*p;
      const point=linerAt(side,z,h,inset);
      return [...point,z,h,graphite.clone().multiplyScalar(gain*ambient(z)*rearShade(point))];
    },side<0);
  }

  // The recessed front pocket has a continuous rolled edge. Finish the
  // returns in dark pleats behind it, outside every screen sight line.
  const lip:Section=[[-.034,-.09,.24],[.046,-.045,.68],[.057,.006,1],[.045,.049,.65],[-.012,.061,.28]];
  sheet(steps,path.length-1,lip.length-1,(i,j)=>{
    const {side,t,s}=path[i], [d,dz,shade]=lip[j];
    return [...shell(side,t,start+dz,d),s,d+dz,new THREE.Color('#101722').multiplyScalar(shade)];
  });
  // Three unlit acoustic returns between the drape and the first bay.
  // The folds are deep at the stage, then recede into the vaulted liner.
  // Use the same inclined sections as the wall and the same 90 cm module.
  const reveal:Section=[[-.02,0,.09],[.112,.018,.24],[.13,.05,.72],
    [.13,.084,.95],[.06,.77,.53],[.05,.829,.31],[-.02,.845,.08]];
  for(let bay=0;bay<returnCount;bay++){
    sheet(steps,path.length-1,reveal.length-1,(i,j)=>{
      const {side,t,s}=path[i], [d,dz,shade]=reveal[j];
      const point=shell(side,t,start+.10+bay*returnPitch+dz,d);
      const c=new THREE.Color('#2a3544').multiplyScalar(shade*(.48+.24*bay)
        *(.22+.78*smoothstep(point[1],base,3.8)));
      return [...point,s,dz+d*.52,c];
    });
  }
  for(const side of [-1,1]){
    // The parked velvet sits behind the sliding cloth and outside the picture.
    const heights=[.138,.152,.205,.225,.238,.44,1.5,3.3,5.4,6.3,vault.frontHeight-.38];
    sheet(steps,96,heights.length-1,(i,j)=>{
      const t=i/96,y=heights[j];
      const a=t*Math.PI*12+1.02*Math.sin(t*11+y*.16)+.48*Math.sin(t*21+side)
        +.47*Math.exp(-y)*Math.sin(t*16);
      const scallop=Math.sin(a)+.22*Math.sin(2*a+.57);
      const gain=(.52+.32*Math.sin(a+.47)+.16*Math.sin(2*a+.73))*
        (.39+.52*smoothstep(y,0,1.52)+.59*gauss((y-6.1)/1.12));
      const inner=screenFrame.width/2+.175;
      const c=new THREE.Color('#291720').multiplyScalar(gain*(j===3 ? .55 : 1)*(.44+.56*smoothstep(t,0,.48)));
      return [side*lerp(inner,vault.frontHalf+.06,t),y,-8.76+.035*scallop,t,y,c];
    },side<0);
  }

  // Conceal the track and the top of the stacked side folds. The lower
  // return stays above the aperture even along the front row sightlines.
  const header=[[6.944,-8.79,.28],[6.944,-8.36,.44],[6.952,-8.338,.69],
    [6.974,-8.33,.95],[7.12,-8.33,.65],[7.32,-8.37,.25]];
  sheet(steps,48,header.length-1,(i,j)=>{
    const x=(i/24-1)*6.4,[y,z,k]=header[j];
    return [x,y,z,x,y,new THREE.Color('#121724').multiplyScalar(k)];
  });
  rearFixture=true;
  // Cut real openings out of one bowed rear skin. Subdivide in X to
  // follow its curvature even over the long runs above the door heads.
  const {top,half,radius:round}=portal;
  // Superelliptic corners ease into both the jamb and the lintel.
  const cornerPower=2.55;
  const head=(t:number)=>{
    const u=Math.max(0,(Math.abs(t)-half+round)/round);
    return top-round+round*Math.max(0,1-u**cornerPower)**(1/cornerPower);
  };
  // The projection bay sits between two rolled acoustic cheeks. Ease the
  // relief back to zero at the cornice and keep the window in its old plane.
  const cheek=[[port.half,0],[2.06,0],[2.19,.004],[2.24,.006],[2.26,-.008],
    [2.279,-.008],[2.291,.021],[2.31,.054],[2.35,.084],[2.45,.11],
    [2.63,.126],[2.91,.136],[3.18,.131],[3.45,.112],[3.68,.086],
    [3.796,.069],[3.827,.057],[3.844,.032],[3.85,.004],[3.86,0]];
  function rearSkin(xs:number[],lower:(x:number)=>number,upper:number,profile?:number[][]){
    const heights=profile?[portal.base,.97,1.01,1.08,1.24,2.4,4.24,5.18,5.54,5.66,5.72,5.76,5.79,upper]:[0,1];
    function ordinate(x:number,j:number){
      if(j===0)return lower(x);
      if(j===heights.length-1)return upper;
      return heights[j]+(canopyHeight(x)-5.76)*smoothstep(heights[j],4.24,5.66);
    }
    sheet(booth,xs.length-1,heights.length-1,(i,j)=>{
      const x=xs[i],y=ordinate(x,j);
      const relief=profile?.[i][1]??0;
      const z=rearZ(x)-relief*smoothstep(y,.97,1.08)*smoothstep(canopyHeight(x)-y,0,.10);
      return [x,y,z,(.5-x/16.8)*.496+.002,.504+(y-portal.base)/(10.65-portal.base)*.493];
    },true,[0,1138,652,430],(i,j)=>[(xs[i]+8.35)/16.7,(ordinate(xs[i],j)-portal.base)/(10.65-portal.base)]);
  }
  const line=(a:number,b:number,n:number)=>Array.from({length:n+1},(_,i)=>lerp(a,b,i/n));
  const center=line(-port.half,port.half,40);
  rearSkin(center,()=>.86,port.y-port.height/2);
  rearSkin(center,()=>port.y+port.height/2,10.65);
  for(const side of [-1,1]){
    const cx=side*portal.x,lo=cx-half,hi=cx+half;
    const profile=side<0?[...cheek].reverse():cheek;
    rearSkin(profile.map(([x])=>x*side),()=>portal.base,10.65,profile);
    rearSkin(line(side<0?-8.35:3.86,lo,24),()=>portal.base,10.65);
    rearSkin(line(hi,side<0?-3.86:8.35,24),()=>portal.base,10.65);
    const xs=line(0,halfTurn,24).map(a=>lo+round*(1-Math.cos(a)**(2/cornerPower)));
    xs.push(...line(0,halfTurn,24).map(a=>hi-round*(1-Math.sin(a)**(2/cornerPower))));
    rearSkin(xs,x=>head(x-cx),10.65);

    // The arch turns into a deep curved soffit. Light is reflected only
    // inside the recess, fading towards the threshold and the door leaf.
    const h=top-round;
    const jambHeights=[portal.base,portal.base+.058,portal.base+.16,...line(portal.base+.32,h,9)];
    const contour=[...jambHeights.map(y=>[lo,y]),
      ...xs.slice(1,-1).map(x=>[x,head(x-cx)]),...jambHeights.slice().reverse().map(y=>[hi,y])];
    const leafZ=rearZ(cx)+portal.depth;
    // Unit normals within the elevation, so a mitred frame keeps its gauge
    // all the way round the crown. Positive offsets project into the opening.
    const jamb=contour.map(([x,y],i)=>{
      const a=contour[Math.max(0,i-1)],b=contour[Math.min(i+1,contour.length-1)];
      const dx=b[0]-a[0],dy=b[1]-a[1],r=Math.hypot(dx,dy);
      return {x,y,nx:dy/r,ny:-dx/r};
    });
    // Shadow gap, rolled bronze arris, illuminated lining, recessed stop.
    // Depth becomes a fraction only inside the recess: the front follows
    // the bowed wall, but the door stop is parallel to the flat leaf.
    const frame:[number,number,number,string,number][]=[
      [-.094,0,.12,'#161318',0],[-.089,-.018,.44,'#161318',0],
      [-.077,-.022,.37,'#161318',0],[-.071,-.039,.56,'#474843',0],
      [-.061,-.043,.62,'#706c62',0],[-.036,-.043,.66,'#736d5e',0],
      [-.03,-.04,.87,'#ab9c81',0],[-.022,-.034,.48,'#7e7565',0],
      [-.019,-.016,.24,'#20222a',0],[-.006,-.016,.33,'#161821',0],
      [0,0,.47,'#1b2028',.004],[0,.065,.74,'#222634',.032],
      [0,.145,.91,'#282833',.18],[0,.235,1,'#282831',.265],
      [0,.4,.87,'#222531',.17],[0,.65,.65,'#212530',.058],
      [0,.85,.44,'#1a1e25',.012],[.014,.857,.31,'#4c4941',.008],
      [.035,.88,.48,'#766c59',.005],[.041,.9,.43,'#675e50',0],
      [.041,.96,.36,'#302e2d',0],[.033,1,.14,'#161a22',0]
    ];
    sheet(steps,jamb.length-1,frame.length-1,(i,j)=>{
      const {x,y,nx,ny}=jamb[i],[off,d,gain,tone,glow]=frame[j];
      const xx=x+nx*off,yy=y+ny*off,wallZ=rearZ(xx);
      const fall=smoothstep(yy,portal.base,top);
      // The concealed lintel light grazes the inside of the arch. The
      // trim stays in shadow; the jamb darkens where it meets the sill.
      const reveal=.68+.32*gauss((xx-cx)/half);
      const foot=.58+.42*smoothstep(yy,portal.base,portal.base+.22);
      const c=new THREE.Color(tone).multiplyScalar(gain*(.29+.59*fall))
        .add(warm.clone().multiplyScalar(glow*reveal*(.016+1.29*fall**2)))
        .multiplyScalar(foot);
      return [xx,yy,d<0 ? wallZ+d : lerp(wallZ,leafZ,d),i*.105,d,c,j>=4&&j<=7 ? 1:0];
    });
    // Recessed slab with a bevel and two narrow vertical reveals. Map the
    // entire leaf continuously across the raised stiles and central field.
    const stiles=[[0,0],[.21,0],[.23,.013],[.241,.013],[.25,0],
      [.59,0],[.598,.013],[.607,.013],[.617,0],[1,0]];
    const rails=[[0,.006],[.019,.006],[.024,0],[1,0]];
    sheet(booth,stiles.length-1,rails.length-1,(i,j)=>{
      const [t,dx]=stiles[i],[v,dy]=rails[j],u=side<0?t:1-t;
      return [cx+(u-.5)*2.08,portal.base+v*3.49,leafZ+dx+dy,
        .503+.244*t,.256+.739*v];
    },side<0,[1352+(side+1)*158,1200,316,332],(i,j)=>[stiles[i][0],rails[j][0]]);
    // A dark saddle with rolled satin edges. The ends narrow into the
    // architrave instead of terminating in two exposed square cuts.
    const sill=[[-.088,-.002,.14,0],[-.082,.001,.24,0],[-.078,.002,.13,0],
      [-.075,.002,.26,1],[-.072,.005,.58,1],[-.068,.006,.76,1],
      [-.058,.006,.50,1],[-.054,.005,.32,1],[-.052,.004,.16,0],
      [-.049,.004,.25,0],[-.045,.005,.87,0],[.015,.005,.78,0],
      [.019,.004,.22,0],[.022,.004,.18,1],[.026,.005,.48,1],
      [.035,.005,.39,1],[.04,.003,.25,1],[.046,-.001,.12,0]];
    const saddleX=[-half-.053,-half-.022,...line(-half,half,28),half+.022,half+.053];
    sheet(steps,saddleX.length-1,sill.length-1,(i,j)=>{
      const x=cx+saddleX[i],[d,h,g,metal]=sill[j];
      const tuck=smoothstep(Math.abs(saddleX[i]),half-.035,half+.052);
      const tint=metal?brass.clone():new THREE.Color('#4e504e');
      const end=d<-.043?-.038+(d+.043)*.09:d;
      return [x,portal.base+.001+h,rearZ(x)+lerp(d,end,tuck),x*.061,d*4.5,
        tint.multiplyScalar(g*(1-.56*tuck)),metal];
    },true);
    lamps?.push({name:'Lintel',pos:[cx,top-.08,rearZ(cx)+.105],target:[cx,portal.base,leafZ-.18],
      axis:[1,0,rearZ(cx+.5)-rearZ(cx-.5)],width:half*1.36,depth:.065,power:19});
    const handle=cx-side*.46;
    block(steps,.103,.758,.019,handle,2.05,leafZ-.012,'#130f12',.009);
    for(const dy of [-.251,.251]){
      block(steps,.046,.046,.088,handle,2.05+dy,leafZ-.06,'#857763',.009,false,true);
    }
    // Turned pull with brushed end caps and two dark separating rings.
    const grip=[[0,.019,.7],[.217,.019,.74],[.22,.018,.31],[.223,.018,.24],
      [.226,.02,.94],[.296,.02,1.07],[.302,.018,1.24],[.304,.014,.73],[.304,0,.54]];
    const shaft=[...grip.slice(1).reverse().map(([h,r,k])=>[-h,r,k]),...grip];
    sheet(steps,24,shaft.length-1,(i,j)=>{
      const a=i*Math.PI/12,[h,r,k]=shaft[j],t=Math.sin(a)*side;
      const sheen=.35+.37*Math.cos(a-.24)+.84*gauss((t+.53)/.22)+.32*gauss((t-.79)/.27);
      const c=brass.clone().multiplyScalar(k*Math.max(.16,sheen)*(.73+h*.34));
      return [handle+r*Math.sin(a),2.05+h,leafZ-.111-r*Math.cos(a),i/24,h,c,1];
    },true);
  }

  // A narrow projection slit follows the curved face. Deep black internal
  // lining isolates the smoked lens glass; no posts cut across the vault.
  for(const side of [-1,1]){
    sheet(steps,center.length-1,1,(i,j)=>{
      const x=center[i];
      return [x,port.y+side*port.height/2,lerp(rearZ(x),vault.back+port.depth,j),0,0,
        new THREE.Color(side<0?'#1e2028':'#080b12')];
    },side<0);
    const depth=vault.back+port.depth-rearZ(port.half);
    block(steps,.04,port.height,depth,side*(port.half+.02),port.y,rearZ(port.half)+depth/2,'#090b11');
  }
  sheet(booth,1,1,(i,j)=>[(i-.5)*port.half*2,port.y+(j-.5)*port.height,
    vault.back+port.depth,.002+i*.496,.288+j*.137],true,[1352,1532,632,128]);

  // Rounded, graphite-lined rebate. The face overlaps the square corners
  // of the structural cut, leaving the aperture and central sightline clear.
  const rebate=[[.096,-.002,.19],[.08,.009,.26],[.061,.023,.52],[.052,.026,.84],
    [.041,.026,1],[.032,.023,.59],[.014,.006,.26],[0,-.025,.13],[-.013,-.104,.08]];
  const corners=[0,1,2,3].flatMap(k=>line(0,halfTurn,10).map(a=>k*halfTurn+a));
  const outline:{x:number,y:number,nx:number,ny:number}[]=[];
  for(const [i,a] of corners.entries()){
    const k=Math.floor(i/11),nx=Math.cos(a),ny=Math.sin(a);
    const x=(k===0||k===3?1:-1)*(port.half-.108),y=(k<2?1:-1)*(port.height/2-.108);
    if(i%11===0 && (k===1||k===3)){
      for(let n=1;n<40;n++)outline.push({x:lerp(-x,x,n/40),y,nx,ny});
    }
    outline.push({x,y,nx,ny});
  }
  outline.push(outline[0]);
  sheet(steps,outline.length-1,rebate.length-1,(i,j)=>{
    const {x,y,nx,ny}=outline[i],[r,d,k]=rebate[j];
    const xx=x+(.108+r)*nx,yy=y+(.108+r)*ny;
    return [xx,port.y+yy,rearZ(xx)-d,xx,yy,graphite.clone().multiplyScalar(k*(1-.38*ny)),.45];
  },true);

  // The booth sits under a continuous canopy. The ends drop over the
  // two entrances and meet the last structural bay at the spring line.
  const canopyY=canopyHeight;
  const overhang=(x:number)=>.91+.26*(x/7.65)**2;
  if(lamps)for(let i=-3;i<3;i++){
    const x=(i+.5)*2.42;
    lamps.push({name:'Rear',pos:[x,canopyY(x)+.195,rearZ(x)-overhang(x)*.68],
      target:[x,canopyY(x)+.64,rearZ(x)],axis:[1,canopyY(x+.5)-canopyY(x-.5),rearZ(x+.5)-rearZ(x-.5)],
      width:2.36,depth:.09,power:12+21*gauss((Math.abs(x)-4.68)/1.65)});
  }
  // Thin rolled lip. A single dark joint separates the canopy from its wash.
  const cornice:Section=[[-.03,-.03,.07],[.66,-.038,.22],[.97,-.038,.46],
    [1,-.014,1.12],[1,.022,.68],[.98,.043,.19],[.97,.115,.84],
    [.944,.155,1.3],[.83,.155,.37],[.74,.09,.11],[.025,.08,.035]];
  sheet(wood,120,cornice.length-1,(i,j)=>{
    const x=(i/120-.5)*15.46,[d,h,tone]=cornice[j];
    const shoulder=gauss((Math.abs(x)-5.25)/1.75);
    const end=smoothstep(Math.abs(x),6.15,7.65);
    const colour=ash.clone().multiplyScalar(tone*(.53+.26*shoulder)*(1-.55*end));
    return [x,canopyY(x)+h*(1-.4*end),rearZ(x)-overhang(x)*d,x/3,d+h,colour];
  },true,[0,1568,652,96]);

  // Quiet, broad folds above the cornice. Feather both the relief and
  // light toward the centre so the eye follows the two shoulders.
  const levels=[0,.14,.25,.41,.68,1,1.32,1.7,2.2,2.8,3.5,4.2,5.9];
  const fold=[[0,.014,.70],[.12,.014,.73],[.22,.068,1.08],[.91,.068,.95],[1,.014,.70]];
  const count=52, n=fold.length-1;
  sheet(wood,count*n,levels.length-1,(i,j)=>{
    const k=Math.min(count-1,Math.floor(i/n));
    const [t,d,shade]=fold[i-k*n],x=lerp(-7.92,7.92,(k+t)/count);
    const a=levels[j],y=canopyY(x)+a;
    const spread=.36+.64*gauss((Math.abs(x)-4.68)/1.65);
    const colour=blue.clone().multiplyScalar(.55-.46*smoothstep(a,.91,4.5))
      .add(warm.clone().multiplyScalar(.19*spread*Math.exp(-2.45*Math.max(0,a-.16))));
    colour.multiplyScalar(lerp(1,shade,spread*(1-smoothstep(a,.45,2.9))));
    return [x,y,rearZ(x)-.012-d*spread,a,x,colour];
  },true,[652,1138,356,284],(i,j)=>[i/(count*n),levels[j]/levels[levels.length-1]]);

  // Two consecutive flitches opened like a book. Cut the centre quirk
  // into the solid profile, retaining an uninterrupted atlas along the reveal.
  const halfLeaf=[
    [0,.002,.06],[.0065,.002,.12],[.009,.053,.42],[.012,.065,1.19],
    [.017,.067,.81],[.021,.038,.18],[.028,.038,.12],[.031,.081,.66],[.036,.09,1.14],[.056,.09,.96],
    [.25,.09,1],[.456,.09,.98],[.487,.09,1],[.493,.089,1.12],
    [.496,.084,.67],[.497,.073,.19],[.5,.073,.08]];
  const veneer=[...halfLeaf,...halfLeaf.slice(0,-1).reverse().map(([t,d,k])=>[1-t,d,k])];
  // Plinth and end caps return into the felt instead of meeting it flush.
  const drops=[[0,.36,.38],[.021,.36,.57],[.026,.53,.76],[.032,.46,.34],
    [.036,.62,.19],[.039,.95,.73],[.042,1,1.06],[.08,1,1],[.44,1,1],
    [.76,1,1],[.91,1,1],[.98,1,.98],[.991,.93,.56],[1,.52,.26]];
  for(const side of [-1,1]){
    sheet(wood,veneer.length-1,drops.length-1,(i,j)=>{
      const [t,d,shade]=veneer[i],x=side*lerp(3.86,portal.x-half-.17,t);
      const [a,depth,tone]=drops[j],y=lerp(portal.base,canopyY(x)-.047,a);
      const metal=Math.min(i,veneer.length-1-i)<=6;
      const pin=j===2;
      const leaf=side*(t<.5?-1:1);
      const contact=(1-.42*gauss((a-.037)/.033)-.47*gauss((a-1)/.04));
      const colour=(pin ? brass : metal ? graphite : ash).clone()
        .multiplyScalar(tone*shade*contact*(.25+.30*a+.32*gauss((a-.83)/.235))*(metal?1.34:1+leaf*.036));
      const across=Math.min(t,1-t);
      const grain=a<.036 ? [x/2.6,y*.7] : [y/4.27+side*.126,.17+across*1.18+side*.083];
      const crown=metal?0:.004*Math.sin(across*2*Math.PI)*Math.sin(a*Math.PI)*(1+leaf*.38);
      return [x,y,rearZ(x)-d*depth-crown,grain[0],grain[1],colour,pin||metal?1:0];
    },side>0,[side<0?652:830,1422,178,242],(i,j)=>[veneer[i][0],drops[j][0]]);
  }
  // Recessed skirting runs under the felt only, stopping at the veneer
  // and both architraves. Match the curved footprint of the rear wall.
  const skirting=[[0,.041,.12],[.005,.039,.32],[.009,.034,.54],
    [.011,.031,.30],[.011,.019,.13],[.019,.019,.12],[.020,.031,.27],
    [.024,.034,.61],[.029,.035,.84],[.077,.035,.70],[.081,.034,.90],
    [.084,.031,.95],[.086,.026,.51],[.086,.013,.17],[.105,.013,.16],[.111,0,.12]];
  for(const [lo,hi] of [[-3.86,3.86],[-8.3,-portal.x-half-.088],[portal.x+half+.088,8.3]]){
    const width=hi-lo,n=Math.ceil(width*8);
    sheet(steps,n,skirting.length-1,(i,j)=>{
      const x=lerp(lo,hi,i/n),[h,d,k]=skirting[j];
      const trim=j>=10&&j<=12;
      const tone=trim?new THREE.Color('#716d60'):new THREE.Color('#2a3640');
      return [x,portal.base+h,rearZ(x)-d,x*.06,h*3.2,tone.multiplyScalar(k*(trim?.41:1)),trim?1:0];
    },true);
  }
  rearFixture=false;
  // Curved platform with a rolled nosing. Keep the curtain hem and the
  // bottom edge of the projected picture clear from all 21 seats.
  const rim=[[-.19,-.014,.24],[.052,0,.43],[.059,-.009,.21],[.07,-.009,.18],
    [.074,.002,.75],[.081,.002,.52],[.086,-.008,.22],[.096,-.003,.42],
    [.112,-.007,.78],[.125,-.021,1.04],[.129,-.051,1.15],[.129,-.093,.94]];
  function edge(x:number){
    return -7.13-.011*x*x-.80*(x/6.09)**12;
  }
  sheet(steps,96,rim.length-1,(i,j)=>{
    const x=(i/96-.5)*12.18,[y,d,shade]=rim[j];
    return [x,y,edge(x)+d,x,y-d,new THREE.Color(j===4||j===5 ? '#594739':'#1b1e29').multiplyScalar(shade)];
  });
  sheet(steps,96,1,(i,j)=>{
    const x=(i/96-.5)*12.18;
    return [x,.129,j?-8.9:edge(x)-.093,x,j,new THREE.Color(j?'#151825':'#2b3142')];
  });
  const apron=new THREE.PlaneGeometry(16.4,5.965,164,24).rotateX(-halfTurn).translate(0,base,-5.8575);
  chart(apron,[1008,0,1040,438]);
  const {position,uv}=apron.attributes;
  for(let i=0;i<position.count;i++){
    // The shallow incline dies out before the first row.
    const z=position.getZ(i);
    position.setZ(i,z+tierOffset(position.getX(i))*smoothstep(z,-6,-2.875));
    // The continuous incline ends at a short, shadowed carpeted riser.
    const delta=z-edge(position.getX(i));
    const drop=.125*smoothstep(z,-8.57,-7.46)*(1-smoothstep(delta,0,3.92));
    position.setY(i,apronProfile(z).y-drop);
    uv.setY(i,(1+2*uv.getY(i))/3);
  }
  apron.computeVertexNormals();
  add(floor,apron);
  const run=2.15/3, rise=.58/3;
  const aisle=1.92,outer=tierHalf+aisle;
  // Continue the cove falloff on the walking surfaces, leaving the
  // individual guide lights independent and readable in the dark.
  function terraceLight(g:THREE.PlaneGeometry){
    const p=g.attributes.position;
    const c=new THREE.Float32BufferAttribute(new Float32Array(3*p.count),3);
    for(let i=0;i<p.count;i++){
      const gain=.12+.83*ambient(p.getZ(i));
      c.setXYZ(i,gain,gain,gain);
    }
    g.setAttribute('color',c);
    return g;
  }
  // Depth from the riser, height from the tread, local pile compression.
  // The first point is the underside. The last two meet the original flat
  // receiver tangentially without changing its UVs or the walking height.
  const roll=[
    [-.016,-.033,1],[-.020,-.031,.86],[-.022,-.027,.54],[-.022,-.019,.30],
    [-.021,-.013,.17],[-.018,-.008,.11],[-.013,-.003,.05],[-.007,0,.02],
    [0,.001,0],[.012,.002,0],[.028,.002,0],[.044,.001,.11],[.054,.001,.14]
  ];
  const fillet=[
    [.008,-.055,.14,0],[-.009,-.055,.18,0],[-.014,-.053,.30,0],
    [-.016,-.051,.23,1],[-.018,-.049,.58,1],[-.018,-.043,.48,1],
    [-.017,-.041,.75,1],[-.015,-.040,.34,1],[-.012,-.040,.19,0],
    [-.011,-.036,.12,0],[-.012,-.034,.17,0],[-.016,-.033,.21,0]
  ];
  function rollTread(side:number,x:number,top:number,front:number){
    // Unwrap along the roll's arc. A planar projection would stretch
    // the fibres vertically and collapse the tangent at the leading edge.
    const segments=12;
    const face=new THREE.PlaneGeometry(aisle,1,segments,roll.length-1);
    const {position:p,uv}=face.attributes;
    const data=new THREE.Float32BufferAttribute(new Float32Array(2*p.count),2);
    let along=.054;
    for(let j=roll.length-1;j>=0;j--){
      const [d,h,press]=roll[j];
      if(j+1<roll.length)along-=Math.hypot(d-roll[j+1][0],h-roll[j+1][1]);
      for(let k=0;k<=segments;k++){
        const id=j*(segments+1)+k,u=k/segments;
        p.setXYZ(id,x+aisle*(u-.5),top+h,front+d);
        uv.setXY(id,side<0?1-u:u,.72+.28*smoothstep(d,.007,.054));
        data.setXY(id,d-along,press);
      }
    }
    face.computeVertexNormals();
    face.setAttribute('pileRoll',data);
    add(treads,terraceLight(face));
    // Return the pressed edge into a recessed graphite channel above
    // the narrow satin insert. Leave the diffuser aperture below intact.
    sheet(steps,segments,fillet.length-1,(k,j)=>{
      const xx=x+aisle*(k/segments-.5),[d,h,g,m]=fillet[j];
      const c=m?brass.clone().multiplyScalar(.70):graphite.clone();
      return [xx,top+h,front+d,xx*.065,(d+h)*4,c.multiplyScalar(g*ambient(front)),m];
    },true);
    // Close the exposed end at the seat platform. The other end is
    // buried in the continuous skirt along the outer aisle.
    const contour=[...fillet.slice(0,-1),...roll,[.054,-.055]];
    const cap=new THREE.ShapeGeometry(new THREE.Shape(contour.map(([d,h])=>new THREE.Vector2(side*d,h))));
    const colour=new THREE.Float32BufferAttribute(new Float32Array(cap.attributes.position.count*3),3);
    const tone=new THREE.Color('#1d2632').multiplyScalar(ambient(front));
    for(let i=0;i<colour.count;i++)colour.setXYZ(i,tone.r,tone.g,tone.b);
    cap.setAttribute('color',colour);
    add(steps,cap.rotateY(-side*halfTurn).translate(side*tierHalf,top,front));
  }
  for(let row=0;row<3;row++){
    const [,y,z]=getSeatPosition3D(row*7+4);
    const rowTop=new THREE.PlaneGeometry(2*tierHalf,2.15,34).rotateX(-halfTurn).translate(0,y-.3,z);
    const p=rowTop.attributes.position;
    for(let i=0;i<p.count;i++)p.setZ(i,p.getZ(i)+tierOffset(p.getX(i)));
    add(carpet,chart(terraceLight(rowTop),[1008,738+row*154,1040,154]));
    block(steps,2*tierHalf,y+.05,2.15,0,y/2-.327,z,'#1d2331',0,true);
    // Bound edge between the carpeted seating platform and the stairs.
    const binding=[[.085,-.001,.12],[.079,.002,.52],[.072,.004,.81],[.051,.004,.74],
      [.046,.003,.23],[.039,.002,.18],[.036,.003,.25],[.033,.006,.70],
      [.030,.007,.89],[.022,.007,.70],[.018,.004,.22],[.012,.003,.28],[.008,-.008,.15]];
    for(const side of [-1,1]){
      sheet(steps,binding.length-1,1,(i,j)=>{
        const [d,h,k]=binding[i],x=side*(tierHalf-d);
        const metal=i>=6&&i<=10;
        const tone=metal?brass.clone():new THREE.Color('#293542');
        return [x,y-.3+h,z+tierOffset(x)+(j-.5)*2.15,x,j,tone.multiplyScalar(k*.58),metal?1:0];
      },side>0);
      for(let i=0;i<3;i++){
        const front=z+tierOffset(tierHalf)-1.075+i*run;
        const height=y+(row<2?i*rise:0);
        const top=height-.3, x=side*(tierHalf+aisle/2);
        // One continuous landing behind the final riser, with one step light.
        if(row===2 && i>0)continue;
        const length=row===2?3*run:run;
        block(steps,aisle,height+.05,length-.043,x,height/2-.325,front+(length+.043)/2,'#18202e');
        // Close the exposed end of each raised step with a returned cheek
        // that lands on the adjoining row, including the overlap at the nose.
        if(i>0){
          const cheek=[[0,0,.25],[.008,.005,.52],[.012,.006,.85],[.029,.006,.61],
            [.033,.005,.24],[.036,.004,.15],[.041,.011,.34],[.046,.011,.24]];
          // Ease the end of the binding into the side cap instead of
          // leaving a free edge hanging over the top of the riser.
          const returns=[[.003,0],[.006,.53],[.012,.90],[.019,1],[length,1]];
          sheet(steps,returns.length-1,cheek.length-1,(u,j)=>{
            const [offset,depth]=returns[u];
            const [drop,d,k]=cheek[j],xx=side*(tierHalf-d);
            return [lerp(side*tierHalf,xx,depth),top-drop,front+offset,offset*.14,drop*2,
              new THREE.Color('#364348').multiplyScalar(k*(.6+.4*depth))];
          },side>0);
          block(steps,.012,i*rise-.044,length-.008,side*(tierHalf-.005),top-(i*rise+.044)/2,
            front+(length+.008)/2,'#222b38');
        }
        // Tuck the rear edge beneath the next riser. The last landing
        // instead meets the rear carpet exactly at the shared boundary.
        const tuck=row===2 ? 0 : .014;
        const tread=new THREE.PlaneGeometry(aisle,length-.054+tuck);
        chart(tread,[side<0?1008:1180,1200+(row*3+i)*51,172,row===2?153:51]);
        const uv=tread.attributes.uv;
        if(side<0)for(let k=0;k<uv.count;k++)uv.setX(k,1-uv.getX(k));
        add(treads,terraceLight(tread.rotateX(-halfTurn).translate(x,top+.001,front+(length+.054+tuck)/2)));
        rollTread(side,x,top,front);
        const guide=side*(tierHalf+aisle*.797);
        if(row===0 && i===0){
          // Flush threshold at the apron: no vertical riser to receive a lamp.
          block(steps,.216,.009,.041,guide,top,front+.025,'#5e4938',.004);
          block(guides,.16,.004,.014,guide,top+.004,front+.025,'#ffe0ac');
          lamps?.push({name:'Aisle',pos:[guide,top+.032,front+.028],target:[guide,top,front+.32],
            axis:[1,0,0],width:.12,depth:.028,power:.44,guide:true});
          continue;
        }
        // Leave a real opening in the riser. The diffuser sits behind the bevel.
        const l=guide-.128,r=guide+.128;
        for(const [a,b,lo,hi] of [[x-aisle/2,l,-rise,-.055],[r,x+aisle/2,-rise,-.055],
          [l,r,-rise,-.123],[l,r,-.064,-.055]]){
          sheet(steps,6,3,(u,v)=>{
            const xx=lerp(a,b,u/6),h=lerp(lo,hi,v/3);
            const dim=(.23+.18*gauss((h+.123)/.045)+.38*gauss((xx-guide)/.24))
              *(.65+.35*smoothstep(h,-rise,-.13));
            return [xx,top+h,front+.008,xx/2.3,h*1.75,
              new THREE.Color('#364050').multiplyScalar(dim*ambient(front))];
          },true);
        }
        const recess=[[.128,.0295,.008,.24],[.121,.027,.002,.73],[.114,.024,.002,.52],
          [.106,.021,.007,.23],[.094,.017,.026,.09],[.086,.013,.029,.16]];
        sheet(steps,4,recess.length-1,(k,j)=>{
          const [w,h,d,g]=recess[j],u=[-1,-1,1,1,-1][k],v=[-1,1,1,-1,-1][k];
          return [guide+u*w,top-.0935+v*h,front+d,u,v,brass.clone().multiplyScalar(g),j<4?1:0];
        });
        block(guides,.181,.028,.008,guide,top-.0935,front+.032,'#ffe0ac',.004);
        lamps?.push({name:'Aisle',pos:[guide,top-.094,front-.004],target:[guide,top-rise,front-.27],
          axis:[1,0,0],width:.17,depth:.022,power:.44,guide:true});
      }
    }
  }
  // Continuous sloping skirt against the wall outside each stair.
  // The rise follows the tiers and levels off in front of the doors.
  const skirt=[[outer,-.35,.15],[outer,0,.46],[outer+.035,.032,.96],
    [outer+.12,.032,.72],[vault.half+.1,.032,.21]];
  const landStart=3.575+tierOffset(tierHalf);
  const slopes=[[-6.45,-.3],[-2.15,.86],[-.5,.86],[0,.829]];
  for(const side of [-1,1]){
    sheet(steps,skirt.length-1,slopes.length-1,(i,j)=>{
      const [x,dy,gain]=skirt[i], [z,y]=slopes[j];
      return [side*x,i===0?dy:y+dy,landStart+z,0,0,new THREE.Color('#1b2231').multiplyScalar(gain)];
    },side>0);
  }
  block(steps,16.4,1.21,6.425,0,.255,6.7875,'#171b26',0,true);
  // Continue the carpet through the door recesses. Match the front edge
  // exactly to the last row to keep the contact shading continuous.
  const landing=new THREE.PlaneGeometry(16.4,6.425,164).rotateX(-halfTurn).translate(0,.861,6.7875);
  const lp=landing.attributes.position;
  for(let i=0;i<lp.count;i++)if(lp.getZ(i)<4)lp.setZ(i,3.575+tierOffset(lp.getX(i)));
  chart(landing,[1008,438,1040,300]);
  const landingUV=landing.attributes.uv;
  for(let i=0;i<landingUV.count;i++)landingUV.setY(i,landingUV.getY(i)/3);
  add(floor,landing);
  for(const [mat,parts] of batches){
    const mesh=new THREE.Mesh(mergeGeometries(parts),mat);
    mesh.name=finishes.get(mat)??(mat===guides?'guides':'steps');
    // Draw the recessed shell after the inserts and ribs that hide most of it.
    if(mat===ceiling)mesh.renderOrder=2;
    root.add(mesh);
    parts.forEach(g=>g.dispose());
  }
  field.bind(wall,'wall',true);
  field.bind(ceiling,'ceiling',true);
  field.bind(booth,'wall',true);
  field.bind(wood,'ceiling',true);
  field.bind(steps,'step');
  field.bind(treads,'tier',true);
  field.bind(floor,'floor',true);
  field.bind(carpet,'tier',true);
  // The rear joinery shares two batches with the vault and stairs. Scale
  // vertex colour before material lighting so film spill stays independent.
  function zonedTrim(material:THREE.MeshBasicMaterial){
    const levels={value:new THREE.Vector2(1,1)};
    const compile=material.onBeforeCompile;
    const key=material.customProgramCacheKey();
    material.customProgramCacheKey=()=>key+'-zoned';
    material.onBeforeCompile=(shader,renderer)=>{
      compile.call(material,shader,renderer);
      shader.uniforms.fixtureLevels=levels;
      shader.vertexShader='attribute float rearFixture; uniform vec2 fixtureLevels;\n'+shader.vertexShader
        .replace('#include <color_vertex>',`#include <color_vertex>
          vColor.rgb*=mix(fixtureLevels.x,fixtureLevels.y,rearFixture);`);
    };
    return levels.value;
  }
  const woodLevels=zonedTrim(wood),stepLevels=zonedTrim(steps);
  return {
    maps:[wall.map!,ceiling.map!,booth.map!,wood.map!,floor.map!,carpet.map!,treads.map!],
    update(light:number,projection:number,zones?:{aisle:number,rear:number,vault:number}){
      const standby=1-projection;
      // Ease the room's bounced light into the direct illumination. Preserve
      // both endpoints and keep the independent movie spill unmodified.
      const fill=lerp(light,smoothstep(light,0,1),.42);
      const level=(on:number,off:number,t=fill)=>lerp(off*standby,on,t);
      const rear=zones?.rear??fill,aisle=zones?.aisle??fill,cove=zones?.vault??fill;
      wall.color.setScalar(level(.99,.35));
      ceiling.color.setScalar(level(.94,.026,cove));
      booth.color.setScalar(level(.85,.18,rear));
      woodLevels.set(level(.90,.05,cove),level(.90,.05,rear));
      stepLevels.set(level(1,.1),level(1,.1,rear));
      treads.color.setScalar(level(1,.1,aisle));
      guides.color.setScalar(Math.max(.013,level(1,.075,aisle)));
      floor.color.setScalar(1-.95*projection*(1-fill));
    },
  };
}
