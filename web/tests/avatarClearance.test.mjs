import {test} from 'node:test';
import {registerHooks} from 'node:module';
import assert from 'node:assert/strict';
import {detailRanges} from '../src/utils/avatarPreferences.ts';
import {Matrix4,Vector3} from 'three';
import {getSeatPosition3D,seatBend} from '../src/types.ts';
import {headYaw,seatedTurn} from '../src/utils/seatLook.ts';
import {screenFrame} from '../src/utils/screenTransport.ts';

const hooks=registerHooks({
  resolve(id,ctx,next){
    return next(['./avatarPreferences','./facePaint','./theaterUpholstery','./favoriteTeams','./avatarShapes','./avatarTones','./jerseyCuts','./blgJersey','./jerseyFabric','./tylooJersey','./clubJerseys'].includes(id)?id+'.ts':id,ctx);
  }
});

const {portrait,avatarShapes,skinDepth,jaw,hairPoint,hairTops}=await import('../src/utils/avatarShapes.ts');
const {seatLevels}=await import('../src/utils/theaterSeats.ts');
const {decodeArt,encodeArt,simplify,transformStroke}=await import('../src/utils/facePaint.ts');
const {paintSurface,animateAvatar,createAvatarModels,updateAvatarAppearance,placeProp,propReleaseMs}=await import('../src/utils/theaterAvatar.ts');
const {favoriteTeams}=await import('../src/utils/favoriteTeams.ts');
const {kitFor,numberPrint,hasWrappedFabric}=await import('../src/utils/jerseyCuts.ts');
hooks.deregister();

test('paint uploads only on changes, survives detail swaps and releases GPU resources',t=>{
  const models=createAvatarModels(),rig=models.create('Paint');
  t.after(()=>{rig.dispose();models.dispose()});
  const base={jacketColor:'#5588ee',glowstickColor:'#00ffff',hairStyle:2,accessory:'none'};
  const face=rig.group.getObjectByName('face'),plain=face.material;
  const ctx={clearRect(){},stroke(){}};
  const previous=Object.getOwnPropertyDescriptor(globalThis,'document');
  const path=Object.getOwnPropertyDescriptor(globalThis,'Path2D');
  t.after(()=>{
    if(previous)Object.defineProperty(globalThis,'document',previous);else delete globalThis.document;
    if(path)Object.defineProperty(globalThis,'Path2D',path);else delete globalThis.Path2D;
  });
  Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement:()=>({getContext:()=>ctx})}});
  Object.defineProperty(globalThis,'Path2D',{configurable:true,value:class {}});
  rig.configure({...base,doodle:'002200'});
  const mat=face.material;
  assert.notEqual(mat,plain);
  const shader={uniforms:{},vertexShader:'#include <begin_vertex>',fragmentShader:'#include <color_fragment>'};
  mat.onBeforeCompile(shader,{});
  assert.match(shader.fragmentShader,/texture2D\(uFacePaint/);
  const texture=shader.uniforms.uFacePaint.value,version=texture.version;
  let released=0;
  for(const item of [mat,texture])item.addEventListener('dispose',()=>released++);
  rig.setDetail(1,false);
  rig.configure({...base,doodle:'002200',hairStyle:4});
  assert.equal(texture.version,version);
  rig.configure({...base,doodle:'11aaff'});
  assert.equal(face.material,mat);
  assert.equal(texture.version,version+1);
  rig.configure(base);
  assert.equal(face.material,plain);
  assert.equal(released,2);
});

test('drawing commands round-trip and editing preserves the source geometry',()=>{
  const art='1:2114ffaa00303080408970.3002ffffee50407045';
  const parsed=decodeArt(art);
  assert.equal(encodeArt(parsed),art);
  assert.equal(encodeArt(decodeArt('url()')),'');
  assert.deepEqual(simplify([[0,0],[1,1],[2,2],[3,3],[4,2]]),[[0,0],[3,3],[4,2]]);
  const rotated=transformStroke(parsed[1],20,-10,1.1,Math.PI/2);
  assert.notDeepEqual(rotated.points,parsed[1].points);
  assert.equal(encodeArt(parsed),art);
});

test('front surfaces curve at the temples, face the viewer and stay in the atlas',()=>{
  for(let style=0;style<9;style++)for(const layer of [1,2,4])for(const height of [-2,2]){
    const geo=paintSurface(layer,style,height);
    const {position:p,uv,normal}=geo.attributes;
    const mid=(p.count-1)/2;
    assert.ok(normal.getZ(mid)<-.9);
    assert.ok(p.getZ(mid)<p.getZ(mid-12));
    assert.ok(p.array.every(Number.isFinite));
    assert.ok(uv.array.every(v=>v>=0&&v<=1));
    geo.dispose();
  }
});

test('priming the paint shader uses no private artwork and releases its material with the scene',()=>{
  const models=createAvatarModels();
  const mesh=models.paintProgram();
  const shader={uniforms:{},vertexShader:'#include <begin_vertex>',fragmentShader:'#include <color_fragment>'};
  mesh.material.onBeforeCompile(shader,{});
  assert.equal(shader.uniforms.uFacePaint.value,null);
  assert.equal(mesh.parent,null);
  assert.equal(models.paintProgram().material,mesh.material);
  let released=0;
  mesh.material.addEventListener('dispose',()=>released++);
  models.dispose();
  assert.equal(released,1);
});

