import type { ScreenLight } from './screenLight';
import * as THREE from 'three';
import { seatLevels, seatLod } from './theaterSeats';
import { theaterMaterials } from './theaterMaterials';
import { screenFrame, vault } from './screenTransport';
import { architecture, type HallLamp } from './theaterArchitecture';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getSeatPosition3D, seatBend } from '../types';
import {
  idleSurface, numberSurface, seatSurface, velvetSurface,
} from './theaterSurfaces';

const HALF_WIDTH = 7.4;
// One reversible clock. Late joiners start at the settled room state, and
// changing direction never jumps between independent timers.
export function createHouseFade(on:boolean){
  const duration=1.8;
  let time=on ? duration : 0;
  const levels={aisle:0,rear:0,vault:0,ambient:0,settled:true,changed:false};
  return {update(target:boolean,animate:boolean,elapsed:number){
    const end=target ? duration : 0;
    const last=time;
    const step=Math.max(0,elapsed);
    time=!animate ? end : target ? Math.min(end,time+step) : Math.max(0,time-step);
    levels.changed=last!==time;
    levels.settled=time===end;
    levels.aisle=THREE.MathUtils.smoothstep(time,0,.4);
    levels.rear=THREE.MathUtils.smoothstep(time,.2,.9);
    levels.vault=THREE.MathUtils.smoothstep(time,.4,1.4);
    levels.ambient=THREE.MathUtils.smoothstep(time,.6,duration);
    return levels;
  }};
}
// Keep the picking camera inside the rake, below the nearest roof rib.
export const overviewEye = [5.72, 4.68, 6.78] as const;
export const overviewTarget = [-1.25, 2.49, -4.4] as const;
export function overviewFov(aspect:number){
  // Leave a pickable section of the last row in narrower desktop windows.
  return THREE.MathUtils.clamp(2*THREE.MathUtils.radToDeg(Math.atan(.88/aspect)),55,105);
}

// Keep picking and rendering on exactly the same instances at every detail level.
function chairs(root: THREE.Group, multisample: boolean) {
  const levels = seatLevels();
  const fabric = new THREE.MeshLambertMaterial({ vertexColors:true, map:seatSurface() });
  const transform = new THREE.Matrix4();
  const plates: THREE.BufferGeometry[] = [];
  const rows = [0,1,2].map(row=>{
    const mesh = new THREE.InstancedMesh(levels[0], fabric, 7);
    const center = new THREE.Vector3(...getSeatPosition3D(row*7+4));
    for(let i=0;i<7;i++){
      const [x,y,z] = getSeatPosition3D(row*7+i+1);
      const yaw = Math.atan(2*seatBend*x);
      mesh.setMatrixAt(i, transform.makeRotationY(yaw).setPosition(x,y,z));
      // Fixed dye lots per seat, shared by all LODs and clients.
      const dye=Math.sin((row*7+i+1)*2.39);
      mesh.setColorAt(i,new THREE.Color(1+dye*.039,1+dye*.026,1+dye*.012));
      const plate = new THREE.PlaneGeometry(.235,.104);
      const uv = plate.attributes.uv;
      for (let k=0;k<uv.count;k++)uv.setXY(k,(i+uv.getX(k))/7,(2-row+uv.getY(k))/3);
      plates.push(plate.rotateX(.14).translate(0,.614,.539).applyMatrix4(transform));
    }
    root.add(mesh);
    return {mesh,center,lod:0};
  });
  const meshes=rows.map(row=>row.mesh);
  const numbers = new THREE.MeshBasicMaterial({ map: numberSurface(), alphaTest: multisample ? .25 : .5, alphaToCoverage: multisample });
  const labels = new THREE.Mesh(mergeGeometries(plates), numbers);
  labels.visible=false;
  root.add(labels);
  plates.forEach(g=>g.dispose());
  return { fabric, numbers, labels, levels, meshes,
    updateLod(eye:THREE.Vector3,low:boolean){
      for(const row of rows){
        const distance=Math.hypot(Math.max(0,Math.abs(eye.x)-4.05),eye.y-row.center.y,eye.z-row.center.z);
        const lod=seatLod(distance,row.lod,low);
        if(row.lod===lod)continue;
        row.mesh.geometry=levels[lod];
        row.mesh.boundingSphere=null;
        row.lod=lod;
      }
    },
    pickSeat(ray:THREE.Raycaster){
      const [hit]=ray.intersectObjects(meshes,false);
      // An oblique ray can graze a raised number without hitting the
      // shell. Each merged plate keeps its two triangles in seat order.
      if(labels.visible){
        const [label]=ray.intersectObject(labels,false);
        if(label && label.faceIndex!=null && (!hit || label.distance<hit.distance))
          return 1+Math.floor(label.faceIndex/2);
      }
      if(hit?.instanceId!==undefined)return meshes.indexOf(hit.object as typeof meshes[number])*7+hit.instanceId+1;
    },
  };
}

