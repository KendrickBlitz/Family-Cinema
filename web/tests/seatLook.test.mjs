import assert from 'node:assert/strict';
import {test} from 'node:test';
import {bindSeatLook,headYaw,seatedTurn,rotateSeat,SeatMotion,SteadyMouse,readInertia,saveInertia,readSensitivity,saveSensitivity,readLookResponse,saveLookResponse} from '../src/utils/seatLook.ts';

test('only an explicit gaze handoff returns after all modal and editing layers close',async t=>{
  const {shell,binding,doc,options}=setup(t,true);
  const tick=()=>new Promise(resolve=>setTimeout(resolve,35));
  options.ready=true;
  binding.refresh();
  shell.dataset.panel='seats';
  binding.suspend();
  assert.equal(shell.dataset.lookReturn,'true');
  options.blocked=true;
  await tick();
  assert.equal(shell.dataset.freeLook,undefined);
  options.blocked=false;
  doc.querySelector=()=>({});
  binding.refresh();
  await tick();
  assert.equal(shell.dataset.freeLook,undefined);
  doc.querySelector=()=>null;
  doc.activeElement={closest:()=>true};
  binding.refresh();
  await tick();
  assert.equal(shell.dataset.freeLook,undefined);
  doc.activeElement=null;
  doc.dispatchEvent(new Event('focusout'));
  await tick();
  assert.equal(shell.dataset.freeLook,'locked');
  assert.equal(shell.dataset.lookReturn,undefined);
  binding.release();
  binding.suspend();
  await tick();
  assert.equal(shell.dataset.freeLook,undefined);
});

test('gaze waits for both picker dismissal and window focus',async t=>{
  const {shell,binding,doc,options,win}=setup(t,true);
  options.ready=true;
  binding.refresh();
  shell.dataset.panel='share';
  binding.suspend();
  doc.querySelector=()=>({});
  doc.hasFocus=()=>false;
  win.dispatchEvent(new Event('blur'));
  doc.querySelector=()=>null;
  binding.refresh();
  await new Promise(resolve=>setTimeout(resolve,35));
  assert.equal(shell.dataset.freeLook,undefined);
  doc.hasFocus=()=>true;
  win.dispatchEvent(new Event('focus'));
  await new Promise(resolve=>setTimeout(resolve,35));
  assert.equal(shell.dataset.freeLook,'locked');
});

test('blur and changing cameras cancel a pending return to gaze',async t=>{
  const {shell,binding,options,win}=setup(t,true);
  options.ready=true;
  binding.refresh();
  binding.suspend();
  win.dispatchEvent(new Event('blur'));
  await new Promise(resolve=>setTimeout(resolve,35));
  assert.equal(shell.dataset.freeLook,undefined);
  assert.equal(shell.dataset.lookReturn,undefined);
  binding.request();
  binding.suspend();
  options.enabled=false;
  binding.refresh();
  assert.equal(shell.dataset.lookReturn,undefined);
  assert.equal(shell.dataset.freeLook,undefined);
});

test('only spatial pages keep a running session and an ordinary menu never initiates capture',t=>{
  const {shell,binding,options}=setup(t,true);
  shell.dataset.panel='views';
  options.ready=true;
  binding.refresh();
  assert.equal(shell.dataset.freeLook,undefined);
  delete shell.dataset.panel;
  binding.request();
  for(const page of ['quick','mix','views','share','media','picture','chat','voice','sfx','room','members','seats','knocks','advanced']){
    shell.dataset.panel=page;
    binding.refresh();
    assert.equal(shell.dataset.freeLook,'locked');
  }
  shell.dataset.panel='leave';
  binding.refresh();
  assert.equal(shell.dataset.freeLook,undefined);
});