test('painted bangs follow the head, eye makeup blinks, retained textures are released',t=>{
  const models=createAvatarModels(),rig=models.create('Bangs');
  const base={hairStyle:8,jacketColor:'#336688',glowstickColor:'#88ddff',accessory:'none',
    art:'1:1014ff77227080.2114ffaa00303080408970.3002ffffee50407045.4014ffffff6080'};
  const doc=Object.getOwnPropertyDescriptor(globalThis,'document'),path=Object.getOwnPropertyDescriptor(globalThis,'Path2D');
  t.after(()=>{
    rig.dispose();models.dispose();
    if(doc)Object.defineProperty(globalThis,'document',doc);else delete globalThis.document;
    if(path)Object.defineProperty(globalThis,'Path2D',path);else delete globalThis.Path2D;
  });
  const operations=[];
  const ctx={save(){},restore(){},setTransform(){},clearRect(){},stroke(){operations.push(this.globalCompositeOperation)},fill(){}};
  Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement:()=>({getContext:()=>ctx})}});
  Object.defineProperty(globalThis,'Path2D',{configurable:true,value:class {}});
  const get=n=>rig.group.getObjectByName(n);
  rig.configure(base);
  assert.ok(operations.includes('source-atop'));
  const bangs=get('art-2'),map=bangs.material.map,version=map.version;
  assert.equal(get('art-1').parent,rig.eyes);
  assert.equal(bangs.parent,get('hair').parent);
  assert.equal(get('fringe').visible,false);
  rig.setDetail(1,false);rig.configure({...base,headForm:3});
  assert.equal(map.version,version);
  const before=bangs.geometry;
  const other=models.create('Peer');
  other.configure({...base,art:base.art.replace('ffffff','ffccee')});
  const peer=other.group.getObjectByName('art-2');
  assert.equal(peer.geometry,before);
  assert.notEqual(peer.material.map,map);
  let freed=0;
  before.addEventListener('dispose',()=>freed++);
  const eyeMap=get('art-1').material.map,eyeVersion=eyeMap.version;
  const clipMap=get('art-4').material.map,clipVersion=clipMap.version;
  rig.configure({...base,art:base.art.replace('ffffff','eeeeff')});
  assert.equal(eyeMap.version,eyeVersion);
  assert.equal(map.version,version);
  assert.equal(clipMap.version,clipVersion+1);
  rig.configure({...base,hairStyle:3,eyeHeight:2});
  assert.equal(map.version,version);
  assert.notEqual(bangs.geometry,before);
  assert.equal(freed,0);
  other.dispose();
  assert.equal(freed,1);
  assert.equal(get('art-2').material.map,map);
  let released=0;
  for(const item of [map,bangs.material,bangs.geometry])item.addEventListener('dispose',()=>released++);
  rig.configure({...base,headwear:'cap'});
  assert.equal(released,3);
  assert.ok(!get('art-2')&&!get('art-4'));
  rig.configure(base);
  assert.ok(get('art-2'));
  rig.configure({...base,art:undefined});
  assert.ok(get('fringe').visible&&!get('art-1')&&!get('art-2'));
});

test('deep turns leave the hands by the knees, preserve reach and cross the front on reversal',t=>{
  const models=createAvatarModels(),rig=models.create('Aim');
  t.after(()=>{rig.dispose();models.dispose()});
  const at=new Vector3();
  for(const fps of [30,60,120]){
    for(const yaw of [2.12,-2.12,0]){
      let crossed=false;
      for(let i=0;i<fps;i++){
        const before=rig.head.rotation.y,body=rig.torso.rotation.y;
        animateAvatar(rig,1/fps,i*1000/fps,yaw,0,.3,false);
        assert.ok(Math.abs(rig.torso.rotation.y-body)<=2.56/fps);
        assert.ok(Math.abs(rig.head.rotation.y-before)<=4.66/fps);
        assert.ok(Math.abs(rig.head.rotation.y)<=1.21);
        if(Math.abs(rig.head.rotation.y)<.16)crossed=true;
      }
      if(yaw<0)assert.ok(crossed);
      for(const arm of rig.arms){
        arm.wrist.getWorldPosition(at);
        if(!yaw){
          assert.ok(at.distanceTo(new Vector3(arm.side*.178,.201,-.366))<.04);
        }else{
          // Brace on the near side and move the other hand onto the lap.
          const near=arm.side*yaw<0;
          assert.ok(at.distanceTo(near?new Vector3(arm.side*.33,.18,-.32):new Vector3(arm.side*.05,.22,-.58))<.04,JSON.stringify(at));
        }
        assert.equal(arm.baton.visible,false);
      }
    }
  }
  animateAvatar(rig,2,1500,0,-.55,.43,false,undefined,false);
  assert.ok(rig.head.rotation.x+rig.torso.rotation.x<-.5);
});