// Two independently pleated panels. The cloth hangs from a fixed track;
// a precomputed morph lets the hem follow it without rebuilding geometry.
function velvet(direction: 1|-1) {
  const height=screenFrame.height+.27;
  // The two edges roll back on themselves. Each row gives distance
  // in metres from the edge, return depth and the velvet's local shade.
  const span=HALF_WIDTH+.032;
  type Fold=[number,number,number];
  const selvedge:Fold[]=[[.059,-.012,.26],[.009,-.012,.43],[0,-.007,.74],
    [0,-.002,1.05],[.005,.003,1.34],[.017,.004,.95],[.044,.003,.91],
    [.049,0,.43],[.056,0,1.12],[.073,0,1]];
  const columns:Fold[]=[...selvedge];
  for(let k=1;k<264;k++)columns.push([.073+(span-.146)*k/264,0,1]);
  for(const [x,z,gain] of selvedge.slice().reverse())columns.push([span-x,z,gain]);
  // Extra rings only at the weighted hem. The turned-under bottom follows
  // the same fold and spring lag as its face, even on a sudden reversal.
  const rows:Fold[]=Array.from({length:25},(_,j)=>[(height-.16)*(1-j/24)+.16,0,1]);
  rows.push([.109,0,1],[.104,-.003,.49],[.098,.003,1.14],[.082,.006,1.04],
    [.023,.009,.93],[.010,.007,1.15],[.002,0,.69],[0,-.009,.38],[.004,-.019,.26],[.067,-.019,.21]);
  const cloth=new THREE.PlaneGeometry(1,height,columns.length-1,rows.length-1);
  const {position:p,uv}=cloth.attributes;
  const motion=new THREE.BufferAttribute(new Float32Array(3*p.count),3);
  const colors=new THREE.BufferAttribute(new Float32Array(3*p.count),3);
  const port=new THREE.Color('#381c2a'),tau=2*Math.PI;
  for(let i=0;i<p.count;i++){
    const col=i%columns.length;
    const [x,edge,edging]=columns[direction===1?col:columns.length-1-col];
    const [y,roll,band]=rows[Math.floor(i/columns.length)];
    const u=x/span, drop=1-y/height, a=u*tau,b=drop*drop;
    const weight=THREE.MathUtils.smoothstep(Math.min(u,1-u),.011,.045);
    const settle=Math.exp(-y*2.9);
    const wave=13*a+.71*Math.sin(3*a+direction)+.37*Math.sin(5*a)
      +.32*Math.sin(1.8*drop+4*a)+.62*b*Math.sin(6*a+direction)
      +.28*settle*Math.sin(4*a+direction);
    const depth=.10+.018*Math.sin(5*a+direction)+.015*Math.cos(3*a+drop);
    const fold=Math.sin(wave)+.19*Math.sin(2*wave+.9)+.065*Math.cos(3*wave);
    const z=weight*depth*((.76+.24*drop)*fold+.115*(1-drop)*Math.sin(2*wave));
    const gather=weight*settle*(.011*Math.sin(5*a)+.008*fold);
    p.setXYZ(i,direction*(u-.5),y-height/2+.012*drop+gather,
      edge+roll+Math.max(-.146,z));
    uv.setXY(i,direction===1?u:1-u,1-drop);
    motion.setXYZ(i,direction*u*b,weight*.035*b*Math.sin(3*a),weight*.115*b*Math.cos(wave));
    const crest=.5+.5*Math.sin(wave);
    const facing=.5+.5*Math.cos(wave-.29);
    const wash=1+1.43*Math.exp(-(((drop-.145)/.185)**2));
    const sheen=(.28+crest*1.25+facing**5*.84)*wash*(.72+.28*weight)*edging*band;
    colors.setXYZ(i,port.r*sheen,port.g*sheen,port.b*sheen);
  }
  cloth.setAttribute('color',colors);
  cloth.computeVertexNormals();
  cloth.morphTargetsRelative=true;
  cloth.morphAttributes.position=[motion];
  return cloth;
}