test('sparse single counts crossing a 32 ms interval pan smoothly without losing distance',t=>{
  const intervals=[24,40,28,36];
  let next=0,count=0,last=0,now=0;
  const steps=[],motion=new SeatMotion(),raw={yaw:0,pitch:0};
  const mouse=new SteadyMouse((dx,dy)=>{
    rotateSeat(raw,dx,dy,.6,true);
    motion.input(now,raw);
  });
  for(;now<3600;now+=4){
    if(now>=next){
      mouse.push(1,0,now);
      next+=intervals[count++%intervals.length];
    }
    mouse.flush(now);
    motion.sample(raw,now,.004,'柔和');
    if(now>400)steps.push(last-motion.yaw);
    last=motion.yaw;
  }
  const mean=steps.reduce((a,b)=>a+b,0)/steps.length;
  const cv=Math.sqrt(steps.reduce((sum,x)=>sum+(x/mean-1)**2,0)/steps.length);
  t.diagnostic('sparse single counts, step CV '+cv.toFixed(3));
  assert.ok(cv<.12);
  assert.ok(Math.min(...steps)>0);
  mouse.flush(now);
  motion.sample(raw,now+350,.05,'柔和');
  assert.ok(Math.abs(motion.yaw+count*.0027)<1e-10);
});

test('soft start has a gradual rise in acceleration and the last steps taper off',()=>{
  const motion=new SeatMotion(),raw={yaw:.003,pitch:0};
  motion.input(0,raw);
  const steps=[];
  let previous=0;
  for(let at=4;at<=120;at+=4){
    motion.sample(raw,at,.004,'柔和');
    steps.push(motion.yaw-previous);
    previous=motion.yaw;
  }
  assert.ok(steps[1]>4*steps[0]);
  assert.ok(steps[2]-steps[1]>steps[1]-steps[0]);
  assert.ok(steps.every(x=>x>0));
  for(let i=12;i<steps.length;i++)assert.ok(steps[i]<steps[i-1]);
  motion.sample(raw,300,.05,'柔和');
  assert.equal(motion.yaw,raw.yaw);
});

test('mouse look respects shared head limits, rejects nonfinite input and stops sending at the limit',()=>{
  const look={yaw:0,pitch:0};
  assert.equal(rotateSeat(look,80,-50,.6),true);
  assert.ok(look.yaw<0&&look.pitch>0);
  rotateSeat(look,4000,-2000);
  assert.deepEqual(look,{yaw:-1.3,pitch:.6});
  assert.equal(rotateSeat(look,4000,-2000),false);
  assert.equal(rotateSeat(look,NaN,5),false);
  rotateSeat(look,-4000,2000);
  assert.deepEqual(look,{yaw:1.3,pitch:-.55});
});

test('display smoothing wakes immediately, interpolates batches and stops at the exact target',()=>{
  for(const hz of [60,120,144,240,360]){
    const motion=new SeatMotion(),target={yaw:0,pitch:0};
    const step=1000/hz;
    assert.equal(motion.active(100),false);
    rotateSeat(target,12,5,.6,true);
    motion.input(100,target);
    assert.ok(motion.active(100));
    motion.sample(target,100+step,step/1000,'均衡');
    assert.ok(target.yaw<motion.yaw&&motion.yaw<0);
    const first=motion.yaw;
    motion.sample(target,100+2*step,step/1000,'均衡');
    assert.ok(motion.yaw<first&&motion.yaw>=target.yaw);
    motion.sample(target,124,step/1000,'均衡');
    assert.deepEqual([motion.yaw,motion.pitch],[target.yaw,target.pitch]);
    assert.ok(!motion.active(149));
  }
});

test('smoothing preserves the shortest arc, reversals, Home and a stalled frame',()=>{
  const motion=new SeatMotion(),target={yaw:Math.PI-.01,pitch:.4};
  motion.reset(target);
  target.yaw=-Math.PI+.03;
  motion.input(1,target);
  motion.sample(target,5,.004,'柔和');
  assert.ok(Math.abs(motion.yaw)>3.10);
  target.yaw=Math.PI-.04;
  motion.input(7,target);
  motion.sample(target,10,.004,'柔和');
  assert.ok(motion.yaw>3.10);
  motion.reset({yaw:0,pitch:0});
  assert.equal(motion.active(11),false);
  assert.deepEqual([motion.yaw,motion.pitch],[0,0]);
  // A fresh packet near the end of a long frame must not teleport the camera.
  motion.input(12,target);
  motion.sample(target,14,.05,'柔和');
  assert.ok(motion.yaw>0&&motion.yaw<.2);
  motion.sample(target,350,.05,'柔和');
  assert.equal(motion.yaw,target.yaw);
  for(const [dt,filter] of [[.05,'均衡'],[.004,'直接']]){
    motion.reset({yaw:0,pitch:0});
    motion.input(12,target);
    motion.sample(target,14,dt,filter);
    assert.equal(motion.yaw,target.yaw);
    assert.equal(motion.pitch,target.pitch);
  }
});

