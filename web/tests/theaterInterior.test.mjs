import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import * as THREE from 'three';
import { seatEye,frameSeat,seatNearPlane } from '../src/utils/cinemaView.ts';
import { settleCamera } from '../src/utils/environmentCache.ts';
import { rearZ, portal, port, vault, vaultScale, vaultSection, bearingZ, screenFrame } from '../src/utils/screenTransport.ts';
import { getSeatPosition3D, seatBend } from '../src/types.ts';
import { seatTransfer, seatSamples, width, cols, rows, fieldRows, atlasRows, reflectionRow } from '../src/utils/screenTransport.ts';

const hooks = registerHooks({resolve(id, ctx, next) {
  return next(/^(\.\.\/types|\.\/(cinemaVideoTexture|screenTransport|standby|kinetic|resonance|asciiLight|resonanceRoom|resonanceLight|resonanceMotion|favoriteTeams|theater(Seats|Upholstery|Surfaces|Architecture|Materials|Probes)))$/.test(id) ? id+'.ts' : id, ctx);
}});
const {seatLevels,seatLod}=await import('../src/utils/theaterSeats.ts');
const {createTheaterInterior,createHouseFade,overviewEye,overviewFov,overviewTarget} = await import('../src/utils/theaterInterior.ts');
const {createHallLight,createScreenLight}=await import('../src/utils/screenLight.ts');
const {createProjector,projectorAngle}=await import('../src/utils/projectorBeam.ts');
const {makeHallProbes}=await import('../src/utils/theaterProbes.ts');
hooks.deregister();

test('hall reflections have symmetric centre probes, local aisle views and no baked movie',()=>{
  const probes=makeHallProbes();
  const {data,width:w,height:h,depth}=probes.image;
  assert.equal(depth,6);
  assert.ok(probes.generateMipmaps && probes.wrapS===THREE.RepeatWrapping);
  assert.equal(probes.minFilter,THREE.LinearMipmapLinearFilter);
  const stride=w*h*4;
  const pixel=(layer,x,y)=>data.subarray(layer*stride+(y*w+x)*4,layer*stride+(y*w+x+1)*4);
  for(let i=0;i<depth;i+=2){
    for(let y=0;y<h;y++)for(let x=0;x<w/2;x++)
      assert.deepEqual(pixel(i,x,y),pixel(i,w-1-x,y));
    assert.notDeepEqual(data.subarray(i*stride,(i+1)*stride),data.subarray((i+1)*stride,(i+2)*stride));
    assert.ok(pixel(i,0,h/2).every(v=>v===0),'screen must be black in the probe');
  }
  probes.dispose();
});

test('projector skips every forward seat and fades up only as the viewer turns',()=>{
  const eye=new THREE.PerspectiveCamera();
  for(let id=1;id<=21;id++){
    const [x,y,z]=getSeatPosition3D(id);
    eye.position.set(x,y+seatEye.height,z+seatEye.depth);
    eye.lookAt(0,eye.position.y,screenFrame.z);
    assert.equal(projectorAngle(eye),0);
  }
  eye.position.set(0,1.5,0);
  let last=0;
  for(let angle=0;angle<=90;angle++){
    eye.rotation.set(0,angle*Math.PI/180,0);
    const amount=projectorAngle(eye);
    assert.ok(amount>=last && amount-last<.06);
    last=amount;
  }
  assert.equal(last,1);
  eye.position.set(...overviewEye);
  eye.lookAt(...overviewTarget);
  assert.equal(projectorAngle(eye),1);
});

test('beam preserves the movie alpha mask, shares existing light and freezes with the field',()=>{
  const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();
  const field={projector:{screenGain:{value:1}},revision:5};
  const beam=createProjector(scene,field);
  camera.position.set(0,2.32,-8.32);
  camera.lookAt(0,3.1,.35);
  const [volume,dust]=scene.children;
  assert.ok(volume.isMesh && dust.isPoints);
  let disposed=0;
  for(const obj of [volume,dust]){
    assert.equal(obj.material.uniforms.screenGain,field.projector.screenGain);
    assert.ok(obj.material.depthTest && !obj.material.depthWrite);
    assert.equal(obj.material.blendSrcAlpha,THREE.ZeroFactor);
    assert.equal(obj.material.blendDstAlpha,THREE.OneFactor);
    assert.match(obj.material.fragmentShader,/apertureMask\(ray\)/);
    obj.material.addEventListener('dispose',()=>disposed++);
    obj.geometry.addEventListener('dispose',()=>disposed++);
  }
  const update=(on=true,house=0)=>beam.update(camera,on,house,.016,1);
  update();
  assert.ok(volume.visible && dust.visible);
  const t=dust.material.uniforms.seconds.value;
  update();
  assert.equal(dust.material.uniforms.seconds.value,t);
  field.revision++;update();
  assert.ok(dust.material.uniforms.seconds.value>t);
  update(false);
  assert.ok(!volume.visible && !dust.visible);
  update(true,1);
  assert.ok(!volume.visible && !dust.visible);
  field.projector.screenGain.value=0;
  update();
  assert.ok(!volume.visible && !dust.visible);
  beam.dispose();
  assert.equal(scene.children.length,0);
  assert.equal(disposed,4);
});

test('house cues unfold in order and reverse continuously on the same clock',()=>{
  const fade=createHouseFade(false);
  const values=({aisle,rear,vault,ambient})=>[aisle,rear,vault,ambient];
  const first=values(fade.update(true,true,.2));
  assert.deepEqual(first,[.5,0,0,0]);
  const second=values(fade.update(true,true,.2));
  assert.ok(second[0]===1 && second[1]>0 && !second[2] && !second[3]);
  const third=values(fade.update(true,true,.15));
  assert.ok(third[1]>third[2] && third[2]>0 && !third[3]);
  assert.deepEqual(values(fade.update(false,true,0)),third);
  assert.deepEqual(values(fade.update(false,true,.15)),second);
  assert.deepEqual(values(fade.update(true,true,1.4)),[1,1,1,1]);
  assert.ok(fade.update(true,true,.01).settled);
  const off=fade.update(false,true,.35);
  assert.ok(off.ambient<1 && off.vault===1 && off.rear===1 && off.aisle===1);
  assert.deepEqual(values(fade.update(false,true,5)),[0,0,0,0]);
});

test('joining a lit room or disabling motion skips the cue, including mid-transition',()=>{
  const fade=createHouseFade(true);
  assert.deepEqual(fade.update(true,true,0),{aisle:1,rear:1,vault:1,ambient:1,changed:false,settled:true});
  assert.equal(fade.update(false,true,1.3).settled,false);
  assert.deepEqual(fade.update(false,false,0),{aisle:0,rear:0,vault:0,ambient:0,changed:true,settled:true});
  assert.equal(fade.update(false,true,.01).changed,false);
  assert.equal(fade.update(true,false,0).ambient,1);
});

