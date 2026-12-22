import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {emptyScreen,readMotion,motionDefaults} from '../src/utils/animationSettings.ts';

test('standby only for an empty, known direct room',()=>{
  const room={sourceMode:'direct_stream',streamUrl:''};
  assert.ok(emptyScreen(room));
  for(const value of [null,undefined,{...room,sourceMode:'webrtc_screenshare'},
    {...room,sourceMode:'nas_movie'},{...room,nasMovie:{}},{...room,streamUrl:'paused'},
    {...room,encryptedMediaEnvelope:'pending'}])assert.equal(emptyScreen(value),false);
});
test('honor existing disabled animation choice until explicitly changed',()=>{
  const read=value=>readMotion({getItem:key=>key.endsWith('v1')?value:'false'});
  assert.deepEqual(read(null),{...motionDefaults,lobby:false,standby:false});
  assert.deepEqual(read('{"speed":9,"brightness":900,"lobby":true}'),
    {...motionDefaults,standby:false,brightness:100});
  assert.deepEqual(readMotion({getItem:()=>null}),motionDefaults);
});
test('all twelve uncompressed R8 masks fit and illuminate different sides',()=>{
  const atlas=readFileSync(new URL('../public/standby/arc-v1.bin',import.meta.url));
  const size=256*144;
  assert.equal(atlas.length,12*size);
  for(let i=0;i<12;i++){
    const slice=atlas.subarray(i*size,(i+1)*size);
    const x=Math.floor(128+50.6*Math.cos(i*Math.PI/6));
    const y=Math.floor(72+50.6*Math.sin(i*Math.PI/6));
    assert.ok(slice[y*256+x]>180);
    assert.equal(slice[72*256+128],0);
    assert.ok(slice[255-x+(143-y)*256]<10);
  }
});

import {KineticScore,ShadowRows,kineticDuration} from '../src/utils/kinetic.ts';

test('a ray sees the closest bar, round cap or cylinder across the angular seam',()=>{
  const rows=new ShadowRows();
  rows.clear();
  rows.trace(0,.5,-.1,.5,.1,.015);
  rows.trace(0,.8,-.1,.8,.1,.02);
  assert.ok(Math.abs(rows.depth[0]-.485)<.0001);
  assert.equal(rows.depth[0],rows.depth[2047]);
  rows.trace(0,.1,0,.22,0,.025);
  assert.ok(Math.abs(rows.depth[0]-.075)<.0001);
  rows.trace(1,-.3,0,-.3,0,.05);
  assert.ok(Math.abs(rows.depth[2048+1023]-.25)<.0001);
  assert.equal(rows.depth[2048],3);
});
test('kinetic apertures fit their buffers throughout a seamless cycle',()=>{
  const score=new KineticScore();
  score.update(0);
  const first=score.points.slice(),rays=score.shadows.depth.slice();
  for(let frame=0;frame<kineticDuration*12;frame++){
    score.update(frame/12);
    assert.ok(score.count>0&&score.count*4<=score.points.length);
    assert.ok(score.shadows.depth.every(d=>d>0&&d<=3));
    assert.ok(score.points.every(Number.isFinite));
    assert.ok(score.fade>=0&&score.fade<=1);
  }
  score.update(kineticDuration);
  assert.deepEqual(score.points.slice(0,4*score.count),first.slice(0,4*score.count));
  assert.deepEqual(score.shadows.depth,rays);
});
test('the animation preference retains static mode and the original halo',()=>{
  const read=theme=>readMotion({getItem:()=>JSON.stringify({theme,standby:false})});
  assert.equal(read('arc').theme,'arc');
  assert.equal(read('arc').standby,false);
  assert.equal(read('unknown').theme,motionDefaults.theme);
});

import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(id,ctx,next){
  return next(/^\.\/(kinetic|asciiLight|resonanceRoom|resonanceLight|resonanceMotion|favoriteTeams)$/.test(id)?id+'.ts':id,ctx);
}});
const {ResonanceScore,resonanceDuration,scorePhase}=await import('../src/utils/resonance.ts');
const {ReciprocalField,StandbyBudget}=await import('../src/utils/resonanceLight.ts');
const {Audience}=await import('../src/utils/resonanceRoom.ts');
const {teamHeartbeatAt,glyphBeatSpread}=await import('../src/utils/resonanceMotion.ts');
hook.deregister();