test('high refresh display avoids repeated poses between 125Hz mouse packets',()=>{
  const motion=new SeatMotion(),target={yaw:0,pitch:0};
  let last=0,raw=0,duplicates=0,flat=0;
  for(let now=0;now<400;now+=4){
    if(now%8===0){
      rotateSeat(target,2,0,.6,true);
      motion.input(now,target);
    }
    motion.sample(target,now+2,.004,'柔和');
    if(raw===target.yaw)duplicates++;
    if(last===motion.yaw)flat++;
    assert.ok(motion.yaw<=last&&motion.yaw>=target.yaw);
    last=motion.yaw;raw=target.yaw;
  }
  assert.equal(duplicates,50);
  assert.equal(flat,0);
});

test('soft response follows packet time, independent of intervening frames',()=>{
  function replay(interval){
    const motion=new SeatMotion(),raw={yaw:0,pitch:0};
    let last=0;
    for(let ms=1;ms<=120;ms++){
      if(ms%7===1){
        rotateSeat(raw,2,-1,.6,true);
        motion.input(ms,raw);
      }
      if(ms%interval===0){
        motion.sample(raw,ms,(ms-last)/1000,'柔和');
        last=ms;
      }
    }
    const sampled=[motion.yaw,motion.pitch];
    motion.sample(raw,157,.016,'柔和');
    assert.ok(motion.yaw>raw.yaw);
    motion.sample(raw,320,.016,'柔和');
    assert.deepEqual([motion.yaw,motion.pitch],[raw.yaw,raw.pitch]);
    return sampled;
  }
  const reference=replay(2);
  for(const interval of [4,8,10,15,20]){
    const current=replay(interval);
    for(let i=0;i<2;i++)assert.ok(Math.abs(reference[i]-current[i])<1e-10);
  }
});

test('soft response reduces slow pan step variance without changing sensitivity',t=>{
  const spread=mode=>{
    const motion=new SeatMotion(),raw={yaw:0,pitch:0};
    const steps=[];
    let last=0;
    for(let i=0;i<500;i++){
      if(i%2===0){rotateSeat(raw,2,0,.6,true);motion.input(i*4,raw)}
      motion.sample(raw,i*4+1,.004,mode);
      if(i>20)steps.push(last-motion.yaw);
      last=motion.yaw;
    }
    const mean=steps.reduce((a,b)=>a+b,0)/steps.length;
    const cv=Math.sqrt(steps.reduce((a,b)=>a+(b-mean)**2,0)/steps.length)/mean;
    motion.sample(raw,2200,.004,mode);
    assert.equal(motion.yaw,raw.yaw);
    return cv;
  };
  const balanced=spread('均衡'),soft=spread('柔和');
  t.diagnostic('125 Hz input / 250 Hz sampling, step CV '+balanced.toFixed(3)+' → '+soft.toFixed(3));
  assert.ok(soft<balanced*.5);
});

test('quick turns start continuously, then brake into a reversed target without overshoot',()=>{
  const motion=new SeatMotion(),raw={yaw:.9,pitch:-.45};
  motion.input(0,raw);
  motion.sample(raw,0,.004,'柔和');
  assert.equal(motion.yaw,0);
  motion.sample(raw,2,.002,'柔和');
  assert.ok(motion.yaw>0&&motion.yaw<.08);
  motion.sample(raw,24,.022,'柔和');
  assert.ok(motion.yaw>.7&&motion.pitch<-.25);
  raw.yaw=.5;raw.pitch=-.1;
  motion.input(24,raw);
  for(let ms=26;ms<=280;ms+=2){
    const before=motion.yaw;
    motion.sample(raw,ms,.002,'柔和');
    assert.ok(motion.yaw>=.5&&motion.yaw<=before&&motion.pitch<=-.1);
  }
  assert.equal(motion.yaw,.5);
  assert.equal(motion.pitch,-.1);
});

