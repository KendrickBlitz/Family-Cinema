import * as THREE from 'three';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {getSeatPosition3D,seatBend} from '../types';
import {portal,rearZ} from './screenTransport';

export type FixtureKind='arm'|'exit';
export type LookTarget='arm'|'screen';
export type Fixture={kind:FixtureKind;seat:number;center:THREE.Vector3;pose:THREE.Matrix4;width:number;height:number};
export interface SeatControls {
  offset:number;
  cue?:{target:LookTarget};
  inspectArm:()=>void;
  armControls:{readonly current:HTMLDivElement|null};
  toggleControls:()=>void;
  leave:()=>void;
  closeUp:boolean;
  closePanel:()=>void;
}

// Different entry and release radii keep glass stable at the edge.
export function approachRadius(kind:FixtureKind,active:boolean,height:number){
  const reach=kind==='arm'?height*.19:height*.12;
  return Math.min(154,Math.max(76,reach))+(active?30:0);
}

export function fixtureLayout(){
  const fixtures:Fixture[]=[];
  function add(kind:FixtureKind,pose:THREE.Matrix4,width:number,height:number,seat=0){
    fixtures.push({kind,pose,width,height,seat,center:new THREE.Vector3().setFromMatrixPosition(pose)});
  }
  for(let seat=1;seat<=21;seat++){
    const [x,y,z]=getSeatPosition3D(seat);
    const pose=new THREE.Matrix4().makeRotationY(Math.atan(2*seatBend*x)).setPosition(x,y,z);
    pose.multiply(new THREE.Matrix4().makeTranslation(.55,.226,-.077));
    // Local +Z is the face normal. Tilt toward the inside of the right arm.
    pose.multiply(new THREE.Matrix4().makeRotationZ(.01))
      .multiply(new THREE.Matrix4().makeRotationY(-Math.PI/2))
      .multiply(new THREE.Matrix4().makeRotationX(-Math.PI/2));
    add('arm',pose,.208,.137,seat);
  }
  for(const side of [-1,1]){
    const x=side*(portal.x-.14);
    const slope=(rearZ(x-.01)-rearZ(x+.01))/.02;
    const pose=new THREE.Matrix4().makeRotationY(Math.PI+Math.atan(slope))
      .setPosition(x,portal.top+.66,rearZ(x)-.18);
    add('exit',pose,1.23,.415);
  }
  return fixtures;
}

function legends(){
  const canvas=document.createElement('canvas');
  canvas.width=1280;canvas.height=800;
  const c=canvas.getContext('2d')!;
  for(let i=0;i<22;i++){
    c.save();
    c.translate((i%5)*256,Math.floor(i/5)*160);
    c.textAlign='center';c.textBaseline='middle';c.lineCap='round';
    if(i<21){
      c.fillStyle='#f7e7ce';c.font='500 56px Segoe UI';c.fillText(String(i+1).padStart(2,'0'),128,66);
      c.fillStyle='#ddf3ed';
      for(const x of [108,128,148]){
        c.beginPath();c.arc(x,113,4,0,2*Math.PI);c.fill();
      }
    }else{
      c.fillStyle='#a3f1d3';c.font='bold 76px Segoe UI';c.translate(128,84);c.scale(.59,1);c.fillText('EXIT',0,0);
    }
    c.restore();
  }
  const texture=new THREE.CanvasTexture(canvas);
  texture.colorSpace=THREE.SRGBColorSpace;
  texture.anisotropy=4;
  return texture;
}

// Only the small locator glyphs are drawn in the hall. Their invisible
// hit surfaces stay generous without permanent plates on the upholstery.
export function createHallFixtures(scene:THREE.Scene){
  const fixtures=fixtureLayout();
  const faces=fixtures.map(f=>{
    const face=new THREE.PlaneGeometry(f.width,f.height).applyMatrix4(f.pose);
    const cell=f.kind==='arm'?f.seat-1:21;
    const uv=face.attributes.uv;
    for(let k=0;k<uv.count;k++){
      uv.setXY(k,(cell%5+.006+uv.getX(k)*.988)/5,(4-Math.floor(cell/5)+.008+uv.getY(k)*.984)/5);
    }
    return face;
  });
  const glass=mergeGeometries(faces);
  faces.forEach(f=>f.dispose());
  const tint=new THREE.Float32BufferAttribute(new Float32Array(fixtures.length*12),3);
  glass.setAttribute('color',tint);
  const map=legends();
  const keys=new THREE.Mesh(glass,new THREE.MeshBasicMaterial({map,vertexColors:true,alphaTest:.36}));
  scene.add(keys);
  let lastSeat=-1,lastLight=-1,lastHover:Fixture|undefined,revision=0;
  function update(seat:number,light:number,hover?:Fixture){
    const level=Math.round(16*light);
    if(level===lastLight&&lastSeat===seat&&lastHover===hover)return;
    for(const [i,item] of fixtures.entries()){
      const gain=(item.kind==='arm'?item.seat===seat ? .58 : .08:.52)*(.35+.65*level/16)*(hover===item ? .55 : 1);
      for(let k=0;k<4;k++){
        tint.setXYZ(i*4+k,gain,gain,gain);
      }
    }
    tint.needsUpdate=true;
    lastLight=level;lastSeat=seat;lastHover=hover;revision++;
  }
  const localPoint=new THREE.Vector3(),inverse=new THREE.Matrix4();
  update(0,0);
  return {fixtures,update,get revision(){return revision},
    hit(ray:THREE.Raycaster,seat:number){
      const first=ray.intersectObject(keys,false)[0];
      if(first?.faceIndex==null)return;
      const fixture=fixtures[Math.floor(first.faceIndex/2)];
      if(fixture.kind==='arm'&&fixture.seat!==seat)return;
      // Raycasting a plane leaves corners outside the rounded interaction area.
      localPoint.copy(first.point).applyMatrix4(inverse.copy(fixture.pose).invert());
      const radius=fixture.height*.15;
      const u=Math.max(0,Math.abs(localPoint.x)-fixture.width/2+radius);
      const v=Math.max(0,Math.abs(localPoint.y)-fixture.height/2+radius);
      if(u*u+v*v>radius*radius)return;
      return {fixture,distance:first.distance};
    },
    dispose(){
      scene.remove(keys);
      keys.material.dispose();glass.dispose();map.dispose();
    }
  };
}