test('team artwork keeps a strong beat, a softer beat and a rest through the entire loop',()=>{
  for(let second=0;second<24;second++){
    const primary=teamHeartbeatAt(second+.32);
    const secondary=teamHeartbeatAt(second+.585);
    assert.ok(primary>.85 && secondary>.35 && secondary<primary*.6);
    assert.ok(teamHeartbeatAt(second+.46)<secondary);
    assert.ok(teamHeartbeatAt(second+.9)<.01);
  }
  assert.ok(Math.abs(teamHeartbeatAt(24-.001)-teamHeartbeatAt(0))<.001);
});

test('early and late characters trade the lead without a jump at the loop seam',()=>{
  for(const offset of [-glyphBeatSpread,0,glyphBeatSpread]){
    assert.ok(Math.abs(teamHeartbeatAt(offset)-teamHeartbeatAt(24+offset))<1e-8);
  }
  const lead=t=>teamHeartbeatAt(t+glyphBeatSpread)-teamHeartbeatAt(t-glyphBeatSpread);
  assert.ok(lead(.23)>.3);
  assert.ok(lead(.4)<-.3);
});

test('new idle screens use resonance, saved themes and static mode survive',()=>{
  assert.equal(motionDefaults.theme,'resonance');
  for(const theme of ['arc','kinetic','resonance']){
    const prefs=readMotion({getItem:()=>JSON.stringify({theme,standby:false})});
    assert.equal(prefs.theme,theme);
    assert.equal(prefs.standby,false);
  }
});

test('resonance keeps its strips and both lights continuous through the loop',()=>{
  const score=new ResonanceScore();
  score.cells=new Float32Array([-.56,0,0,0,.56,.08,0,0]);
  const frame=()=>[...score.ends,...score.finish,...score.lights.flatMap(v=>v.toArray())];
  score.update(0);
  const start=frame();
  assert.equal(score.ends.length,300*4);
  for(let i=1;i<resonanceDuration*12;i++){
    score.update(i/12);
    assert.ok(score.ends.every(Number.isFinite));
    assert.ok(score.finish.every(Number.isFinite));
    assert.ok(score.field.every(v=>v>0&&v<=3));
  }
  score.update(resonanceDuration-1e-5);
  assert.ok(frame().every((x,i)=>Math.abs(x-start[i])<.00001));
  score.update(resonanceDuration);
  assert.deepEqual(frame(),start);
  for(const [phase,time] of [9.5,19,26.5,36.4].entries()){
    score.update(time);
    assert.equal(score.state.getComponent(phase),1);
  }
  assert.ok(score.heartbeat>0);
});


test('the extended score never reverses or cuts short the title',()=>{
  let prev=0;
  for(let i=1;i<=resonanceDuration*60;i++){
    const t=i/60,phase=scorePhase(t);
    assert.ok(phase>prev && phase-prev<.023);
    if(t>=35.4 && t<=43)assert.ok(phase>=28.88 && phase<=30.6);
    prev=phase;
  }
  assert.equal(prev,36);
});

test('the shutters close into continuous arcs and the seat backs match all 21 lights',()=>{
  const score=new ResonanceScore();
  const paths=time=>{
    score.update(time);
    const {ends,finish}=score;
    const strokes=[];
    for(let j=0;j<ends.length;j+=4){
      const gap=j?Math.hypot(ends[j]-ends[j-2],ends[j+1]-ends[j-1]):Infinity;
      if(!j || gap>finish[j]+finish[j-4])strokes.push([]);
      strokes.at(-1).push([ends[j],ends[j+1]],[ends[j+2],ends[j+3]]);
    }
    return strokes;
  };
  for(const t of [8,9.3,11.45])assert.equal(paths(t).length,40);
  const room=new Audience();
  room.update(Array.from({length:21},(_,i)=>({userId:String(i),seatId:i+1})),[],22,1);
  for(const t of [26,26.5,28]){
    const seats=paths(t);
    assert.equal(seats.length,21);
    seats.forEach((stroke,i)=>{
      const xs=stroke.map(([x])=>x),ys=stroke.map(([,y])=>y);
      assert.ok(Math.abs((Math.min(...xs)+Math.max(...xs))/2-room.positions[4*i])<.0001);
      assert.ok(Math.min(...ys)<room.positions[4*i+1] && room.positions[4*i+1]<Math.max(...ys));
    });
  }
});

test('reciprocal transport exchanges two spectral bands, responds to occlusion and clears',()=>{
  const f=new ReciprocalField(),a=520,b=528;
  f.depth.fill(.03);
  f.light[a*2]=f.light[b*2+1]=1;
  f.solve();
  const clear=f.result[2*b];
  assert.ok(clear>0 && Math.abs(clear-f.result[2*a+1])<1e-6);
  for(let i=12;i<1024;i+=32)f.depth[i]=9;
  f.solve();
  assert.ok(f.result[2*b]<clear*.1);
  assert.ok(Math.abs(f.result[2*b]-f.result[2*a+1])<1e-6);
  f.light.fill(0);f.solve();
  assert.ok(f.result.every(x=>x===0));
});