test('inertia shapes the start and coast, leaving sensitivity and the final pose intact',()=>{
  let last=Infinity;
  for(const inertia of [0,25,50,75,100]){
    const motion=new SeatMotion(),raw={yaw:.02,pitch:.01};
    motion.input(0,raw,inertia);
    motion.sample(raw,12,.012,'柔和');
    assert.ok(motion.yaw<last&&motion.yaw>0);
    last=motion.yaw;
    let before=last;
    for(let ms=16;ms<=320;ms+=4){
      motion.sample(raw,ms,.004,'柔和');
      assert.ok(motion.yaw>=before&&motion.yaw<=raw.yaw);
      before=motion.yaw;
    }
    assert.equal(motion.yaw,raw.yaw);
    assert.equal(motion.pitch,raw.pitch);
    assert.equal(motion.active(320),false);
  }
});

test('diagonal turns maintain the same progress on both axes, including across the rear seam',()=>{
  for(const inertia of [0,50,100]){
    const motion=new SeatMotion(),raw={yaw:Math.PI-.1,pitch:0};
    motion.reset(raw);
    for(let ms=0;ms<=360;ms+=4){
      if(ms===0||ms===12){
        raw.yaw=ms===0?-Math.PI+.2:-Math.PI+.35;
        raw.pitch=ms===0?.06:.09;
        motion.input(ms,raw,inertia);
      }
      motion.sample(raw,ms,.004,'柔和');
      const distance=motion.yaw+(motion.yaw<0?Math.PI:-Math.PI)+.1;
      assert.ok(Math.abs(distance-5*motion.pitch)<1e-10);
    }
    assert.deepEqual([motion.yaw,motion.pitch],[raw.yaw,raw.pitch]);
  }
});

test('release mid-turn keeps the displayed pose and clears momentum before re-entry',()=>{
  const motion=new SeatMotion(),raw={yaw:.1,pitch:.03};
  motion.input(0,raw,100);
  motion.sample(raw,15,.015,'柔和');
  const shown={yaw:motion.yaw,pitch:motion.pitch};
  assert.ok(shown.yaw>0&&shown.yaw<raw.yaw);
  motion.stop(raw);
  motion.sample(raw,70,.055,'柔和');
  assert.deepEqual(raw,shown);
  assert.equal(motion.active(70),false);
  assert.deepEqual([motion.yaw,motion.pitch],[shown.yaw,shown.pitch]);
});

test('irregularly batched mouse input stays smooth through a 30 fps frame',t=>{
  const motion=new SeatMotion(),raw={yaw:0,pitch:0};
  let next=0,i=0,last=0;
  const packets=[3,5,4,12,2,6],speeds=[];
  for(let ms=0;ms<1000;ms+=4){
    while(next<=ms){
      const counts=packets[i++%packets.length];
      rotateSeat(raw,counts,0,.6,true);
      motion.input(next,raw);
      next+=counts;
    }
    const dt=ms===360 ? .036 : .004;
    if(ms>324&&ms<360)continue;
    motion.sample(raw,ms,dt,'柔和');
    if(ms>100)speeds.push((last-motion.yaw)/dt);
    last=motion.yaw;
  }
  const rms=Math.sqrt(speeds.reduce((s,v)=>s+(v/2.7-1)**2,0)/speeds.length);
  t.diagnostic('irregular packets, normalized RMS velocity error '+rms.toFixed(3));
  assert.ok(rms<.2);
  assert.ok(Math.min(...speeds)>0);
});

test('response is local, defaults to soft and tolerates blocked or invalid storage',t=>{
  const old=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  t.after(()=>{if(old)Object.defineProperty(globalThis,'localStorage',old);else delete globalThis.localStorage});
  let value='invalid';
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:()=>value,setItem:(key,v)=>{value=v}
  }});
  assert.equal(readLookResponse(),'柔和');
  saveLookResponse('直接');
  assert.equal(readLookResponse(),'直接');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,get(){throw Error('blocked')}});
  saveLookResponse('均衡');
  assert.equal(readLookResponse(),'柔和');
});

test('sensitivity defaults to the old gain, is local and stays within the adjustment range',t=>{
  const old=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  t.after(()=>{if(old)Object.defineProperty(globalThis,'localStorage',old);else delete globalThis.localStorage});
  const store=new Map();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>store.get(key),setItem:(key,v)=>store.set(key,v)
  }});
  assert.equal(readSensitivity(),100);
  assert.equal(readInertia(),50);
  saveInertia(0);
  assert.equal(readInertia(),0);
  saveInertia(110);
  assert.equal(readInertia(),100);
  for(const [value,result] of [[65,65],[Infinity,100],[800,200],[-5,25]]){
    saveSensitivity(value);
    assert.equal(readSensitivity(),result);
  }
  Object.defineProperty(globalThis,'localStorage',{configurable:true,get(){throw Error('blocked')}});
  saveInertia(60);
  assert.equal(readInertia(),50);
  saveSensitivity(60);
  assert.equal(readSensitivity(),100);
});

