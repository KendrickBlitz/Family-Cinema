import assert from 'node:assert/strict';
import {test} from 'node:test';
import {registerHooks} from 'node:module';
import {PerspectiveCamera,Mesh,PlaneGeometry,Matrix4,Raycaster,InstancedMesh,Vector3} from 'three';

import {frameSeat,seatEye} from '../src/utils/cinemaView.ts';
import {getSeatPosition3D,seatBend} from '../src/types.ts';
import {screenFrame} from '../src/utils/screenTransport.ts';

const hooks=registerHooks({
  resolve(id,context,next){return next(['./theaterUpholstery','./screenTransport'].includes(id)?id+'.ts':id,context)}
});
const {seatLevels}=await import('../src/utils/theaterSeats.ts');
const {stageRail,neutralRail,screenEdge,screenRoll,personPosition,sceneAnchors}=await import('../src/utils/sceneAnchors.ts');
hooks.deregister();
const point=(x,y,z=0)=>({x,y,z});
test('playback clears the lower corner of a tilted screen and centers in the visible part',()=>{
  assert.deepEqual(screenEdge(point(-.5,-.25),point(.5,-.5),1000,800),{x:500,y:612});
  assert.deepEqual(screenEdge(point(-2,0),point(.5,0),800,450),{x:300,y:237});
  assert.deepEqual(screenEdge(point(-.5,0),point(.5,0),480,400),{x:240,y:212});
});
test('sill follows the projected angle in pixels without over-rotating controls',()=>{
  assert.equal(screenRoll(point(-1,0),point(1,0),800,600),0);
  assert.equal(screenRoll(point(-1,0),point(1,-.02),800,600),.4);
  assert.equal(screenRoll(point(-1,0),point(1,-.02),400,600),.9);
  assert.equal(screenRoll(point(-1,-.4),point(1,.4),800,600),-1.2);
  assert.equal(screenRoll(point(-1,.4),point(1,-.4),800,600),1.2);
});
test('screen behind viewer, flipped or offscreen falls back to the viewport',()=>{
  for(const [a,b] of [[point(0,0,2),point(1,0)],[point(1,0),point(-1,0)],
    [point(-2,0),point(-1,0)],[point(0,-2),point(.4,-2)],[point(-.1,2),point(.9,2)]]){
    assert.equal(screenEdge(a,b,800,600),undefined);
  }
});
test('member cards clamp to all edges and dismiss beyond the viewing frustum',()=>{
  for(const x of [-1,0,.7,1])for(const y of [-1,0,1]){
    const pos=personPosition(point(x,y),340,410,265,180);
    assert.ok(pos.x>=10&&pos.x+265<=330);
    assert.ok(pos.y>=68&&pos.y+180<=410-92);
  }
  for(const p of [point(1.1,0),point(0,1.2),point(0,0,1.1)])assert.equal(personPosition(p,900,500,280,170),undefined);
});
test('stationary screen does not rewrite DOM coordinates, resizing and focus mode reset anchors',t=>{
  let observe;
  const original=globalThis.ResizeObserver;
  globalThis.ResizeObserver=class {
    constructor(fn){observe=fn}
    observe(){} disconnect(){}
  };
  t.after(()=>{globalThis.ResizeObserver=original});
  const camera=new PerspectiveCamera(70,1.5,.1,100);
  camera.updateMatrixWorld();
  const mesh=new Mesh(new PlaneGeometry(10.56,6.6));
  mesh.position.set(0,2,-10);
  const stage={clientWidth:900,clientHeight:600};
  const updates=[];
  const range={clientHeight:510};
  const shelf={parentElement:range,dataset:{},style:{setProperty:(name,value)=>updates.push([name,value])}};
  const anchor=sceneAnchors(stage,shelf,{style:{}});
  anchor.screen(camera,mesh,false);
  assert.equal(shelf.dataset.placement,'screen');
  assert.equal(updates[0][1],'450px');
  anchor.screen(camera,mesh,false);
  assert.equal(updates.length,2);
  observe([{target:stage,contentRect:{width:450,height:600}}]);
  anchor.screen(camera,mesh,false);
  assert.equal(updates[2][1],'225px');
  observe([{target:range,contentRect:{height:280}}]);
  assert.equal(shelf.dataset.tight,'true');
  observe([{target:range,contentRect:{height:550}}]);
  assert.equal(shelf.dataset.tight,'false');
  anchor.screen(camera,mesh,true);
  assert.equal(shelf.dataset.tight,'true');
  assert.equal(shelf.dataset.placement,'viewport');
  anchor.dispose();
});