test('Arc ships the 2K linear RGB atlas used by the desktop stage',()=>{
  const atlas=readFileSync(new URL('../src/assets/hall-arc-light.png',import.meta.url));
  assert.equal(atlas.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.deepEqual([atlas.readUInt32BE(16),atlas.readUInt32BE(20),atlas[24],atlas[25]],[2048,2048,8,2]);
  const source=readFileSync(new URL('../src/components/Theater3DStage.tsx',import.meta.url),'utf8');
  assert.match(source,/createScreenLight\(renderer,\s*new URL\('\.\.\/assets\/hall-arc-light\.png'/);
});

test('lightmap is lazy, fades once, bypasses in low load and disposes late arrivals',()=>{
  let ready,loads=0,releases=0;
  const loader={load(url,onload){
    assert.match(url,/hall-light\.png$/);
    loads++;
    ready=onload;
  }};
  const texture=()=>{
    const t=new THREE.Texture({width:2048,height:2048});
    t.addEventListener('dispose',()=>releases++);
    return t;
  };
  const h=createHallLight('hall-light.png',loader);
  assert.equal(h.update(false,1),false);
  assert.equal(loads,0);
  assert.equal(h.update(true,1),false);
  assert.equal(h.update(true,1),false);
  assert.equal(loads,1);
  ready(texture());
  assert.equal(h.update(true,.1),true);
  assert.ok(h.uniforms.hallBlend.value>0 && h.uniforms.hallBlend.value<1);
  assert.equal(h.update(true,1),true);
  assert.equal(h.update(true,1),false);
  assert.equal(h.update(false,1),true);
  assert.equal(h.uniforms.hallBlend.value,0);
  assert.equal(h.update(true,1),true);
  assert.equal(loads,1);
  assert.equal(h.uniforms.hallAtlas.value.colorSpace,THREE.NoColorSpace);
  h.dispose();
  const late=createHallLight('hall-light.png',loader);
  late.update(true,1);
  late.dispose();
  ready(texture());
  assert.equal(late.uniforms.hallAtlas.value,null);
  const invalid=createHallLight('hall-light.png',loader);
  invalid.update(true,1);
  const small=texture();
  small.image.width=4;
  ready(small);
  assert.equal(invalid.update(true,1),false);
  invalid.dispose();
  assert.equal(releases,3);
});

test('a new shell without an approved atlas only samples the live screen field',()=>{
  const field=createScreenLight({capabilities:{maxTextureSize:8192}});
  const panel=new THREE.MeshBasicMaterial();
  field.bind(panel,'wall',true);
  const shader={uniforms:{},vertexShader:'#include <project_vertex>',fragmentShader:'#include <opaque_fragment>'};
  panel.onBeforeCompile(shader);
  field.updateHall(true,.1);
  assert.equal(field.revision,0);
  assert.doesNotMatch(shader.fragmentShader,/hallAtlas/);
  assert.match(shader.fragmentShader,/texture2D\(screenField/);
  field.dispose();
  panel.dispose();
});

test('vault eases from the wall into a smooth symmetric crown without kinks',()=>{
  for(const z of [vault.start,...bearingZ,vault.back]){
    const foot=vaultSection(-1,z),spring=vaultSection(0,z);
    assert.ok(Math.abs(foot.y-vault.base)<1e-8);
    assert.ok(Math.abs(spring.nx-vaultSection(.0001,z).nx)<1e-6);
    assert.ok(Math.abs(spring.ny-vaultSection(.0001,z).ny)<1e-6);
    let last=spring;
    for(let i=1;i<=100;i++){
      const p=vaultSection(i/100,z);
      assert.ok(p.y>last.y && p.x<last.x);
      assert.ok(Math.abs(Math.hypot(p.nx,p.ny)-1)<1e-8);
      assert.ok(p.nx*last.nx+p.ny*last.ny>.998);
      last=p;
    }
    assert.ok(Math.abs(last.x)+Math.abs(last.nx)<1e-8);
  }
});

test('the raked crown clears the tier rise and doors turn toward the side aisles',()=>{
  const height=vault.spring+vault.radius-vault.base;
  assert.ok(height>=8.19 && height*vaultScale(vault.back)-1.16>height);
  assert.ok(rearZ(0)-rearZ(portal.x)>.8);
  assert.equal(rearZ(portal.x),rearZ(-portal.x));
  assert.ok(rearZ(portal.x-portal.half)<rearZ(portal.x)+portal.depth);
  assert.ok(rearZ(portal.x+portal.half)>overviewEye[2]);
});

test('screen light remains independent of baked lighting and dynamic meshes',()=>{
  const field=createScreenLight({capabilities:{maxTextureSize:1024}},'hall-light.png');
  field.updateHall(true,1);
  assert.equal(field.revision,0);
  const shader=(kind,baked)=>{
    const m=new THREE.MeshBasicMaterial();
    field.bind(m,kind,baked);
    const s={uniforms:{},vertexShader:'#include <project_vertex>',fragmentShader:'#include <opaque_fragment>'};
    m.onBeforeCompile(s);
    return s.fragmentShader;
  };
  const wall=shader('wall',true);
  assert.ok(wall.indexOf('texture2D(hallAtlas')>=0 && wall.indexOf('texture2D(hallAtlas')<wall.indexOf('outgoingLight += spill'));
  for(const k of ['seat','person','curtain','border','plate'])assert.doesNotMatch(shader(k,false),/hallAtlas/);
  field.dispose();
});

test('chair receivers agree with independent ray hits through the simplified rows',()=>{
  const levels=seatLevels(),geometry=levels[0],mat=new THREE.MeshBasicMaterial({side:THREE.DoubleSide});
  const seats=Array.from({length:21},(_,i)=>{
    const mesh=new THREE.Mesh(geometry,mat);
    mesh.position.set(...getSeatPosition3D(i+1));
    mesh.rotation.y=Math.atan(2*seatBend*mesh.position.x);
    mesh.updateMatrixWorld();
    return mesh;
  });
  const data=seatTransfer(geometry.attributes.position.array,geometry.index.array,seats.map(m=>m.matrix.elements));
  assert.ok(width*fieldRows/2<=2048);
  assert.equal(data.length,width*7*cols*rows);
  const dx=screenFrame.width/cols,dy=screenFrame.height/rows;
  for(const [id,zone,i,j] of [[3,1,7,0],[10,1,7,0],[17,3,7,0],[20,0,8,2],[15,4,1,0],[19,5,14,0],[14,1,4,5]]){
    const row=Math.floor(id/7);
    const p=new THREE.Vector3(...seatSamples[zone]).applyMatrix4(seats[id].matrix);
    const target=new THREE.Vector3((i+.5-cols/2)*dx,screenFrame.y+(j+.5-rows/2)*dy,screenFrame.z);
    const d2=target.distanceToSquared(p);
    let covered=0;
    for(const a of [-.25,.25])for(const b of [-.25,.25]){
      const dir=target.clone().add(new THREE.Vector3(dx*a,dy*b,0)).sub(p).normalize();
      if(new THREE.Raycaster(p,dir).intersectObjects(seats.slice(0,7*row),false).length)covered++;
    }
    const w=(1-.24*covered)*(p.z-target.z)**2*dx*dy/(Math.PI*d2*d2);
    const index=((id%7*width+row*seatSamples.length+zone)*rows+j)*cols+i;
    assert.equal(data[index],Math.round(255*Math.sqrt(w*16)));
  }
  for(const g of levels)g.dispose();
  mat.dispose();
});

test('aperture reflections reuse the cropped patch pass and follow the existing protection settings',()=>{
  let target=null;
  const passes=[];
  const renderer={getRenderTarget:()=>target,setRenderTarget:t=>target=t,render:()=>passes.push(target)};
  const field=createScreenLight(renderer),mat=new THREE.MeshBasicMaterial(),image=new THREE.Texture();
  const shader={vertexShader:'',fragmentShader:'',uniforms:{}};
  field.bind(mat,'seat');
  mat.onBeforeCompile(shader);
  const u=shader.uniforms;
  const prefs={quality:'电影',ambient:8,highlights:true,enabled:true,strength:65,flash:75};
  const size=new THREE.Vector3(.83,1,1);
  const update=(time,extra={},low=false)=>field.update(image,size,time,1,{...prefs,...extra},low);
  update(0);
  assert.equal(passes.length,2);
  assert.equal(target,null);
  assert.equal(u.screenPatches.value,passes[0].texture);
  assert.equal(u.patchExtent.value.x,.83);
  assert.ok(u.reflectFilm.value);
  update(100,{reduceFlashes:true});
  assert.equal(u.reflectFilm.value,false);
  update(200,{highlights:false});
  assert.equal(u.reflectFilm.value,false);
  update(300,{},true);
  assert.equal(u.reflectFilm.value,false);
  update(400,{enabled:false});
  assert.equal(u.screenGain.value,0);
  field.dispose();mat.dispose();image.dispose();
});

test('direct, return and leather histories share two passes without stale data on mode changes',()=>{
  let target=null;
  const calls=[];
  const renderer={getRenderTarget:()=>target,setRenderTarget:t=>target=t,render:mesh=>{
    const u=mesh.material.uniforms;
    calls.push({target,history:u.history?.value,indirect:u.indirect?.value,
      soft:u.softReflection?.value,gentle:u.gentle?.value,reset:u.reset?.value});
  }};
  const field=createScreenLight(renderer),image=new THREE.Texture();
  const prefs={quality:'电影',ambient:8,highlights:true,enabled:true,strength:65,flash:75,reduceFlashes:false};
  const frame=(t,settings={},low=false)=>field.update(image,new THREE.Vector3(1,1,1),t,1,{...prefs,...settings},low);
  assert.equal(reflectionRow,fieldRows*2);
  assert.equal(atlasRows,reflectionRow+rows);
  assert.ok(cols<=width);
  frame(0);
  assert.equal(calls.length,2);
  const a=calls[1];
  assert.equal(a.target.height,atlasRows);
  assert.ok(a.reset && a.soft && a.indirect);
  frame(25);
  assert.equal(calls.length,3);
  assert.equal(calls[2].history,a.target.texture);
  assert.notEqual(calls[2].history,calls[2].target.texture);
  assert.ok(!calls[2].reset);
  frame(3000);
  assert.equal(calls.length,3);
  // Even a paused movie must refresh the field when its protections change.
  frame(3020,{reduceFlashes:true});
  assert.equal(calls.length,4);
  assert.ok(calls[3].gentle && !calls[3].soft && !calls[3].reset);
  frame(3040,{},true);
  assert.equal(calls.length,5);
  assert.ok(!calls[4].indirect && !calls[4].soft);
  frame(3060,{quality:'节能'});
  assert.equal(calls.length,5);
  frame(3100,{enabled:false});
  frame(3120);
  assert.equal(calls.length,7);
  assert.ok(calls[6].reset && calls[6].indirect && calls[6].soft);
  assert.equal(target,null);
  field.dispose();image.dispose();
});

test('satin welt stays continuous over the shell and around both shoulders',()=>{
  const ray=new THREE.Raycaster(),direction=new THREE.Vector3(0,-.2,-1).normalize();
  const material=new THREE.MeshBasicMaterial();
  for(const [lod,g] of seatLevels().entries()){
    const {position,finish,grainUV}=g.attributes;
    const point=i=>new THREE.Vector3().fromBufferAttribute(position,i);
    const crest=Array.from(finish.array.keys()).filter(i=>finish.getX(i)===-2 && grainUV.getX(i)===0);
    if(lod===0){
      assert.ok(!finish.array.includes(-2));
      g.dispose();
      continue;
    }
    const mesh=new THREE.Mesh(g,material);
    let checked=0;
    for(const [j,i] of crest.entries()){
      assert.equal(grainUV.getX(i-2),-1);
      assert.equal(grainUV.getX(i+2),1);
      assert.ok(Math.abs(point(i-2).distanceTo(point(i+2))-.015)<1e-5);
      if(!j)continue;
      // Sample between vertices so chords dipping into the shell fail too.
      for(let k=0;k<5;k++){
        const p=point(crest[j-1]).lerp(point(i),(k+.5)/5);
        if(p.y<.645)continue;
        ray.set(p.addScaledVector(direction,-1),direction);
        const hit=ray.intersectObject(mesh)[0];
        assert.ok(hit && finish.getX(hit.face.a)===-2);
        checked++;
      }
    }
    assert.ok(checked>40);
    g.dispose();
  }
  material.dispose();
});

test('upholstery stays inside the seat pitch and uses bounded, finite geometry', () => {
  let previous = 0;
  const levels=seatLevels();
  for(const [lod,g] of levels.entries()){
    const {seatShift,seatShade,grainUV}=g.attributes;
    // Cloth and hide have coincident copies of the channel, with matching
    // morph offsets. A triangle must never interpolate between finishes.
    const {position,finish,color}=g.attributes;
    const anchors=new Map();
    for(let i=0;i<position.count;i++){
      if(finish.getX(i)!==1)continue;
      anchors.set([position.getX(i),position.getY(i),position.getZ(i)].join(','),i);
    }
    const wings=new Set();
    for(let i=0;i<position.count;i++){
      if(finish.getX(i)!==0)continue;
      const k=anchors.get([position.getX(i),position.getY(i),position.getZ(i)].join(','));
      if(k===undefined)continue;
      assert.ok(color.getY(i)>color.getZ(i) && color.getZ(i)>color.getX(i));
      assert.ok(color.getZ(k)>color.getY(k) && color.getY(k)>color.getX(k));
      for(let j=0;j<4;j++)assert.equal(seatShift.getComponent(i,j),seatShift.getComponent(k,j));
      wings.add(Math.sign(position.getX(i)));
    }
    assert.deepEqual(wings,new Set([-1,1]));
    // Armrest leather, matte shell, fabric and wings keep distinct finishes
    // even when the publisher selects the simplified chair.
    const finishes=new Set([...finish.array].map(f=>Math.round(100*f)));
    for(const id of [0,25,40,100])assert.ok(finishes.has(id));
    if(lod>0)assert.ok(finishes.has(-100));
    for(let i=0;i<g.index.count;i+=3){
      const arm=g.attributes.armSide;
      const back=arm.getY(g.index.getX(i));
      assert.equal(back,arm.getY(g.index.getX(i+1)));
      assert.equal(back,arm.getY(g.index.getX(i+2)));
      if(position.getY(g.index.getX(i))>.25)assert.equal(back,1,'headrest was not culled');
      if(arm.getX(g.index.getX(i)) || position.getZ(g.index.getX(i))<-.1)
        assert.equal(back,0,'seat pad and arms stay visible');
      assert.equal(arm.getX(g.index.getX(i)),arm.getX(g.index.getX(i+1)));
      assert.equal(arm.getX(g.index.getX(i)),arm.getX(g.index.getX(i+2)));
      const value=finish.getX(g.index.getX(i));
      assert.equal(finish.getX(g.index.getX(i+1)),value);
      assert.equal(finish.getX(g.index.getX(i+2)),value);
    }
    assert.equal(grainUV.itemSize,2);
    assert.equal(seatShade.normalized,true);
    const stages=new Set();
    for(let i=0;i<seatShift.count;i++){
      stages.add(seatShift.getW(i));
      const delta=Math.hypot(seatShift.getX(i),seatShift.getY(i),seatShift.getZ(i));
      assert.ok(delta<.21,'a seam moved outside its panel');
      if(seatShift.getW(i)===4)assert.ok(delta<.002,'thread should collapse onto the fabric');
    }
    assert.deepEqual(stages,new Set(lod===3?[0,3,4]:[0,lod]));
    g.computeBoundingBox();
    const {min,max} = g.boundingBox;
    assert.ok(min.x > -.675 && max.x < .675 && min.y >= -.301 && max.y > .86 && max.y < .88);
    assert.ok(min.z > -.51 && max.z < .57);
    if(lod>0){
      // A hidden support or leather cap must not close either cup well.
      const mesh=new THREE.Mesh(g);
      const top=x=>new THREE.Raycaster(new THREE.Vector3(x,.5,-.329),
        new THREE.Vector3(0,-1,0)).intersectObject(mesh,false)[0]?.point.y;
      for(const x of [-.55,.55]){
        const floor=top(x),rim=top(x+.058);
        assert.ok(Math.abs(floor-.121)<.001);
        assert.ok(rim-floor>.07 && top(x+.073)<rim);
      }
      mesh.material.dispose();
    }
    const triangles = g.index.count/3;
    assert.ok(triangles>previous && triangles<[850,3600,5500,44000][lod]);
    previous = triangles;
    for (const attr of Object.values(g.attributes)) {
      assert.equal(attr.count,g.attributes.position.count);
      assert.ok(attr.array.every(Number.isFinite));
    }
    assert.ok(g.index.array.every(i=>i<g.attributes.position.count));
    g.dispose();
  }
});

test('seat turns keep the complete backrest outside the near plane without moving the eye',()=>{
  const field=createScreenLight({capabilities:{maxTextureSize:8192}});
  const fabric=new THREE.MeshLambertMaterial();
  field.bind(fabric,'seat');
  const shader={uniforms:{},vertexShader:'#include <defaultnormal_vertex>\n#include <project_vertex>',fragmentShader:'#include <opaque_fragment>'};
  fabric.onBeforeCompile(shader);
  assert.match(shader.vertexShader,/armSide\.y>\.5.*occupiedSeat/);
  assert.match(shader.vertexShader,/if\(ownBack\)transformed=backPivot\+backTilt/);
  assert.match(shader.vertexShader,/if\(ownBack\)objectNormal=backTilt/);
  assert.doesNotMatch(shader.vertexShader,/gl_Position\s*=\s*vec4\(2\./);
  const pivot=shader.uniforms.backPivot.value, tilt=shader.uniforms.backTilt.value;
  const models=seatLevels();
  const tri=new THREE.Triangle(),nearest=new THREE.Vector3();
  const localEye=new THREE.Vector3(),up=new THREE.Vector3(0,1,0);
  let minGap=Infinity,cornerRadius=0;
  const occupied=shader.uniforms.occupiedSeat.value;
  const seats=Array.from({length:21},(_,i)=>getSeatPosition3D(i+1));
  const reclined=()=>seats.filter(([x,y,z])=>Math.abs(x-occupied.x)<.001 && Math.abs(y-occupied.y)<.001 && Math.abs(z-occupied.z)<.001);
  const cam=new THREE.PerspectiveCamera(56,16/9,.1,60);
  const turn=new THREE.Euler(0,0,0,'YXZ');
  for(const seat of seats){
    const [x,y,z]=seat;
    const eye=new THREE.Vector3(x,y+seatEye.height,z+seatEye.depth);
    const before=field.revision;
    cam.position.copy(eye);
    assert.equal(field.setSeatEye(cam.position,seatEye.height,seat),true);
    assert.equal(field.revision,before+1);
    // All three rows share the seat profile and yaw. Test triangles, not
    // only their vertices, since broad spans may pass closer to the eye.
    if(seats.indexOf(seat)<7)for(const offset of [-.025,0,.06]){
      localEye.set(0,seatEye.height+offset,seatEye.depth).applyAxisAngle(up,-Math.atan(2*seatBend*x));
      assert.ok(tilt.elements[5]>0 && Math.abs(tilt.determinant()-1)<1e-6);
      for(const g of models){
        const index=g.index, {position,armSide}=g.attributes;
        let count=0;
        for(let i=0;i<index.count;i+=3){
          const back=armSide.getY(index.getX(i));
          assert.equal(back,armSide.getY(index.getX(i+1)));
          assert.equal(back,armSide.getY(index.getX(i+2)));
          if(!back)continue;
          count++;
          tri.setFromAttributeAndIndices(position,index.getX(i),index.getX(i+1),index.getX(i+2));
          for(const v of [tri.a,tri.b,tri.c])v.sub(pivot).applyMatrix3(tilt).add(pivot);
          tri.closestPointToPoint(localEye,nearest);
          minGap=Math.min(minGap,nearest.distanceTo(localEye));
        }
        assert.ok(count>0);
      }
    }
    for(const aspect of [.7,16/9,21/9,32/9]){
      cam.clearViewOffset();cam.aspect=aspect;cam.updateProjectionMatrix();
      const {fov,shift}=frameSeat(eye.x,eye.y,eye.z,aspect,screenFrame);
      for(const yaw of [-1.3,0,1.3])for(const pitch of [-.55,0,.6]){
        const dir=new THREE.Vector3(-x,0,screenFrame.z-eye.z).normalize().applyEuler(turn.set(pitch,yaw,0));
        const goal=new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(eye,dir.add(eye),cam.up));
        for(let frame=0;frame<5;frame++){
          settleCamera(cam,eye,goal,fov,1/60,1080,shift);
          assert.equal(field.setSeatEye(cam.position,seatEye.height,seat),true);
          assert.deepEqual(reclined(),[seat]);
          assert.equal(field.revision,before+1);
          const near=seatNearPlane(cam.projectionMatrix.elements);
          const framing=cam.projectionMatrix.elements.slice(0,10);
          cam.near=near;cam.updateProjectionMatrix();
          assert.ok(cam.position.equals(eye) && near>0 && near<=.1);
          assert.ok(framing.every((n,i)=>Math.abs(cam.projectionMatrix.elements[i]-n)<1e-9));
          for(const cx of [-1,1])for(const cy of [-1,1]){
            const corner=new THREE.Vector3(cx,cy,-1).applyMatrix4(cam.projectionMatrixInverse);
            cornerRadius=Math.max(cornerRadius,corner.length());
          }
        }
      }
    }
    // Keep the hinge on the departing seat until the camera clears it.
    const next=seats[(seats.indexOf(seat)+1)%seats.length];
    assert.equal(field.setSeatEye(eye,seatEye.height,next),true);
    assert.deepEqual(reclined(),[seat]);
    assert.equal(field.setSeatEye(eye,seatEye.height),true);
    for(const pos of [overviewEye,[0,2.32,-8.32],[0,3.55,-3.25],[0,3.55,-3.1]]){
      assert.equal(field.setSeatEye(cam.position.set(...pos),seatEye.height),false);
      assert.deepEqual(reclined(),[]);
      assert.ok(tilt.equals(new THREE.Matrix3()));
      assert.equal(field.revision,before+2);
    }
  }
  assert.ok(cornerRadius<=.170001 && minGap>cornerRadius+.02,
    `closest backrest ${minGap}, farthest near corner ${cornerRadius}`);
  models.forEach(g=>g.dispose());
  field.dispose();
  fabric.dispose();
});

test('detail switches have hysteresis and bypass immediately for a publisher', () => {
  assert.equal(seatLod(3.7,3,false),3);
  assert.equal(seatLod(3.7,2,false),2);
  assert.equal(seatLod(3,2,false),3);
  assert.equal(seatLod(0,3,true),0);
  assert.equal(seatLod(7.8,2,false),2);
  assert.equal(seatLod(7.8,1,false),1);
  assert.equal(seatLod(11.4,1,false),1);
  assert.equal(seatLod(11.4,0,false),0);
  assert.equal(seatLod(0,2,true),0);
});

test('the hall keeps seat picking and curtain coverage intact and releases its geometry', () => {
  // Canvas painting is covered separately by desktop captures. Exercise the
  // production geometry, material setup, raycasting and disposal here.
  const gradient = {addColorStop(){}};
  const ctx = new Proxy({
    createImageData:(w,h)=>({data:new Uint8ClampedArray(4*w*h)}),
    createLinearGradient:()=>gradient, createRadialGradient:()=>gradient
  },{get:(obj,key)=>obj[key] ?? (()=>{})});
  const original=globalThis.document;
  const originalImage=globalThis.Image;
  const images=[];
  globalThis.Image=class {constructor(){images.push(this);}};
  globalThis.document={createElement:()=>({getContext:()=>ctx})};
  const scene=new THREE.Scene();
  try {
    let drape;
    const field=createScreenLight({capabilities:{maxTextureSize:8192}},'hall-arc-light.png');
    const lamps=[];
    const hall=createTheaterInterior(scene,{bind(mat,kind,baked){
      if(kind==='curtain')drape=mat;
      field.bind(mat,kind,baked);
    }},false,lamps);
    assert.deepEqual(Object.fromEntries(Object.entries(Object.groupBy(lamps,l=>l.name))
      .map(([name,group])=>[name,group.length])),{Cove:bearingZ.length*12,Rear:6,Lintel:2,Aisle:14});
    for(const lamp of lamps){
      assert.ok(lamp.power>0 && lamp.width>0 && lamp.depth>0);
      assert.ok([...lamp.pos,...lamp.target,...lamp.axis].every(Number.isFinite));
      assert.equal(!!lamp.guide,lamp.name==='Aisle');
    }
    // Same shoulder-weighted coves on both halves of the auditorium.
    const coves=lamps.filter(l=>l.name==='Cove');
    const covePeaks=bearingZ.map((_,i)=>{
      const one=coves.slice(12*i,12*i+6).map(l=>l.power/l.width);
      const other=coves.slice(12*i+6,12*i+12).map(l=>l.power/l.width);
      assert.deepEqual(one,other);
      assert.ok(one[0]<Math.max(...one)*.25,'arch crown must stay quiet');
      return Math.max(...one);
    });
    const [screen,second,centre,fourth,rear]=covePeaks;
    assert.ok(screen<rear && rear<second && second<fourth && fourth<centre);
    const meshes=[];
    scene.traverse(m=>{if(m.isMesh)meshes.push(m);});
    assert.ok(meshes.length<=25, 'architectural details should be batched');
    assert.equal(meshes.filter(m=>m.isInstancedMesh).length,3);
    const dyes=meshes.filter(m=>m.isInstancedMesh).flatMap(m=>Array.from(m.instanceColor.array));
    assert.ok(dyes.every(c=>c>.96 && c<1.04) && new Set(dyes).size>21);
    const skin=meshes.find(m=>m.name==='booth');
    for(const x of [-2.91,2.91]){
      const ray=new THREE.Raycaster(new THREE.Vector3(x,3,6),new THREE.Vector3(0,0,1));
      const hit=ray.intersectObject(skin)[0];
      assert.ok(Math.abs(rearZ(x)-hit.point.z-.136)<.001);
    }
    // The first step on each side is level with the apron. The remaining
    // guides shine through a cutout behind the lip, clear of the fascia.
    const aisleLamps=lamps.filter(l=>l.guide && l.pos[1]>vault.base+.04);
    assert.equal(aisleLamps.length,12);
    const fixtures=meshes.filter(m=>m.name==='guides'||m.name==='steps');
    const probe=new THREE.Raycaster();
    for(const {pos:[x,y,z]} of aisleLamps){
      probe.set(new THREE.Vector3(x,y,z-.1),new THREE.Vector3(0,0,1));
      const [lens]=probe.intersectObjects(fixtures,false);
      assert.equal(lens?.object.name,'guides');
      probe.set(new THREE.Vector3(x-.15,y,z-.1),new THREE.Vector3(0,0,1));
      const [face]=probe.intersectObjects(fixtures,false);
      assert.equal(face?.object.name,'steps');
      assert.ok(lens.point.z-face.point.z>.012);
    }
    const charts=meshes.filter(m=>m.geometry.attributes.hallUV);
    assert.deepEqual(charts.map(m=>m.name).sort(),['apron','ash','booth','panel','row','tread','vault']);
    for(const m of charts){
      const {position,hallUV}=m.geometry.attributes;
      assert.equal(hallUV.count,position.count);
      assert.equal(hallUV.normalized,true);
      assert.ok(hallUV.array instanceof Uint16Array);
      let mapped=0;
      for(let i=0;i<hallUV.count;i+=3){
        const valid=hallUV.getX(i)>0;
        for(let j=i;j<i+3;j++){
          assert.equal(hallUV.getX(j)>0,valid);
          if(valid)assert.ok(hallUV.getY(j)>0 && hallUV.getY(j)<1 && hallUV.getX(j)<1);
        }
        if(valid)mapped++;
      }
      if(m.name!=='tread')assert.equal(mapped*3,position.count);
      else {
        // Only the original flats are lightmap receivers. Make sure
        // the curved returns keep a continuous, non-collapsed pile UV.
        assert.equal(mapped,28);
        const roll=m.geometry.attributes.pileRoll;
        assert.equal(roll.count,position.count);
        const ends=new Set();
        for(let j=0;j<position.count;j+=3){
          if(hallUV.getX(j)>0){
            assert.equal(roll.getX(j),0);
            assert.equal(roll.getY(j),0);
            continue;
          }
          for(let k=j;k<j+3;k++){
            const l=k===j+2?j:k+1;
            const press=roll.getY(k);
            assert.ok(press>=0 && press<=1);
            if(press===1)ends.add(Math.sign(position.getX(k))+':'+position.getY(k));
            if(position.getX(k)!==position.getX(l))continue;
            const dz=position.getZ(l)-position.getZ(k),dy=position.getY(l)-position.getY(k);
            const ds=dz-roll.getX(l)+roll.getX(k);
            assert.ok(Math.abs(Math.abs(ds)-Math.hypot(dz,dy))<.000002);
          }
        }
        assert.equal(ends.size,14);
      }
      if(m.name==='apron'){
        const gap=m.geometry.attributes.wallGap;
        for(let i=0;i<gap.count;i++){
          assert.ok(Math.abs(gap.getX(i)-(rearZ(position.getX(i))-position.getZ(i)))<.000002);
        }
      }
    }
    // Check the carpet above the insert and that neither obscures the
    // guide aperture. Both aisles are tested from the screen side.
    const tread=meshes.find(m=>m.name==='tread');
    for(const {pos:[x,y,z]} of aisleLamps){
      const sign=Math.sign(x);
      const cast=dy=>{
        probe.set(new THREE.Vector3(sign*6.06,y+.094+dy,z-.10),new THREE.Vector3(0,0,1));
        return probe.intersectObjects([...fixtures,tread],false)[0];
      };
      const lip=cast(-.021),strip=cast(-.046);
      assert.equal(lip.object,tread);
      assert.equal(strip.object.name,'steps');
      assert.ok(lip.point.z<strip.point.z);
    }
    const fallback=meshes.map(m=>m.material);
    const masks=meshes.filter(m=>m.userData.bakeMask);
    assert.equal(masks.length,1);
    assert.equal(masks[0].material.color.getHex(),0);
    assert.equal(masks[0].material.map,null);
    assert.equal(images.length,0);
    hall.setFiltering(16);
    hall.setMaterials(true);
    const detailed=meshes.map(m=>m.material);
    assert.equal(images.length,4);
    const imageFor=name=>images.find(img=>img.src.endsWith('/'+name+'.png'));
    const chairImage=imageFor('seat-weave'),pileImage=imageFor('carpet-pile');
    assert.ok(chairImage && pileImage && imageFor('seat-twill') && imageFor('seat-nap'));
    const carpet=meshes.filter(m=>['apron','row','tread'].includes(m.name));
    assert.equal(carpet.length,3);
    const placeholders=carpet.map(m=>m.material.normalMap);
    let releasedCarpet=0;
    placeholders.forEach(map=>map.addEventListener('dispose',()=>releasedCarpet++));
    const revision=hall.materialRevision;
    const seatMat=meshes.find(m=>m.isInstancedMesh).material;
    const before=seatMat.normalMap;
    let placeholderReleased=false;
    before.addEventListener('dispose',()=>{placeholderReleased=true;});
    chairImage.width=chairImage.height=1024;
    pileImage.width=pileImage.height=1024;
    images.forEach(img=>img.onload());
    assert.equal(releasedCarpet,3);
    assert.equal(new Set(carpet.map(m=>m.material.normalMap.source)).size,1);
    assert.notEqual(seatMat.normalMap,before);
    assert.ok(placeholderReleased);
    assert.ok(hall.materialRevision>revision);
    const materials=new Set(detailed.filter(mat=>mat.isMeshStandardMaterial));
    assert.equal(materials.size,10);
    assert.equal(new Set([...materials].map(m=>m.normalMap.source)).size,5);
    let releasedMaps=0,releasedHide=0,releasedProbes=0,probeTexture;
    for(const mat of materials){
      const i=detailed.indexOf(mat);
      assert.equal(mat.color,fallback[i].color);
      assert.equal(mat.map,fallback[i].map);
      assert.equal(mat.normalMap.colorSpace,THREE.NoColorSpace);
      mat.normalMap.addEventListener('dispose',()=>releasedMaps++);
      const shader={uniforms:{},vertexShader:THREE.ShaderLib.standard.vertexShader,
        fragmentShader:THREE.ShaderLib.standard.fragmentShader};
      mat.onBeforeCompile(shader);
      if(meshes[i].isInstancedMesh || ['ash','steps'].includes(meshes[i].name)){
        const texture=shader.uniforms.hallProbes.value;
        if(!probeTexture){
          probeTexture=texture;
          texture.addEventListener('dispose',()=>releasedProbes++);
        }
        assert.equal(texture,probeTexture);
        assert.match(shader.fragmentShader,/if\(reflectFilm && probeWeight/);
      }else assert.equal(shader.uniforms.hallProbes,undefined);
      if(carpet.includes(meshes[i])){
        assert.equal(mat.normalMap.image,pileImage);
        assert.equal(mat.normalMap.flipY,false);
        assert.equal(mat.normalMap.anisotropy,8);
        assert.equal(mat.normalMap.minFilter,THREE.LinearMipmapLinearFilter);
        assert.match(shader.vertexShader,/vNormalMapUv=vec2\(position.x,-position.z\)\/\.40/);
        assert.match(shader.fragmentShader,/textureGrad\(normalMap,carpetUV/);
        assert.match(shader.fragmentShader,/tuftWeight=1.-smoothstep/);
        assert.match(shader.fragmentShader,/outgoingLight\*=pileShade\*pileTint/);
        assert.match(shader.fragmentShader,/pressure\*=1.-smoothstep/);
        if(meshes[i].name==='tread')assert.match(shader.vertexShader,/pileRoll.x/);
        if(meshes[i].name==='apron')assert.match(shader.vertexShader,/vPileGap=wallGap/);
      }else assert.match(shader.fragmentShader,/texture2D\(normalMap,vNormalMapUv\)/);
      assert.match(shader.fragmentShader,/texture2D\(screenField/);
      if(charts.includes(meshes[i])){
        assert.match(shader.vertexShader,/vHallUV = hallUV/);
        assert.match(shader.fragmentShader,/texture2D\(hallAtlas/);
        assert.match(shader.fragmentShader,/outgoingLight \+= spill \* filmVisibility/);
        assert.equal(shader.uniforms.hallBlend.value,0);
      }else assert.doesNotMatch(shader.fragmentShader,/hallAtlas/);
      if(['ash','steps'].includes(meshes[i].name)){
        const {brassMask,position}=meshes[i].geometry.attributes;
        assert.equal(brassMask.count,position.count);
        assert.ok(brassMask.normalized && brassMask.array.includes(255) && brassMask.array.includes(0));
        assert.match(shader.vertexShader,/vBrass=brassMask/);
        const zones=meshes[i].geometry.attributes.rearFixture;
        assert.ok(zones.array.includes(0) && zones.array.includes(1));
        hall.update(true,0,1,.016,123,false,{aisle:1,rear:.6,vault:.1});
        const gain=shader.uniforms.fixtureLevels.value;
        assert.ok(gain.y>.5 && gain.x<.1);
        assert.equal(meshes.find(m=>m.name==='guides').material.color.r,1);
        hall.update(true,1,1,.016,139);
        assert.equal(shader.uniforms.finishLight,shader.uniforms.houseMix);
      }
      if(meshes[i].isInstancedMesh){
        assert.equal(mat.normalMap.image,chairImage);
        assert.equal(mat.normalMap.anisotropy,8);
        assert.equal(mat.normalMap.minFilter,THREE.LinearMipmapLinearFilter);
        hall.setFiltering(2);
        assert.equal(mat.normalMap.anisotropy,2);
        assert.equal(mat.defines.CINEMA_SEAT_FABRIC,1);
        assert.match(shader.vertexShader,/grainUV/);
        assert.match(shader.vertexShader,/transformed\+=seatShift\.xyz\*seatBlend/);
        assert.match(shader.fragmentShader,/outgoingLight\*=clothRelief/);
        assert.match(shader.fragmentShader,/textureGrad\(seatTwill/);
        assert.equal(shader.uniforms.seatNap.value.image,imageFor('seat-nap'));
        assert.equal(shader.uniforms.seatTwill.value.image,imageFor('seat-twill'));
        assert.equal(shader.uniforms.seatNap.value.anisotropy,2);
        const hide=shader.uniforms.seatHide.value;
        assert.equal(hide.anisotropy,2);
        assert.ok(hide.isDataTexture && hide.generateMipmaps);
        assert.equal(hide.wrapS,THREE.RepeatWrapping);
        assert.equal(hide.wrapT,THREE.RepeatWrapping);
        assert.equal(hide.minFilter,THREE.LinearMipmapLinearFilter);
        assert.match(shader.fragmentShader,/textureGrad\(seatHide/);
        hide.addEventListener('dispose',()=>releasedHide++);
        assert.match(shader.fragmentShader,/variance\*2.5/);
        assert.match(shader.fragmentShader,/fwidth\(vWelt.x\)/);
        assert.match(shader.fragmentShader,/dFdx\(tbn\[2\]\)/);
        assert.match(shader.fragmentShader,/filmLobe\(uv,spread,false\)/);
        assert.match(shader.fragmentShader,/filmLobe\(uv,r,metal<.5\)/);
        assert.match(shader.fragmentShader,/indirectLight/);
        assert.match(shader.fragmentShader,/dFdx\(texels\)/);
        assert.match(shader.fragmentShader,/metalnessFactor=.68/);
        assert.equal(shader.uniforms.finishLight,shader.uniforms.houseMix);
      }
    }
    hall.setMaterials(false);
    meshes.forEach((m,i)=>assert.equal(m.material,fallback[i]));
    scene.updateMatrixWorld();
    const ray=new THREE.Raycaster();
    const released=new Set(), geometries=new Set();
    for(const [z,low] of [[0,false],[-10,false],[0,true],[0,false]]){
      hall.updateLod(new THREE.Vector3(0,1,z),low);
      hall.update(true,1,0,.02,1);
      for(const m of meshes){
        if(!geometries.has(m.geometry)){
          geometries.add(m.geometry);
          m.geometry.addEventListener('dispose',e=>released.add(e.target));
        }
      }
      for(let i=1;i<=21;i++){
        const [x,y,z]=getSeatPosition3D(i);
        ray.set(new THREE.Vector3(x,y+4,z+.32),new THREE.Vector3(0,-1,0));
        assert.equal(hall.pickSeat(ray),i);
      }
    }
    const curtains=meshes.filter(mesh=>mesh.material===drape);
    assert.equal(curtains.length,2);
    // The hem should trail the track and reverse without snapping on
    // repeated remote controls. A background frame settles in one step.
    hall.update(false,1,0,4,0);
    hall.update(true,1,0,.19,190);
    assert.equal(hall.curtainStable,false);
    const travel=curtains[0].scale.x;
    assert.ok(travel>1 && travel<7.4);
    assert.ok(curtains.every(m=>m.visible && m.morphTargetInfluences[0]>0));
    hall.update(false,1,0,.001,191);
    assert.ok(Math.abs(curtains[0].scale.x-travel)<.03);
    hall.update(false,1,0,.25,441);
    assert.ok(curtains.every(m=>m.morphTargetInfluences[0]<0));
    // The screen must be clear when open and fully covered from oblique seats
    // when shut, including the seam between the two independently folded edges.
    const half=screenFrame.width/2;
    const levels=[-.5,0,.5].map(t=>screenFrame.y+t*screenFrame.height);
    for(const open of [false,true]){
      hall.update(open,1,Number(open),4,0);
      scene.updateMatrixWorld();
      assert.ok(hall.curtainStable);
      for(const panel of curtains){
        assert.equal(panel.visible,!open);
        if(!open){
          const cloth=panel.geometry.attributes.position;
          let bottom=Infinity;
          for(let i=0;i<cloth.count;i++){
            bottom=Math.min(bottom,cloth.getY(i)+panel.position.y);
            assert.ok(cloth.getZ(i)+panel.position.z>screenFrame.z,'fold intersects picture');
          }
          assert.ok(bottom>.129 && bottom<.18,'weighted hem must clear the stage');
        }
        assert.equal(panel.morphTargetInfluences[0],0);
      }
      for(let id=1;id<=21;id++){
        const [x,y,z]=getSeatPosition3D(id);
        const eye=new THREE.Vector3(x,y+seatEye.height,z+seatEye.depth);
        for(const yy of levels){
          for(const xx of [-half,-.18,-.14,-.1,-.06,0,.06,.1,.14,.18,half]){
            ray.set(eye,new THREE.Vector3(xx,yy,screenFrame.z).sub(eye).normalize());
            assert.equal(ray.intersectObjects(curtains).length>0,!open,
              'curtain coverage at seat '+id+' targeting '+[xx,yy]);
          }
        }
      }
    }
    // A sloped shoulder or deep header must never mask a screen corner.
    const shell=meshes.filter(m=>!m.isInstancedMesh);
    const eyes=Array.from({length:21},(_,i)=>{
      const [x,y,z]=getSeatPosition3D(i+1);
      return new THREE.Vector3(x,y+seatEye.height,z+seatEye.depth);
    });
    eyes.push(new THREE.Vector3(...overviewEye));
    // Both door panels and the projection glass have clear lines of sight
    // from the audience camera. Their first hits are behind the wall plane.
    const audienceEye=new THREE.Vector3(0,2.32,-8.32);
    for(const [x,y,z] of [[-portal.x,3.1,rearZ(portal.x)+portal.depth],[portal.x,3.1,rearZ(portal.x)+portal.depth],[0,port.y,rearZ(0)+port.depth]]){
      ray.set(audienceEye,new THREE.Vector3(x,y,z).sub(audienceEye).normalize());
      const [hit]=ray.intersectObjects(meshes);
      assert.ok(hit && Math.abs(hit.point.z-z)<.01,'occluded rear recess '+x);
    }
    // Check both sides of the curved lintel. At the centre a ray enters
    // the recess, near the radius it must hit the acoustic wall instead.
    for(const side of [-1,1]){
      for(const offset of [0,portal.half-.05]){
        const x=side*(portal.x+offset);
        ray.set(new THREE.Vector3(x,portal.top-.07,6.45),new THREE.Vector3(0,0,1));
        const [hit]=ray.intersectObjects(shell);
        const expected=offset ? rearZ(x) : rearZ(x)+portal.depth;
        assert.ok(hit && Math.abs(hit.point.z-expected)<.01);
      }
    }
    for(const [i,eye] of eyes.entries()){
      for(const x of [-half,0,half])for(const y of levels){
        const toScreen=new THREE.Vector3(x,y,screenFrame.z).sub(eye);
        ray.far=toScreen.length();
        ray.set(eye,toScreen.normalize());
        assert.equal(ray.intersectObjects(shell).length,0,
          'obstructed screen at eye '+(i+1)+' targeting '+[x,y]);
      }
    }
    const labels=meshes.find(m=>m.material.alphaTest>0 && !m.isInstancedMesh);
    assert.equal(labels.visible,false);
    hall.update(true,1,0,.02,2,true);
    assert.equal(labels.visible,true);
    // Test actual picking through the lens, including the nearest chair.
    const camera=new THREE.PerspectiveCamera();
    camera.position.set(...overviewEye);
    camera.lookAt(...overviewTarget);
    camera.updateMatrixWorld();
    ray.far=Infinity;
    for(const aspect of [4/3,16/10,16/9,21/9]){
      camera.aspect=aspect;
      camera.fov=overviewFov(aspect);
      camera.updateProjectionMatrix();
      for(let id=1;id<=21;id++){
        const [x,y,z]=getSeatPosition3D(id);
        const yaw=Math.atan(2*seatBend*x);
        const label=new THREE.Vector3(x+.539*Math.sin(yaw),y+.614,z+.539*Math.cos(yaw));
        label.project(camera);
        assert.ok(Math.abs(label.x)<1 && Math.abs(label.y)<1,'outside label '+[aspect,id]);
        ray.setFromCamera(label,camera);
        assert.equal(hall.pickSeat(ray),id,'plate '+[aspect,id]);
        const point=new THREE.Vector3(x,y+.62,z+.42);
        const top=point.clone().project(camera);
        assert.ok(Math.abs(top.x)<1 && Math.abs(top.y)<1,'outside overview '+[aspect,id]);
        ray.setFromCamera(top,camera);
        assert.equal(hall.pickSeat(ray),id,'pick '+[aspect,id]);
        // Picking only tests chair instances. Also ensure a nearby rib
        // cannot hide the chair even when picking succeeds.
        if(aspect===16/9){
          ray.far=camera.position.distanceTo(point);
          assert.equal(ray.intersectObjects(shell).length,0,'hidden chair '+id);
          ray.far=Infinity;
        }
      }
    }
    hall.setMaterials(true);
    meshes.forEach((m,i)=>assert.equal(m.material,detailed[i]));
    hall.dispose();
    assert.equal(images.length,4);
    assert.ok(images.every(image=>image.onload===null));
    field.dispose();
    assert.equal(releasedMaps,materials.size);
    assert.equal(releasedHide,1);
    assert.equal(releasedProbes,1);
    assert.equal(scene.children.length,0);
    assert.equal(released.size,geometries.size);
  } finally {
    if(originalImage===undefined)delete globalThis.Image;
    else globalThis.Image=originalImage;
    if(original===undefined)delete globalThis.document;
    else globalThis.document=original;
  }
});