test('alternating single counts cancel without interrupting a steady pan on the other axis',()=>{
  const moves=[],mouse=new SteadyMouse((x,y)=>moves.push([x,y]));
  for(let i=0;i<100;i++)mouse.push(1,i%2?1:-1,i*8);
  assert.equal(mouse.pending,false);
  assert.deepEqual(moves[0],[2,0]);
  assert.ok(moves.every(([x,y])=>x>0&&y===0));
  assert.equal(moves.reduce((sum,[x])=>sum+x,0),100);
});

test('single steps expire, changes of direction are conserved and release drops pending input',()=>{
  const moves=[],mouse=new SteadyMouse((x,y)=>moves.push([x,y]));
  mouse.push(1,-1,100);
  mouse.flush(113);
  assert.deepEqual(moves,[]);
  mouse.flush(114);
  mouse.push(-1,0,120);mouse.push(4,0,122);
  mouse.push(-1,1,280);
  mouse.clear();mouse.flush(400);
  assert.deepEqual(moves,[[1,-1],[3,0]]);
  assert.equal(mouse.pending,false);
});

function setup(t,native,desktop){
  const doc=new EventTarget();
  const shell=Object.assign(new EventTarget(),{dataset:{}});
  const canvas=new EventTarget();
  const win=Object.assign(new EventTarget(),{clearTimeout,setTimeout,syncstageDesktop:desktop,
    setInterval:cb=>{win.renew=cb;return 1},clearInterval:()=>{win.renew=undefined}});
  Object.assign(doc,{hasFocus:()=>true,querySelector:()=>null,exitPointerLock(){
    doc.pointerLockElement=null;
    doc.dispatchEvent(new Event('pointerlockchange'));
  }});
  if(native)canvas.requestPointerLock=()=>{
    doc.pointerLockElement=canvas;
    doc.dispatchEvent(new Event('pointerlockchange'));
  };
  const options={enabled:true,ready:false,blocked:false};
  const moves=[],centers=[];
  globalThis.window=win;
  globalThis.document=doc;
  globalThis.MutationObserver=class{observe(){} disconnect(){}};
  const binding=bindSeatLook(canvas,shell,()=>options,(x,y)=>moves.push([x,y]),()=>{},()=>centers.push(true));
  const key=(code,key=code)=>doc.dispatchEvent(Object.assign(new Event('keydown'),{key,code}));
  let steps=0;
  const move=()=>canvas.dispatchEvent(Object.assign(new Event('mousemove'),{movementX:5,movementY:-2,clientX:5*steps,clientY:-2*steps++}));
  t.after(()=>{
    binding.dispose();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.MutationObserver;
  });
  return {binding,options,canvas,doc,win,shell,key,move,moves,centers};
}

for(const native of [true,false])test('seat view releases on Esc, panel, blur and respects voice binding · '+(native?'locked':'window'),t=>{
  const {binding,options,canvas,doc,win,shell,key,move,moves,centers}=setup(t,native);
  binding.refresh();
  assert.equal(shell.dataset.freeLook,undefined);
  options.ready=true;
  binding.refresh();
  assert.equal(shell.dataset.freeLook,native?'locked':'window');
  if(!native)move();
  move();key('Home');key('Escape');move();key('Home');
  assert.equal(centers.length,1);
  assert.deepEqual(moves,[[5,-2]]);
  options.voiceKey='KeyG';
  key('KeyG');
  assert.equal(shell.dataset.freeLook,undefined);
  binding.request();
  options.blocked=true;
  binding.refresh();
  assert.equal(shell.dataset.freeLook,undefined);
  options.blocked=false;
  binding.refresh();
  assert.equal(shell.dataset.freeLook,undefined);
  options.voiceKey='KeyT';
  key('KeyG');
  assert.ok(shell.dataset.freeLook);
  canvas.dispatchEvent(new Event('mouseleave'));
  assert.equal(!!shell.dataset.freeLook,native);
  win.dispatchEvent(new Event('blur'));
  assert.equal(shell.dataset.freeLook,undefined);
  doc.activeElement={closest:()=>true};
  key('KeyG');
  assert.equal(shell.dataset.freeLook,undefined);
});