function standbyMaterial() {
  // Only the idle screen runs this shader. No canvas updates, video sampling or extra render pass.
  return new THREE.ShaderMaterial({
    uniforms: { poster: { value: idleSurface() }, seconds: { value: 0 } },
    vertexShader: `
      varying vec2 tex;
      void main() {
        tex = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying vec2 tex;
      uniform sampler2D poster;
      uniform float seconds;
      void main() {
        vec2 p = (tex - vec2(.519, .484)) * vec2(1.77778, 1.);
        float edge = smoothstep(.24, .43, length(p));
        float a = edge * .057 * sin(seconds * .37);
        vec2 rotated = mat2(cos(a), sin(a), -sin(a), cos(a)) * p;
        float fade = 1. - smoothstep(.45, .5, max(abs(tex.x - .5), abs(tex.y - .5)));
        vec2 uv = tex + fade * (rotated - p) / vec2(1.77778, 1.);
        vec3 rgb = texture2D(poster, uv).rgb;
        gl_FragColor = vec4(rgb * (1. + edge * .23 * sin(seconds * 1.4 + 14. * p.x)), 1.);
        #include <colorspace_fragment>
      }`,
  });
}

export function createTheaterInterior(scene: THREE.Scene, lightField: ScreenLight, multisample = false, lamps?: HallLamp[]) {
  const root = new THREE.Group();
  scene.add(root);
  const plane = (w: number, h: number, mat: THREE.Material, x: number, y: number, z: number,
    yaw = 0, pitch = 0) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.position.set(x, y, z);
    mesh.rotation.set(pitch, yaw, 0);
    root.add(mesh);
    return mesh;
  };
  // Unlit trim doesn't respond to scene lights. Keep the original colour as the lights-on endpoint.
  const trim: { color: THREE.Color; lit: THREE.Color; dim: number }[] = [];
  const box = (w: number, h: number, d: number, color: string, x: number, y: number, z: number, dim = 0.28) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ color }));
    trim.push({ color: mesh.material.color, lit: mesh.material.color.clone(), dim });
    mesh.position.set(x, y, z);
    root.add(mesh);
    return mesh.material;
  };

  const hall = architecture(root,lightField,lamps);
  box(14.8,vault.frontHeight,.1,'#080a0f',0,vault.base+vault.frontHeight/2,-9.16);
  const backing = new THREE.MeshBasicMaterial({ color: 0 });
  lightField.bind(backing, 'border');
  const mask=plane(2*vault.frontHalf,vault.frontHeight,backing,0,vault.base+vault.frontHeight/2,screenFrame.z-.02);
  mask.renderOrder=1;
  mask.userData.bakeMask=true;
  lightField.bind(box(14.8, .49, .36, '#090b11', 0, -.117, -8.62), 'stage');

  const seating = chairs(root,multisample);
  lightField.setSeats?.(seating.levels[0],seating.meshes);
  const { numbers, fabric } = seating;
  const drape = new THREE.MeshLambertMaterial({map:velvetSurface(),vertexColors:true});
  const left = new THREE.Mesh(velvet(1),drape);
  const right = new THREE.Mesh(velvet(-1),drape);
  root.add(left, right);
  lightField.bind(fabric, 'seat');
  lightField.bind(numbers, 'plate');
  lightField.bind(left.material, 'curtain');
  const finishes=theaterMaterials(root,fabric,drape);
  const surfaces = [...hall.maps,numbers.map!,fabric.map!,drape.map!];
  const originalLevels = surfaces.map(map=>map.anisotropy);
  let currentLevel = 0;
  const idle = standbyMaterial();
  let opening=.45, speed=0, rest=false;
  function moveCurtain(open:boolean,dt:number){
    const end=Number(open);
    if(rest && opening===end)return;
    // Exact critically damped response to a new target. Carry velocity
    // through a reversal; a long background frame can settle in one step.
    const rate=6.3, offset=opening-end, kick=speed+rate*offset;
    const decay=Math.exp(-rate*dt);
    opening=end+(offset+kick*dt)*decay;
    speed=(speed-rate*kick*dt)*decay;
    rest=Math.abs(opening-end)<.0001 && Math.abs(speed)<.001;
    if(rest){opening=end; speed=0;}
    const width=THREE.MathUtils.lerp(HALF_WIDTH+.032,.56,opening);
    const lag=THREE.MathUtils.clamp(.045*speed,-.13,.13);
    left.scale.x=right.scale.x=width;
    left.scale.z=right.scale.z=1-.62*opening;
    left.position.set(-HALF_WIDTH+width/2,screenFrame.y+.032,-8.56);
    right.position.set(-left.position.x,left.position.y,-8.577);
    left.morphTargetInfluences![0]=right.morphTargetInfluences![0]=lag;
    // Cull only when both leading edges are behind the pocket returns.
    left.visible=right.visible=width*(1+Math.max(0,lag))>1.21;
  }

  return {
    pickSeat: seating.pickSeat, updateLod: seating.updateLod, idle,
    setMaterials: finishes.setMaterials,
    get materialRevision(){return finishes.revision;},
    get curtainStable(){return rest},
    setFiltering(level:number){
      if(currentLevel===level)return;
      currentLevel=level;
      finishes.setFiltering(level);
      surfaces.forEach((map,i)=>{
        const next=level || originalLevels[i];
        if(map.anisotropy!==next){
          map.anisotropy=next;
          map.needsUpdate=true;
        }
      });
    },
    update(open: boolean, light: number, projection: number, dt: number, now: number, picking = false,
      zones?:{aisle:number,rear:number,vault:number}) {
      moveCurtain(open,dt);
      const standby = 1 - projection;
      const blackout = projection * (1 - light);
      hall.update(light,projection,zones);
      seating.labels.visible=picking;
      numbers.color.setScalar(THREE.MathUtils.lerp(.55,1,light));
      drape.color.setScalar((1 - .2 * opening) * (1 - .44 * blackout));
      for (const { color, lit, dim } of trim) {
        color.copy(lit).multiplyScalar(THREE.MathUtils.lerp(dim * standby, 1, light));
      }
      idle.uniforms.seconds.value = now * 0.001;
    },
    dispose() {
      scene.remove(root);
      finishes.dispose();
      const materials = new Set<THREE.MeshBasicMaterial | THREE.MeshLambertMaterial | THREE.ShaderMaterial>();
      const geometries = new Set<THREE.BufferGeometry>();
      root.traverse(node => {
        if (!(node instanceof THREE.Mesh)) return;
        geometries.add(node.geometry);
        materials.add(node.material);
      });
      seating.meshes.forEach(mesh=>mesh.dispose());
      seating.levels.forEach(g=>geometries.add(g));
      geometries.forEach(geo => geo.dispose());
      materials.forEach(mat => { if ('map' in mat) mat.map?.dispose(); mat.dispose(); });
      idle.uniforms.poster.value.dispose();
      idle.dispose();
    },
  };
}