test('full turns at local and room cadence switch shoulders once and settle back into the seat',t=>{
  const models=createAvatarModels(),rig=models.create('Aim');
  t.after(()=>{rig.dispose();models.dispose()});
  const at=new Vector3();
  for(const fps of [30,60,120])for(const side of [-1,1])for(const packets of [10,fps]){
    animateAvatar(rig,2,0,0,0,.16,false);
    const back=rig.torso.rotation.x,height=rig.torso.position.y;
    assert.ok(back>.19 && back<.27);
    let pose=0,changes=0,leading=side;
    for(let i=1;i<=fps*8;i++){
      const angle=side*2*Math.PI*Math.min(1,i/(6*fps));
      if(i%(fps/packets)===0)pose=headYaw(Math.atan2(Math.sin(angle),Math.cos(angle)),pose);
      animateAvatar(rig,1/fps,i*1000/fps,seatedTurn(pose),0,.16,false);
      const chest=rig.torso.rotation.y,combined=chest+rig.head.rotation.y;
      if(combined*leading<-.1){leading*=-1;changes++}
      if(i===3*fps){
        assert.ok(side*combined>2 && side*chest>.8);
        assert.ok(rig.torso.rotation.x<0 && rig.torso.position.y>height+.01);
      }
      for(const arm of rig.arms){
        rig.torso.worldToLocal(arm.elbow.getWorldPosition(at));
        assert.ok(at.x*arm.side>.23,'elbow must stay outside the shirt');
      }
    }
    assert.equal(changes,1);
    assert.ok(Math.abs(rig.torso.rotation.y)+Math.abs(rig.head.rotation.y)<.001);
    assert.ok(Math.abs(rig.torso.rotation.x-back)<.02);
  }
});

test('both wands are stowed at rest, on interruption and after the wave',t=>{
  const models=createAvatarModels(),rig=models.create('Wave');
  t.after(()=>{rig.dispose();models.dispose()});
  const stowed=()=>assert.ok(rig.arms.every(a=>!a.baton.visible));
  stowed();
  for(const type of ['cheer','fireworks']){
    const wave={type,startedAt:0};
    for(const next of [undefined,'clap','oooh','nooo','throw_house']){
      animateAvatar(rig,2,700,0,0,.12,false,wave);
      assert.ok(rig.arms.every(a=>a.baton.visible && a.baton.scale.y===1));
      animateAvatar(rig,1/60,717,0,0,.12,true,next?{type:next,startedAt:710}:undefined);
      stowed();
    }
    animateAvatar(rig,2,2700,0,0,.12,false,wave);
    stowed();
  }
});

test('the back print uses local nicknames, team fallback and only designated numbers',t=>{
  const previous=globalThis.document;
  const path=globalThis.Path2D;
  const labels=[];
  const pen={save(){},restore(){},scale(){},translate(){},transform(){},fill(){},fillText(s){labels.push(s)},
    beginPath(){},moveTo(){},lineTo(){}};
  globalThis.Path2D=class {};
  globalThis.document={createElement:()=>({getContext:()=>pen})};
  t.after(()=>{
    if(previous)globalThis.document=previous;else delete globalThis.document;
    if(path)globalThis.Path2D=path;else delete globalThis.Path2D;
  });
  for(const team of favoriteTeams){
    for(const nick of ['','movie']){
      labels.length=0;
      numberPrint(team,21,nick).dispose();
      const tyloo=['tyloo','val-tyloo'].includes(team.id);
      assert.equal(labels[0],nick?(hasWrappedFabric(team)?nick:'MOVIE'):kitFor(team)[7],team.id);
      assert.equal(labels.includes('21'),tyloo||['betboom','furia'].includes(team.id),team.id);
      assert.equal(labels.includes('88'),team.id==='b8',team.id);
    }
  }
});

test('BLG white kit keeps diagonal sleeves mirrored and the regular UVs intact at both detail levels',t=>{
  assert.deepEqual(favoriteTeams.filter(team=>kitFor(team)[0]==='blg-white').map(team=>team.id),['lol-blg']);
  const look=portrait({},0);
  for(const fine of [false,true]){
    const palette=avatarShapes(fine);
    t.after(()=>palette.dispose());
    const regular=palette.get('sleeve',look);
    const original=regular.attributes.uv.array.slice();
    const left=palette.get('sleeveLeft',look);
    const right=palette.get('sleeveRight',look);
    assert.equal(left,palette.get('sleeveLeft',look));
    assert.deepEqual(regular.attributes.uv.array,original);
    const {position,uv}=left.attributes;
    for(let i=0;i<position.count;i++){
      assert.ok(Math.abs(uv.getX(i)+right.attributes.uv.getX(i)-1)<1e-6);
      assert.equal(uv.getY(i),right.attributes.uv.getY(i));
      if(position.getZ(i)>.001)assert.equal(uv.getY(i),1-195/256);
    }
  }
});

test('Asymmetric shirts wrap both sides without crossing a texture seam at either detail level',t=>{
  const look=portrait({},0);
  assert.deepEqual(favoriteTeams.filter(hasWrappedFabric).map(team=>team.id),['tyloo','lynn-vision','val-tyloo','val-lev']);
  assert.deepEqual(favoriteTeams.filter(team=>kitFor(team)[0]==='tyloo').map(team=>team.id),['tyloo']);
  for(const fine of [false,true]){
    const palette=avatarShapes(fine);
    t.after(()=>palette.dispose());
    for(const name of ['wrapJersey','wrapSleeve']){
      const shape=palette.get(name,look);
      assert.equal(shape,palette.get(name,look));
      const {position,uv}=shape.attributes;
      for(let i=0;i<position.count;i+=3){
        const us=[i,i+1,i+2].map(j=>uv.getX(j));
        assert.ok(us.every(u=>u>=0&&u<=1));
        // The top closure collapses to a point under the head.
        if([i,i+1,i+2].some(j=>Math.hypot(position.getX(j),position.getZ(j))<1e-6))continue;
        assert.ok(Math.max(...us)-Math.min(...us)<.2,name+' '+us);
      }
    }
  }
});