test('continuous yaw crosses the rear seam in both directions without exceeding avatar limits',()=>{
  const look={yaw:0,pitch:0};
  const turn=2*Math.PI/(.0045*.6);
  for(const direction of [1,-1]){
    rotateSeat(look,direction*turn*.49,0,.6,true);
    assert.ok(Math.abs(look.yaw)>3);
    const before=headYaw(look.yaw);
    rotateSeat(look,direction*turn*.02,0,.6,true);
    assert.ok(Math.abs(headYaw(look.yaw,before)-before)<.2);
    assert.ok(look.yaw*direction>3);
    rotateSeat(look,direction*turn*7.49,10000,.6,true);
    assert.ok(Math.abs(look.yaw)<1e-11);
    assert.equal(look.pitch,-1.32);
  }
  for(let i=-180;i<=180;i++)assert.ok(Math.abs(headYaw(i*Math.PI/180))<=1.3);
  assert.equal(headYaw(.7),.7);
});

function bridgeFixture(accept=()=>Promise.resolve(true)){
  const calls=[];
  let receive;
  return {calls,emit:e=>receive?.(e),seatMouse(action,id){
    calls.push([action,id]);
    return action==='start'?accept():Promise.resolve(true);
  },onSeatMouse(cb){receive=cb;return ()=>{receive=undefined}}};
}

test('native look consumes deltas exactly once, ignores browser motion and late sessions',async t=>{
  const api=bridgeFixture();
  const {options,binding,move,moves,key,canvas,win,shell}=setup(t,true,api);
  options.ready=true;binding.refresh();await Promise.resolve();
  assert.equal(shell.dataset.freeLook,'native');
  const session=api.calls[0][1];
  move();
  canvas.dispatchEvent(new Event('mouseleave'));
  win.renew();
  api.emit({session,dx:130,dy:-14});
  key('Home');
  key('Escape');
  assert.equal(win.renew,undefined);
  assert.deepEqual(api.calls.map(c=>c[0]),['start','renew','stop']);
  key('KeyG');await Promise.resolve();
  const second=api.calls.at(-1)[1];
  assert.notEqual(session,second);
  api.emit({session,dx:20,dy:30});
  api.emit({session,closed:true});
  assert.equal(shell.dataset.freeLook,'native');
  api.emit({session:second,closed:true});
  assert.equal(shell.dataset.freeLook,undefined);
  assert.deepEqual(moves,[[130,-14]]);
});

test('an interrupted native start cannot recapture the cursor after blur',async t=>{
  let finish;
  const api=bridgeFixture(()=>new Promise(resolve=>{finish=resolve}));
  const {binding,options,win,shell}=setup(t,false,api);
  options.ready=true;binding.refresh();
  win.dispatchEvent(new Event('blur'));
  finish(true);await Promise.resolve();
  assert.deepEqual(api.calls.map(c=>c[0]),['start','stop']);
  assert.equal(win.renew,undefined);
  assert.equal(shell.dataset.freeLook,undefined);
});

test('a declined native request retains the browser fallback and shortcuts',async t=>{
  const api=bridgeFixture(()=>Promise.resolve(false));
  const {binding,options,shell,key}=setup(t,true,api);
  options.ready=true;binding.refresh();await Promise.resolve();
  assert.equal(shell.dataset.freeLook,'locked');
  key('Tab');
  assert.equal(shell.dataset.freeLook,undefined);
});
test('turns remember the leading shoulder until the other side is deliberate',()=>{
  for(const side of [-1,1]){
    let previous=0;
    for(let deg=1;deg<=165;deg++){
      const next=headYaw(side*deg*Math.PI/180,previous);
      assert.ok(side*(seatedTurn(next)-seatedTurn(previous))>0);
      previous=next;
    }
    for(const deg of [170,179,-179,180,-170,-166]){
      previous=headYaw(side*deg*Math.PI/180,previous);
      assert.equal(previous,side*1.3);
      assert.ok(Math.abs(seatedTurn(previous)-side*2.12)<1e-6);
    }
    assert.equal(Math.sign(headYaw(-side*164*Math.PI/180,previous)),-side);
    assert.equal(seatedTurn(headYaw(.4)),.4);
  }
});