test('adaptive idle budget ignores isolated stalls, degrades in steps and recovers slowly',()=>{
  const budget=new StandbyBudget();
  const feed=(frames,hz)=>{for(let i=0;i<frames;i++)budget.observe(1/hz)};
  for(let i=0;i<100;i++){feed(1,22);feed(10,60)}
  assert.equal(budget.level,0);
  feed(60,30);assert.equal(budget.level,1);
  feed(60,30);assert.equal(budget.level,2);
  feed(480,60);assert.equal(budget.level,2);
  feed(100,60);assert.equal(budget.level,1);
  feed(600,60);assert.equal(budget.level,0);
});

test('seat lights follow stable IDs, team changes, voice and a single arrival ripple',()=>{
  const room=new Audience();
  const group=Array.from({length:21},(_,i)=>({userId:'m'+i,seatId:i+1,avatar:{teamId:'aurora'}}));
  const advance=(list,voice=[],n=60)=>{
    for(let i=0;i<n;i++)room.update(list,voice,22,1/60);
  };
  advance(group.slice(0,1));
  assert.equal(room.count,1);
  assert.equal(room.positions[2],1);
  assert.ok(room.colours[1]>room.colours[0]);
  advance(group,['m0'],30);
  assert.equal(room.count,21);
  assert.ok(room.positions[3]>.85 && room.positions[6]>0 && room.positions[6]<1);
  group[0].avatar.teamId='mouz';
  advance(group.slice().reverse(),[],190);
  assert.ok(room.colours[0]>room.colours[1]);
  assert.equal(room.positions[6],1);
  assert.ok(room.positions[3]<.001);
  const places=new Set(group.map((_,i)=>room.positions.slice(i*4,i*4+2).toString()));
  assert.equal(places.size,21);
  for(let i=0;i<21;i++){
    const x=room.positions[i*4],y=room.positions[i*4+1];
    assert.equal(Math.sign(Math.round(x*1000)||0),Math.sign(i%7-3));
    assert.equal(Math.sign(Math.round(y*1000)||0),Math.sign(1-Math.floor(i/7)));
    if(i%7)assert.ok(x>room.positions[i*4-4]);
  }
  group[10].seatId=null;
  advance(group);
  assert.ok(Math.hypot(room.positions[40],room.positions[41])>.3);
  advance([],[],90);
  assert.equal(room.count,0);
});


test('matches the offline RHRC sweep at the guard row and interior cells',()=>{
  // Reference points from scripts/standby-rhrc.py solve(depth, light).
  const f=new ReciprocalField();
  for(let i=0;i<1024;i++){
    f.depth[i]=((i*73)%127)/180;
    f.light[2*i]=Number(i%71===1);
    f.light[2*i+1]=Number(i%59===3);
  }
  f.solve();
  for(const [row,col,cold,warm] of [[0,1,.59742856,.2820647],[9,18,.09488752,.1166634],
    [16,16,.24055906,.19201556],[31,31,.09526005,.02758377]]){
    const i=2*(row*32+col);
    assert.ok(Math.abs(f.result[i]-cold)<1e-6 && Math.abs(f.result[i+1]-warm)<1e-6);
  }
});


test('the moving rail illuminates through gaps and makes a partial shadow across the centre',()=>{
  const score=new ResonanceScore();
  const coverage=()=>{
    const stripe=[];
    for(let side=0;side<2;side++){
      const lamp=score.lights[side];
      assert.ok(Math.abs(lamp.x)>.84);
      for(let row=0;row<300;row++){
        let lit=0;
        for(let i=0;i<7;i++){
          const dx=-lamp.x,dy=(row/300-.5)*.95-lamp.y-(i-3)*score.lampSpan/3;
          const ray=Math.floor(Math.atan2(dy,dx)*2048/(2*Math.PI))&2047;
          if(score.field[(2*i+side)*2048+ray]>Math.hypot(dx,dy))lit++;
        }
        stripe.push(lit);
      }
    }
    return stripe;
  };
  let last;
  for(const time of [26.5,32.5,34,36.4,39,41,43]){
    score.update(time);
    const values=coverage();
    assert.ok(values.includes(7) && values.includes(0));
    assert.ok(values.some(n=>n>0&&n<7));
    if(last)assert.ok(values.filter((v,i)=>v!==last[i]).length>60);
    last=values;
  }
});