test('each home team has an explicit supporter kit and valid panel colours',()=>{
  const styles=new Set();
  for(const team of favoriteTeams){
    const kit=kitFor(team);
    assert.ok(kit,team.id);
    const [,panel,piping,cap,bars]=kit;
    for(const color of [panel,piping,cap])assert.match(color,/^#[0-9a-f]{6}$/i);
    assert.ok([1,2,3].includes(bars));
    styles.add(JSON.stringify(kit));
  }
  assert.equal(styles.size,favoriteTeams.length);
});

test('style zero and no accessory are explicit and badge patches have UVs at both LODs',t=>{
  const models=createAvatarModels(),a=models.create('A'),b=models.create('B');
  t.after(()=>{a.dispose();b.dispose();models.dispose()});
  const look={hairStyle:0,accessory:'none',jacketColor:'#4588bb',glowstickColor:'#88eeff'};
  for(const rig of [a,b])updateAvatarAppearance(rig,look);
  for(const economy of [false,true]){
    a.setDetail(1,economy);b.setDetail(1,economy);
    assert.equal(a.group.getObjectByName('hair').geometry,b.group.getObjectByName('hair').geometry);
    assert.equal(a.group.getObjectByName('glasses').visible,false);
    assert.equal(b.group.getObjectByName('glasses').visible,false);
    for(const name of ['chestLogo','capLogo','backLogo','jersey','sleeve']){
      const {position,normal,uv}=a.group.getObjectByName(name).geometry.attributes;
      assert.equal(position.count,uv.count,name);
      assert.ok(normal.array.every(Number.isFinite),name);
      assert.ok(uv.array.every(Number.isFinite),name);
    }
  }
});


// Orthographic depth from the screen, at 2.5 mm spacing. Use the nearest
// triangle over all chair LODs, including the rounded headrest and wings.
const resolution=400, width=resolution*2;
function seatDepth(){
  const depths=new Float32Array(width*width).fill(Infinity);
  for(const g of seatLevels()){
    const {position}=g.attributes, index=g.index;
    for(let i=0;i<index.count;i+=3){
      const [a,b,c]=[0,1,2].map(k=>new Vector3().fromBufferAttribute(position,index.getX(i+k)));
      if(Math.max(a.y,b.y,c.y)<.25)continue;
      const x1=Math.ceil(resolution*(1+Math.min(a.x,b.x,c.x)));
      const x2=Math.floor(resolution*(1+Math.max(a.x,b.x,c.x)));
      const y1=Math.ceil(resolution*Math.min(a.y,b.y,c.y));
      const y2=Math.floor(resolution*Math.max(a.y,b.y,c.y));
      b.sub(a); c.sub(a);
      const area=b.x*c.y-c.x*b.y;
      if(Math.abs(area)<1e-10)continue;
      for(let iy=y1;iy<=y2;iy++)for(let ix=x1;ix<=x2;ix++){
        const dx=ix/resolution-1-a.x, dy=iy/resolution-a.y;
        const u=(dx*c.y-dy*c.x)/area, v=(dy*b.x-dx*b.y)/area;
        if(u<0 || v<0 || u+v>1)continue;
        const idx=iy*width+ix;
        depths[idx]=Math.min(depths[idx],a.z+u*b.z+v*c.z);
      }
    }
    g.dispose();
  }
  return depths;
}

test('head, ears, hair and accessories stay clear of the curved back during turns',t=>{
  const depth=seatDepth(), point=new Vector3(), space=new Matrix4(), matrix=new Matrix4();
  const models=createAvatarModels(), rig=models.create();
  t.after(()=>{rig.dispose();models.dispose()});
  let closest=Infinity, count=0;
  function check(){
    rig.group.updateMatrixWorld(true);
    let gap=Infinity;
    rig.head.traverseVisible(mesh=>{
      if(!mesh.isMesh||!mesh.material.visible)return;
      const p=mesh.geometry.attributes.position;
      matrix.multiplyMatrices(space,mesh.matrixWorld);
      for(let i=0;i<p.count;i++){
        point.fromBufferAttribute(p,i).applyMatrix4(matrix);
        const x=Math.round((1+point.x)*resolution), y=Math.round(point.y*resolution);
        gap=Math.min(gap,depth[y*width+x]-point.z);
      }
    });
    assert.ok(Number.isFinite(gap) && gap>.01,'headrest clearance below 1 cm at pose '+count+' gap '+gap);
    closest=Math.min(closest,gap);
    count++;
  }
  const forms=process.env.SS_ALL_HEAD_FORMS==='1'?[0,1,2,3]:[0];
  for(const headForm of forms)for(let style=0;style<9;style++)for(const accessory of ['cap','none','headband','glasses']){
    const custom=style<4?{}:{faceShape:(style-4)%4,eyeSpacing:style%2?2:-2,eyeHeight:style%2?-2:2,
      eyewear:style%2?'square':'sun',headwear:accessory==='glasses'?'beanie':undefined};
    updateAvatarAppearance(rig,{headForm,faceCut:headForm,accessory,jacketColor:'#6d2330',glowstickColor:'gold',hairStyle:style,...custom});
    for(const id of [1,4,7,11,15,18,21]){
      const [x,y,z]=getSeatPosition3D(id);
      const screenPitch=Math.atan2(screenFrame.y-(y+.68),Math.hypot(x,z-screenFrame.z));
      rig.group.position.set(x,y,z);
      rig.group.rotation.y=Math.atan2(x,z-screenFrame.z);
      // The seat follows the row's arc, but the character faces the screen.
      space.makeRotationY(Math.atan(2*seatBend*x)).setPosition(x,y,z).invert();
      rig.setDetail(1,false);
      for(const type of [undefined,'oooh','cheer']){
        for(const yaw of [-2.12,-1.9,-1.6,-1.3,-.95,-.45,0,.45,.95,1.3,1.6,1.9,2.12]){
          for(const pitch of [-.55,-.25,0,.3,.6]){
            animateAvatar(rig,2,700,yaw,pitch,screenPitch,false,type?{type,startedAt:0}:undefined);
            assert.ok(Math.abs(rig.head.rotation.y+rig.torso.rotation.y-yaw)<.051);
            check();
          }
        }
      }
      // Rapid reversals during surprise recoil, including a mid-motion LOD switch.
      for(let frame=0;frame<72;frame++){
        rig.setDetail(1,frame>=36);
        animateAvatar(rig,1/60,frame*1000/60,frame%24<12?-2.12:2.12,frame%36<10?-.55:.6,
          screenPitch,true,{type:'oooh',startedAt:0});
        check();
      }
    }
  }
  t.diagnostic(count+' poses, minimum sampled Z clearance '+(closest*1000).toFixed(1)+' mm');
});

test('friends retain their hair and glasses on team changes and share geometry at each LOD',t=>{
  const models=createAvatarModels(), a=models.create('L'), b=models.create('L');
  t.after(()=>{a.dispose();b.dispose();models.dispose()});
  const look={hairStyle:1,accessory:'glasses',jacketColor:'#4588bb',glowstickColor:'#88eeff'};
  const named=(rig,name)=>rig.group.getObjectByName(name);
  updateAvatarAppearance(a,look);
  updateAvatarAppearance(b,look);
  assert.equal(a.seed,b.seed);
  assert.equal(named(a,'face').geometry,named(b,'face').geometry);
  const hair=named(a,'hair').geometry;
  updateAvatarAppearance(a,{...look,accessory:'cap'});
  assert.equal(named(a,'hair').geometry,hair);
  assert.equal(named(a,'fringe').visible,false);
  assert.equal(named(a,'hair').visible,true);
  updateAvatarAppearance(a,look);
  assert.ok(named(a,'glasses').visible&&named(a,'fringe').visible);
  a.setDetail(1,false);b.setDetail(1,false);
  assert.equal(named(a,'hair').geometry,named(b,'hair').geometry);
  assert.notEqual(named(a,'hair').geometry,hair);
  a.setDetail(1,true);
  assert.equal(named(a,'hair').geometry,hair);
});

test('gaze precedes shoulder turn, speaking settles and both sticks rise during cheer',t=>{
  const models=createAvatarModels(),a=models.create('Sam');
  t.after(()=>{a.dispose();models.dispose()});
  updateAvatarAppearance(a,{hairStyle:2,accessory:'none',jacketColor:'#5588ee',glowstickColor:'#00ffff'});
  const step=(frame,yaw,speaking,reaction)=>animateAvatar(a,1/60,frame*1000/60,yaw,.1,.14,speaking,reaction);
  step(0,.9,true);
  assert.ok(a.eyes.position.x<0 && a.head.rotation.y/.79>a.torso.rotation.y/.21 && a.speech>0);
  let blink=0;
  for(let i=1;i<=360;i++){
    step(i,0,false,{type:'cheer',startedAt:0});
    blink=Math.max(a.blink,blink);
    if(i===48)for(const arm of a.arms)assert.ok(arm.baton.visible && arm.shoulder.rotation.x>2);
  }
  assert.ok(blink>.9&&a.speech<.001&&!a.mouth.visible);
  assert.ok(a.arms.every(a=>a.shoulder.rotation.x<.65));
});


test('custom portraits share only unchanged parts, including on LOD switches',t=>{
  const models=createAvatarModels(),rig=models.create('Sam');
  t.after(()=>{rig.dispose();models.dispose()});
  const get=name=>rig.group.getObjectByName(name);
  const wear=patch=>updateAvatarAppearance(rig,{hairStyle:5,accessory:'none',jacketColor:'#6794bc',glowstickColor:'#ffeedd',
    faceShape:0,skinTone:1,hairColor:0,eyes:0,brows:0,mouth:0,eyewear:'square',headwear:'band',...patch});
  for(const economy of [true,false]){
    rig.setDetail(1,economy);
    wear({});
    const face=get('face').geometry,hair=get('hair').geometry,eyes=get('eyes').geometry;
    const arms=get('arm').geometry,hand=get('hand').geometry,brows=get('brows').geometry,smile=get('smile').geometry;
    assert.ok(get('glasses').visible&&get('headband').visible&&get('bun').visible);
    wear({skinTone:5,headwear:'beanie'});
    assert.notEqual(face,get('face').geometry);
    assert.notEqual(arms,get('arm').geometry);
    assert.notEqual(hand,get('hand').geometry);
    assert.equal(hair,get('hair').geometry);
    assert.equal(eyes,get('eyes').geometry);
    assert.ok(get('beanie').visible&&get('glasses').visible&&!get('headband').visible&&!get('bun').visible);
    wear({hairColor:4,eyeHeight:2,eyeSpacing:-2,mouth:3,brows:2});
    animateAvatar(rig,2,500,0,0,0,false);
    assert.equal(face,get('face').geometry);
    assert.notEqual(hair,get('hair').geometry);
    assert.notEqual(eyes,get('eyes').geometry);
    assert.notEqual(smile,get('smile').geometry);
    assert.notEqual(brows,get('brows').geometry);
    const high=get('eyes').position.y;
    wear({eyeHeight:-2});
    animateAvatar(rig,2,500,0,0,0,false);
    assert.ok(high-get('eyes').position.y>.02);
    assert.equal(eyes,get('eyes').geometry);
    wear({eyewear:'none',headwear:'none',accessory:'glasses'});
    assert.ok(!get('glasses').visible&&get('fringe').visible&&get('bun').visible);
  }
});

test('out-of-range or non-integral peer traits cannot select arbitrary geometry',()=>{
  const value=portrait({hairStyle:99,faceShape:1.5,hairColor:6,skinTone:NaN,eyes:-1,brows:25,mouth:Infinity,
    irisColor:6,beard:-1,eyeSize:1.5,mouthHeight:3,glassesSize:'0',
    eyeHeight:'1',eyeSpacing:-3,eyewear:'__proto__',headwear:'prototype'},2);
  assert.deepEqual(value,portrait({hairStyle:2}));
  assert.equal(portrait({accessory:'headband'}).headwear,'band');
  assert.equal(portrait({accessory:'glasses'}).eyewear,'round');
});

test('new portrait layers upgrade old looks, blink cleanly and restore without rebuilding outfits',t=>{
  const models=createAvatarModels(),rig=models.create('test');
  t.after(()=>{rig.dispose();models.dispose()});
  const part=id=>rig.group.getObjectByName(id);
  const legacy={hairStyle:1,accessory:'glasses',jacketColor:'#4588bb',glowstickColor:'#88eeff'};
  for(const economy of [true,false]){
    rig.setDetail(1,economy);
    updateAvatarAppearance(rig,legacy);
    const initial=rig.eyes.geometry,shirt=part('jersey').geometry;
    const high={...legacy,hairStyle:8,irisColor:2,eyeSize:2,eyeHeight:2,eyeSpacing:-2,
      mouthHeight:2,glassesSize:2,beard:3,eyes:1};
    updateAvatarAppearance(rig,high);
    assert.notEqual(initial,rig.eyes.geometry);
    const blue=rig.eyes.geometry;
    assert.ok(part('beard').visible&&part('glasses').scale.y>1);
    const top=rig.mouth.position.y;
    updateAvatarAppearance(rig,{...high,irisColor:4,mouthHeight:-2,glassesSize:-2});
    assert.notEqual(blue,rig.eyes.geometry);
    assert.ok(top-rig.mouth.position.y>.019&&part('glasses').scale.y<1);
    assert.equal(shirt,part('jersey').geometry);
    const blinkAt=(3.2+rig.seed*2.1+.067-rig.seed*4)*1000;
    animateAvatar(rig,1,blinkAt,.6,.3,0,true);
    assert.ok(rig.lids.visible&&!rig.eyes.visible&&rig.mouth.visible);
    assert.deepEqual(rig.eyes.position,rig.lids.position);
    animateAvatar(rig,2,blinkAt+500,0,0,0,false);
    assert.ok(rig.eyes.visible&&!rig.lids.visible&&!rig.mouth.visible);
    updateAvatarAppearance(rig,legacy);
    assert.equal(initial,rig.eyes.geometry);
    assert.ok(!part('beard').visible&&part('glasses').scale.y===1);
    for(const arm of rig.arms){
      // Check the stick axis against the complete hand, including the palm.
      const p=arm.wrist.getObjectByName('hand').geometry.attributes.position;
      for(let i=0;i<p.count;i++){
        const distance=Math.hypot(arm.side*p.getX(i)-arm.baton.position.x,p.getZ(i)-arm.baton.position.z);
        assert.ok(distance>.014);
      }
    }
  }
});

test('hand contact, hair and prop clearance during reactions at both detail levels',t=>{
  const models=createAvatarModels(),rig=models.create('AV6');
  t.after(()=>{rig.dispose();models.dispose()});
  const v=new Vector3(),w=new Vector3(),local=new Matrix4(),matrix=new Matrix4();
  let samples=0,rodGap=Infinity,palmGap=Infinity;
  const cases=[
    ['cheer',3,'cap',2.12,-.55],['fireworks',1,'beanie',-2.12,.6],
    ['cheer',3,'cap',1.9,-.55],['cheer',1,'beanie',1.9,.6],
    ['cheer',8,'none',1.9,.1],['oooh',7,'none',1.9,-.55],
    ['throw_house',8,'none',-1.9,.6],['clap',7,'none',.7,.1]
  ];
  for(const economy of [true,false])for(const [type,hairStyle,headwear,yaw,pitch] of cases){
    rig.setDetail(1,economy);
    updateAvatarAppearance(rig,{hairStyle,headwear,eyewear:'square',accessory:'none',
      jacketColor:'#673366',glowstickColor:'#446688'});
    animateAvatar(rig,2,0,yaw,pitch,.2,false);
    let contact=Infinity;
    for(let j=0;j<80;j++){
      animateAvatar(rig,1/30,j*1000/30,yaw,pitch,.2,false,{type,startedAt:0});
      rig.group.updateMatrixWorld(true);
      if(type==='clap'){
        const d=v.setFromMatrixPosition(rig.arms[0].wrist.matrixWorld)
          .distanceTo(w.setFromMatrixPosition(rig.arms[1].wrist.matrixWorld));
        contact=Math.min(contact,d);
        if(j===30)assert.ok(rig.arms.every(a=>!a.baton.visible));
      }
      for(const arm of rig.arms){
        local.copy(arm.wrist.matrixWorld).invert();
        rig.head.traverseVisible(mesh=>{
          if(!mesh.isMesh||!mesh.material.visible)return;
          matrix.multiplyMatrices(local,mesh.matrixWorld);
          const points=mesh.geometry.attributes.position;
          for(let i=0;i<points.count;i++){
            v.fromBufferAttribute(points,i).applyMatrix4(matrix);
            palmGap=Math.min(palmGap,v.lengthSq());
            if(!arm.baton.visible)continue;
            v.sub(arm.baton.position);
            const scale=arm.baton.scale.y;
            v.y-=Math.max(-.08*scale,Math.min(.291*scale,v.y));
            rodGap=Math.min(rodGap,v.lengthSq());
          }
        });
      }
      samples++;
    }
    if(type==='clap')assert.ok(contact>.094&&contact<.098);
  }
  // Conservative palm sphere and full grip radius, measured to head vertices.
  assert.ok(Math.sqrt(palmGap)>.06);
  assert.ok(Math.sqrt(rodGap)>.027);
  t.diagnostic(samples+' sampled poses, minimum palm centre / rod axis to head '+
    [palmGap,rodGap].map(r=>(Math.sqrt(r)*1000).toFixed(1)).join(' / ')+' mm');
});

test('only the leader is held, then the burst expands from a fixed release point',()=>{
  const prop={position:new Vector3(),scale:new Vector3()};
  const from=new Vector3(.3,.5,-.4),end=new Vector3(1,2,-9);
  placeProp(prop,from,end,250-propReleaseMs,720,1.5,.78,false);
  assert.equal(prop.visible,false);
  placeProp(prop,from,end,250-propReleaseMs,720,1.5,.78,true);
  assert.equal(prop.visible,true);
  assert.deepEqual(prop.position,from);
  assert.equal(prop.scale.x,.105);
  assert.equal(placeProp(prop,from,end,360,720,1.5,.78,true),.5);
  assert.equal(prop.position.y,2.75);
  assert.deepEqual(from,new Vector3(.3,.5,-.4));
  assert.equal(placeProp(prop,from,end,900,720,1.5,.78,true),1);
  assert.equal(prop.scale.x,.78);
  assert.deepEqual(prop.position,end);
});

test('scaled temples stay outside the skull and terminate by the ears at either detail level',t=>{
  const models=createAvatarModels(),rig=models.create('Temple');
  t.after(()=>{rig.dispose();models.dispose()});
  for(const distance of [1,400])for(const eyewear of ['round','square','sun'])for(const glassesSize of [-2,-1,0,1,2]){
    rig.setDetail(distance,false);
    rig.configure({eyewear,glassesSize,hairStyle:0,jacketColor:'#345678',glowstickColor:'#778899'});
    const mesh=rig.group.getObjectByName('glasses'),p=mesh.geometry.attributes.position;
    let count=0;
    for(let j=0;j<p.count;j++){
      const x=Math.abs(p.getX(j))*mesh.scale.x,z=p.getZ(j)+mesh.position.z;
      if(x<.12&&z<-.13){
        assert.ok(z<-.2025+1.65*x*x,'lens behind painted bangs');
        assert.ok(z>-.228+1.37*x*x,'lens detached from cheek');
      }
      if(z<-.06)continue;
      count++;
      assert.ok(x>.197&&x<.216,JSON.stringify({eyewear,glassesSize,x,z}));
    }
    assert.ok(count);
  }
});

test('fine adjustments stay local to one rig, free replaced meshes, and reset to shared defaults',t=>{
  const models=createAvatarModels(),a=models.create('A'),b=models.create('B');
  t.after(()=>{a.dispose();b.dispose();models.dispose()});
  const base={hairStyle:2,eyes:1,beard:3,brows:1,accessory:'glasses',jacketColor:'#4588bb',glowstickColor:'#88eeff'};
  const mesh=(rig,id)=>rig.group.getObjectByName(id).geometry;
  for(const low of [false,true]){
    for(const rig of [a,b]){
      rig.setDetail(1,low);
      updateAvatarAppearance(rig,base);
    }
    for(const n of [0,1]){
      const detail=Object.fromEntries(Object.entries(detailRanges).map(([key,range])=>[key,range[n]]));
      const values={...base,...detail,eyeSize:n?2:-2,eyeCut:n+1,eyeHeight:n?2:-2};
      const shared=b.eyes.geometry;
      updateAvatarAppearance(a,values);
      assert.equal(b.eyes.geometry,shared);
      assert.equal(mesh(a,'jersey'),mesh(b,'jersey'));
      for(const id of ['eyes','brows','face','beard']){
        const modified=mesh(a,id);
        assert.notEqual(modified,mesh(b,id),id);
        assert.ok(modified.attributes.position.array.every(Number.isFinite),id);
      }
      const before=a.eyes.geometry,skin=mesh(a,'face');
      let freed=0;
      before.addEventListener('dispose',()=>freed++);
      updateAvatarAppearance(a,{...values,irisSize:0});
      assert.equal(freed,1);
      assert.equal(skin,mesh(a,'face'));
      assert.notEqual(a.eyes.geometry,before);
      updateAvatarAppearance(a,base);
      for(const id of ['eyes','brows','face','beard'])assert.equal(mesh(a,id),mesh(b,id),id);
    }
  }
});

test('hand vertices clear the thigh envelope from spawn through interrupted gestures',t=>{
  const models=createAvatarModels();
  t.after(()=>models.dispose());
  for(const pitch of [-.65,0,.55]){
    const rig=models.create('Aim');
    t.after(()=>rig.dispose());
    const v=new Vector3(),m=new Matrix4(),types=['cheer','clap','throw_popcorn','oooh'];
    for(let i=0;i<600;i++){
      const reaction=i%400<180?{type:types[Math.floor(i/45)%4],startedAt:(i-i%45)*1000/60}:undefined;
      animateAvatar(rig,1/60,i*1000/60,Math.floor(i/55)%2?2.12:-2.12,pitch,.23,false,reaction);
      rig.group.updateMatrixWorld(true);
      for(const arm of rig.arms){
        const hand=arm.wrist.getObjectByName('hand'),p=hand.geometry.attributes.position;
        m.copy(rig.legs.matrixWorld).invert().multiply(hand.matrixWorld);
        for(let j=0;j<p.count;j++){
          const {x,y,z}=v.fromBufferAttribute(p,j).applyMatrix4(m);
          if(z<-.448||z>-.173)continue;
          const r=.089+(z+.32)*(z<-.32?.006/.128:.008/.147);
          assert.ok(Math.hypot(Math.abs(x)-.109,y-.069)>r);
        }
      }
    }
  }
});

test('face width, mouth, beard and frames remain aligned across all head and face presets',t=>{
  const models=createAvatarModels(),rig=models.create('Surface');
  t.after(()=>{rig.dispose();models.dispose()});
  let count=0;
  for(const distance of [1,400])for(let headForm=0;headForm<4;headForm++){
    rig.setDetail(distance,false);
    for(let i=0;i<7;i++)for(const sign of [-1,1])for(const height of [-2,2]){
      const a={headForm,faceShape:i<4?i:[2,0,1][i-4],faceCut:i<4?0:i-3,
        faceLength:2*sign,faceWidth:-2*sign,chin:sign*2,cheek:-sign*2,mouthHeight:height,
        hairStyle:8,beard:3,eyewear:'round',glassesSize:2*sign,eyeHeight:height,
        jacketColor:'#457156',glowstickColor:'#779911'};
      rig.configure(a);
      const look=portrait(a),rows=jaw(look),p=rig.mouth.position;
      const gap=skinDepth(rows,look.shape,0,p.y)-p.z;
      assert.ok(gap>.004&&gap<.006,'mouth standoff '+gap);
      const glasses=rig.group.getObjectByName('glasses');
      assert.ok(glasses.position.z-.19+.005<-.203,'nose bridge must clear the paint');
      assert.ok(rig.group.getObjectByName('beard').geometry.attributes.position.array.every(Number.isFinite));
      count++;
    }
  }
  t.diagnostic(count+' face and accessory combinations at two detail levels');
});

test('painted fringe follows the top and temple of all nine haircuts and leaves the neck clear',()=>{
  for(let style=0;style<9;style++)for(const layer of [2,4]){
    const geo=paintSurface(layer,style,0);
    const p=geo.attributes.position;
    const stride=geo.parameters.widthSegments+1;
    for(let i=0;i<p.count;i++){
      const s=(i%stride)/(stride-1)*2-1;
      const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
      if(y<.02)assert.ok(Math.abs(x)>.145,'face center must not reach the neck');
      if(y>.32&&y<hairTops[style]-.02){
        const [sx,,sz]=hairPoint(style,s*1.49,y);
        assert.ok(Math.hypot(x,z)>Math.hypot(sx,sz),'paint behind crown '+style);
      }
      if(Math.abs(s)>.98&&y>.14&&y<.18)assert.ok(Math.abs(x)>.205);
    }
    geo.dispose();
  }
});
