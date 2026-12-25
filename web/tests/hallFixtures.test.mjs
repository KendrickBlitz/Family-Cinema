import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import * as THREE from 'three';
import {getSeatPosition3D,seatBend} from '../src/types.ts';
import {seatEye} from '../src/utils/cinemaView.ts';
const hooks=registerHooks({resolve(id,ctx,next){
  return next(['../types','./screenTransport','./theaterUpholstery'].includes(id)?id+'.ts':id,ctx);
}});
const {createHallFixtures,approachRadius}=await import('../src/utils/hallFixtures.ts');
const {seatLevels}=await import('../src/utils/theaterSeats.ts');
hooks.deregister();

test('glass appears before exact contact and stays open en route to the button',()=>{
  for(const kind of ['arm','exit']){
    for(const height of [340,510,780,2160]){
      const enter=approachRadius(kind,false,height), leave=approachRadius(kind,true,height);
      assert.ok(enter>58&&enter<=154);
      assert.ok(leave>=enter+20);
    }
  }
});

test('seat controls use one locator mesh, reject other seats and stay reachable at every eye height',()=>{
  const scene=new THREE.Scene();
  const ctx=new Proxy({createLinearGradient:()=>({addColorStop(){}})},{get:(t,k)=>t[k]??(()=>{})});
  const previous=globalThis.document;
  globalThis.document={createElement:()=>({getContext:()=>ctx})};
  let controls;
  try {controls=createHallFixtures(scene)}
  finally {if(previous)globalThis.document=previous;else delete globalThis.document}
  const {fixtures}=controls;
  assert.deepEqual(fixtures.map(f=>f.kind),[...Array(21).fill('arm'),'exit','exit']);
  assert.equal(scene.children.length,1);
  const [faces]=scene.children;
  let disposed=0;
  for(const obj of [faces.geometry,faces.material,faces.material.map])
    obj.addEventListener('dispose',()=>disposed++);
  controls.update(11,1);
  const version=controls.revision;
  const {uv,color}=faces.geometry.attributes;
  const before=color.getX(10*4);
  controls.update(11,1);
  assert.equal(controls.revision,version);
  controls.update(11,0);
  assert.ok(color.getX(10*4)<before);
  assert.equal(uv.version,0);
  assert.equal(uv.getX(21*4),uv.getX(22*4));
  assert.equal(uv.getY(21*4),uv.getY(22*4));
  const mat=new THREE.MeshBasicMaterial({side:THREE.DoubleSide});
  const exit=fixtures.find(f=>f.kind==='exit');
  const origin=new THREE.Vector3(0,0,1).applyMatrix4(exit.pose);
  const corner=new THREE.Vector3(.499*exit.width,.499*exit.height,0).applyMatrix4(exit.pose);
  assert.equal(controls.hit(new THREE.Raycaster(origin,corner.sub(origin).normalize()),11),undefined);
  const blocked=new Set();
  for(const [level,geometry] of seatLevels().entries()){
    const chairs=fixtures.slice(0,21).map(({seat})=>{
      const chair=new THREE.Mesh(geometry,mat);
      chair.position.set(...getSeatPosition3D(seat));
      chair.rotation.y=Math.atan(2*seatBend*chair.position.x);
      chair.updateMatrixWorld();
      return chair;
    });
    for(const arm of fixtures.slice(0,21)){
      const id=arm.seat;
      const [x,y,z]=getSeatPosition3D(id);
      const side=x<0?-1:1;
      for(const offset of [-.025,0,.06]){
        const eye=new THREE.Vector3(x,y+seatEye.height+offset,z+seatEye.depth);
        for(const f of [arm,...fixtures.filter(t=>t.kind!=='arm'&&Math.sign(t.center.x)===side)]){
          const ray=new THREE.Raycaster(eye,f.center.clone().sub(eye).normalize());
          const hit=controls.hit(ray,id);
          assert.equal(hit?.fixture,f);
          if(f===arm)assert.equal(controls.hit(ray,id%21+1),undefined);
          ray.far=hit.distance-.002;
          const [first]=ray.intersectObjects(chairs,false);
          if(first)blocked.add([level,id,f.kind,chairs.indexOf(first.object)+1].join('/'));
        }
      }
    }
    geometry.dispose();
  }
  mat.dispose();
  controls.dispose();
  assert.equal(disposed,3);
  assert.equal(scene.children.length,0);
  assert.equal(blocked.size,0,[...blocked].slice(0,30).join(', '));
});
