import {test} from 'node:test';
import {registerHooks} from 'node:module';
import assert from 'node:assert/strict';
import {Matrix4,Vector3} from 'three';
import {getSeatPosition3D,seatBend} from '../src/types.ts';
import {screenFrame} from '../src/utils/screenTransport.ts';

const hooks=registerHooks({
  resolve(id,ctx,next){
    return next(['./theaterUpholstery','./favoriteTeams','./avatarShapes','./avatarTones','./jerseyCuts'].includes(id)?id+'.ts':id,ctx);
  }
});
const {portrait}=await import('../src/utils/avatarShapes.ts');
const {seatLevels}=await import('../src/utils/theaterSeats.ts');
const {animateAvatar,createAvatarModels,updateAvatarAppearance}=await import('../src/utils/theaterAvatar.ts');
const {favoriteTeams}=await import('../src/utils/favoriteTeams.ts');
const {kitFor}=await import('../src/utils/jerseyCuts.ts');
hooks.deregister();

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
    assert.ok(Number.isFinite(gap) && gap>.01,'headrest clearance below 1 cm at pose '+count);
    closest=Math.min(closest,gap);
    count++;
  }
  for(let style=0;style<8;style++)for(const accessory of ['cap','none','headband','glasses']){
    const custom=style<4?{}:{faceShape:style-4,eyeSpacing:style%2?2:-2,eyeHeight:style%2?-2:2,
      eyewear:style%2?'square':'sun',headwear:accessory==='glasses'?'beanie':undefined};
    updateAvatarAppearance(rig,{accessory,jacketColor:'#6d2330',glowstickColor:'gold',hairStyle:style,...custom});
    for(const id of [1,4,7,11,15,18,21]){
      const [x,y,z]=getSeatPosition3D(id);
      const screenPitch=Math.atan2(screenFrame.y-(y+.68),Math.hypot(x,z-screenFrame.z));
      rig.group.position.set(x,y,z);
      rig.group.rotation.y=Math.atan2(x,z-screenFrame.z);
      // The seat follows the row's arc, but the character faces the screen.
      space.makeRotationY(Math.atan(2*seatBend*x)).setPosition(x,y,z).invert();
      rig.setDetail(1,false);
      for(const type of [undefined,'oooh','cheer']){
        for(const yaw of [-1.3,-.95,-.45,0,.45,.95,1.3]){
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
        animateAvatar(rig,1/60,frame*1000/60,frame%24<12?-1.3:1.3,frame%36<10?-.55:.6,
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
    eyeHeight:'1',eyeSpacing:-3,eyewear:'__proto__',headwear:'prototype'},2);
  assert.deepEqual(value,portrait({hairStyle:2}));
  assert.equal(portrait({accessory:'headband'}).headwear,'band');
  assert.equal(portrait({accessory:'glasses'}).eyewear,'round');
});