test('the fixed apron point clears the actual chairs from every seat at all eye heights',t=>{
  const levels=seatLevels();
  const seats=new InstancedMesh(levels[0],undefined,21);
  t.after(()=>{seats.dispose();seats.material.dispose();levels.forEach(l=>l.dispose())});
  for(let id=1;id<=21;id++){
    const [x,y,z]=getSeatPosition3D(id);
    seats.setMatrixAt(id-1,new Matrix4().makeRotationY(Math.atan(2*seatBend*x)).setPosition(x,y,z));
  }
  const blocked=[];
  for(const geometry of levels){
    seats.geometry=geometry;
    seats.boundingSphere=null;
    for(let id=1;id<=21;id++)for(const offset of [-.025,0,.06]){
      const [x,y,z]=getSeatPosition3D(id);
      const eye=new Vector3(x,y+seatEye.height+offset,z+seatEye.depth);
      const ray=new Raycaster(eye,stageRail.clone().sub(eye).normalize(),0,eye.distanceTo(stageRail)-.025);
      if(ray.intersectObject(seats,false).length)blocked.push(id);
    }
  }
  assert.deepEqual([...new Set(blocked)],[]);
});

test('world projection follows the lens without rewriting stationary styles or snapping behind the viewer',t=>{
  const original=globalThis.ResizeObserver;
  globalThis.ResizeObserver=class {observe(){} disconnect(){}};
  t.after(()=>{globalThis.ResizeObserver=original});
  for(const [width,height] of [[1920,1080],[960,680],[375,510]]){
    const camera=new PerspectiveCamera(60,width/height,.1,100);
    const fields={};
    let writes=0;
    const style={setProperty(k,v){fields[k]=parseFloat(v);writes++}};
    const sheet={isConnected:true,style:{translate:''}};
    const centerX=()=>parseFloat(sheet.style.translate.split('(')[1]);
    const shell={style,dataset:{},querySelector:()=>sheet,removeAttribute(){delete this.dataset.pinned}};
    const range={clientHeight:height-98,closest:()=>shell};
    const shelf={style,parentElement:range,dataset:{}};
    const anchors=sceneAnchors({clientWidth:width,clientHeight:height},shelf,{style:{}});
    for(let id=1;id<=21;id++){
      const [x,y,z]=getSeatPosition3D(id);
      const eye=camera.position.set(x,y+seatEye.height,z+seatEye.depth);
      const {fov,shift}=frameSeat(eye.x,eye.y,eye.z,camera.aspect,screenFrame);
      camera.fov=fov;
      camera.setViewOffset(camera.aspect,1,0,-shift,camera.aspect,1);
      camera.lookAt(0,eye.y,screenFrame.z);
      camera.updateMatrixWorld();
      const neutral=neutralRail(eye,fov,shift,{});
      const project=()=>anchors.world(camera,neutral,()=>false);
      project();
      const initial=fields['--screen-x'],before=writes;
      assert.ok(Math.abs(initial-width/2)<=Math.max(1,(width-680)/2));
      assert.equal(shelf.dataset.placement,'world');
      assert.equal(shelf.inert,false);
      assert.ok(fields['--screen-y']+55<=range.clientHeight);
      project();
      assert.equal(writes,before);
      anchors.world(camera,neutral,()=>true);
      assert.equal(shelf.inert,true);
      shelf.matches=()=>true;
      anchors.world(camera,neutral,()=>true);
      assert.equal(shelf.inert,false);
      assert.equal(shelf.dataset.placement,'viewport');
      shelf.matches=()=>false;
      project();
      if(id===11&&height===680){
        camera.rotateX(-.32);camera.updateMatrixWorld();project();
        assert.equal(shelf.dataset.gaze,'true');
        camera.rotateX(.32);camera.updateMatrixWorld();project();
        assert.equal(shelf.dataset.gaze,'false');
      }
      anchors.panel(camera,true,.5);
      camera.rotateY(.17);camera.updateMatrixWorld();project();
      assert.ok(fields['--screen-x']>initial);
      anchors.panel(camera,true,.5);
      {
        assert.ok(!shell.dataset.pinned);
        shell.dataset.freeLook='native';
        anchors.panel(camera,true,.5);
        assert.equal(shell.dataset.pinned,'true');
        const at=centerX();
        const beforeTurn=writes;
        assert.equal(at,width/2);
        camera.rotateY(.08);camera.updateMatrixWorld();
        anchors.panel(camera,true,.5);
        assert.ok(centerX()>at);
        assert.equal(writes,beforeTurn,'no inherited position writes on the room');
        anchors.panel(camera,true,.5,12);
        assert.ok(Math.abs(centerX()-width/2)<1);
        camera.position.x+=1.5;camera.updateMatrixWorld();
        assert.equal(anchors.panel(camera,true,.5,12),true);
        assert.ok(Math.abs(centerX()-width/2)<1);
        camera.position.x-=1.5;camera.updateMatrixWorld();
        delete shell.dataset.freeLook;
        shell.dataset.lookReturn='true';
        anchors.panel(camera,true,.5,12);
        assert.equal(shell.dataset.pinned,'true');
        delete shell.dataset.lookReturn;
        anchors.panel(camera,true,.5);
        assert.equal(sheet.style.translate,'');
        assert.ok(!shell.dataset.pinned);
      }
      camera.rotateY(Math.PI);camera.updateMatrixWorld();project();
      assert.equal(shelf.inert,true);
      assert.equal(anchors.panel(camera,true,0),true);
      anchors.panel(camera,false,0);
      assert.ok(!shell.dataset.pinned);
    }
    anchors.dispose();
  }
});
