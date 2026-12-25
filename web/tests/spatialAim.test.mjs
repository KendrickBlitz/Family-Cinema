import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bindGazeHold,bindGazeRange,bindSpatialAim,bindGazeValue,aimTarget,QuickBoxes,trackPanelClip} from '../src/utils/spatialAim.ts';

test('high-refresh sheet motion updates the hover target on the next frame without clicking',t=>{
  const {aim,panel,make,shell,calls}=setup(t);
  shell.dataset.panel='quick';
  const first=make('button',290),second=make('button',305);
  panel.items=[first];
  aim.update(0);
  assert.equal(first.dataset.aimed,'true');
  panel.items=[second];
  aim.update(3.57);
  assert.equal(first.dataset.aimed,undefined);
  assert.equal(second.dataset.aimed,'true');
  assert.deepEqual(calls,[]);
});

test('a held voice button cancels on drift or blur without dispatching a click',t=>{
  const {panel,down,up,win,calls}=setup(t);
  const button=panel.items[0];
  bindGazeHold(button,{start:()=>calls.push('start'),finish:send=>calls.push(send)});
  down();up();
  down();panel.items=[];up();
  panel.items=[button];down();win.dispatchEvent(new Event('blur'));up();
  assert.deepEqual(calls,['start',true,'start',false,'start',false]);
});

test('hover compensates for the pending translation but the dot stays centered',t=>{
  const {aim,panel,make,shell,dot}=setup(t);
  shell.dataset.panel='quick';
  const button=make('button',355);
  panel.items=[button];
  aim.update(0,false,-85,0);
  assert.equal(button.dataset.aimed,'true');
  assert.equal(dot.style.transform,'translate(320px,210px)');
  aim.update(3);
  assert.equal(button.dataset.aimed,undefined);
});

function setup(t){
  const dot={style:{},dataset:{},setAttribute(){},remove(){this.removed=true}};
  Object.defineProperty(dot.style,'setProperty',{value:(key,value)=>{dot.presence=Number(value)}});
  const win=new EventTarget();
  const shell=Object.assign(new EventTarget(),{dataset:{freeLook:'native'},appendChild(){}});
  for(const [key,value] of Object.entries({window:win,document:{createElement:()=>dot},getComputedStyle:e=>e})){
    const original=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>original?Object.defineProperty(globalThis,key,original):delete globalThis[key]);
  }
  const stage={getBoundingClientRect:()=>({left:20,top:10,width:600,height:400})};
  const calls=[];
  const make=(name,left=300)=>({
    name,dataset:{},isConnected:true,visibility:'visible',
    getBoundingClientRect:()=>({left,top:190,width:100,height:40}),
    removeAttribute(){delete this.dataset.aimed},
    matches:selector=>selector.includes(name),
    click:()=>calls.push(name),
  });
  const panel={matches:()=>false,items:[make('play')],querySelectorAll(){return this.items},
    getBoundingClientRect:()=>({left:210,top:180,width:380,height:60})};
  const aim=bindSpatialAim(shell,stage,()=>panel,()=>calls.push('unlock'),()=>calls.push('toggle'));
  t.after(()=>aim.dispose());
  const fire=(type,button=0)=>shell.dispatchEvent(Object.assign(new Event(type,{cancelable:true}),{
    pointerType:'mouse',pointerId:4,isPrimary:true,button
  }));
  return {aim,win,shell,panel,dot,make,calls,down:b=>fire('pointerdown',b),up:b=>fire('pointerup',b)};
}

test('the centre of the stage drives the dot, hidden and read-only controls never light up',t=>{
  const {aim,panel,dot,calls}=setup(t);
  aim.update(20);
  assert.equal(dot.style.transform,'translate(320px,210px)');
  assert.equal(dot.dataset.aim,'target');
  assert.equal(aimTarget(panel,220,210).element,null);
  assert.equal(aimTarget(panel,40,40),undefined);
  panel.items[0].visibility='hidden';
  aim.update(40);
  assert.equal(dot.dataset.aim,'hidden');
  panel.items=[];
  aim.update(60);
  assert.equal(dot.dataset.aim,'hidden');
  assert.deepEqual(calls,[]);
});

test('the covered area of an expanding sheet cannot receive a gaze click',async t=>{
  const {panel,down,up,calls}=setup(t);
  const animation={effect:{getComputedTiming:()=>({progress:.25})},finished:Promise.resolve()};
  trackPanelClip(panel,animation,48,0);
  down();up();
  assert.deepEqual(calls,[]);
  await animation.finished;
  down();up();
  assert.deepEqual(calls,['play']);
});

test('panel gain eases in and out, with no carryover after releasing mouse look',t=>{
  const {aim,panel,make,shell}=setup(t);
  panel.items=[make('button',265)];
  aim.update(0);
  assert.equal(aim.gain(0),1);
  assert.ok(aim.gain(30)>.54&&aim.gain(30)<1);
  assert.ok(aim.gain(200)>.54&&aim.gain(200)<.6);
  panel.inert=true;
  aim.update(220);
  assert.ok(aim.gain(240)>.6&&aim.gain(240)<1);
  assert.equal(aim.gain(460),1);
  panel.inert=false;
  aim.update(500);
  shell.dispatchEvent(new Event('syncstage-unlock'));
  assert.equal(aim.gain(501),1);
});

test('button pull stays inside the hit area, never biases a slider or attracts through a gap',t=>{
  const {panel,make,aim,dot}=setup(t);
  panel.items=[make('button',284)];
  aim.update(0);
  const offset=parseFloat(dot.style.transform.slice(10))-320;
  assert.ok(offset>3&&offset<3.61);
  assert.equal(aimTarget(panel,283,210).element,null);
  for(const name of ['input[type=range]','.sc-track','.sc-fixture-hint']){
    panel.items=[make(name,284)];
    const hit=aimTarget(panel,320,210);
    assert.equal(hit.pull,0);
    assert.equal(hit.fraction,.36);
  }
});

test('losing aim during a press cancels it even if the same button returns',t=>{
  const {panel,make,aim,dot,down,up,calls}=setup(t);
  const first=make('button',265);
  panel.items=[first];
  down();
  assert.equal(dot.dataset.pressed,'true');
  assert.equal(first.dataset.aimPress,'true');
  panel.items=[make('button',280)];
  aim.update(performance.now()+40);
  assert.equal(dot.dataset.pressed,undefined);
  assert.equal(first.dataset.aimPress,undefined);
  panel.items=[first];
  up();
  assert.deepEqual(calls,[]);
});

test('only a left press and release on the same visible control can activate it',t=>{
  const {panel,make,calls,down,up,win,shell}=setup(t);
  down(2);up(2);
  assert.deepEqual(calls.splice(0),['toggle']);
  down();panel.items=[make('other')];up();
  down();panel.inert=true;up();panel.inert=false;
  down();win.dispatchEvent(new Event('blur'));up();
  down();win.dispatchEvent(new Event('pointercancel'));up();
  down();shell.dispatchEvent(new Event('syncstage-unlock'));up();
  down();delete shell.dataset.freeLook;up();
  assert.deepEqual(calls,[]);
  shell.dataset.freeLook='locked';
  down();up();up();
  panel.items=[make('[data-cursor]')];
  down();up();
  assert.deepEqual(calls,['other','unlock','[data-cursor]']);
});

test('the approach band blends continuously without making buttons clickable outside the glass',t=>{
  const {panel,make,aim,calls,down,up}=setup(t);
  panel.items=[make('button',185)];
  assert.equal(aimTarget(panel,177,210),undefined);
  assert.equal(aimTarget(panel,194,210).weight,.5);
  assert.equal(aimTarget(panel,209,210).element,null);
  assert.equal(aimTarget(panel,210,210).element,panel.items[0]);
  panel.getBoundingClientRect=()=>({left:336,top:180,width:380,height:60});
  aim.update(0);
  assert.ok(Math.abs(aim.gain(300)-.84)<.00001);
  down();up();
  assert.deepEqual(calls,[]);
});

test('aimed sliders respect their own min, max and step, and more does not unlock',t=>{
  const {panel,make,down,up,calls,dot}=setup(t);
  for(const [min,max,step,number,label] of [[25,200,5,60,'60%'],[0,100,5,20,'20%'],[0,1.5,.01,.3,'30%']]){
    panel.items=[Object.assign(make('input[type=range]'),{min,max,step})];
    bindGazeRange(panel.items[0],v=>calls.push(v),max===1.5?100:1);
    down();assert.equal(dot.dataset.preview,label);up();
    assert.equal(calls.pop(),number);
  }
  panel.items=[make('.sc-more')];
  down();up();
  assert.deepEqual(calls,['.sc-more']);
});

test('volume and time previews use the visible position and only commit on release',t=>{
  const {aim,panel,make,dot,calls,down,up}=setup(t);
  panel.items=[Object.assign(make('input[type=range]'),{min:'0',max:'1',step:'.01'})];
  bindGazeRange(panel.items[0],v=>calls.push(v),100);
  down();
  assert.equal(dot.dataset.preview,'20%');
  assert.deepEqual(calls,[]);
  up();
  const track=make('.sc-track',245);
  panel.items=[track];
  const unbind=bindGazeValue(track,{preview:v=>String(60*v),commit:v=>calls.push(60*v)});
  down();
  assert.equal(dot.dataset.preview,'45');
  assert.equal(track.dataset.aimPress,'true');
  up();
  assert.equal(track.dataset.aimPress,undefined);
  down();unbind();up();
  assert.deepEqual(calls,[.2,45]);
  aim.dispose();
  assert.equal(dot.removed,true);
  assert.equal(track.dataset.aimed,undefined);
});

test('quick hover reuses panel-local boxes while a confirmed click measures the live controls',t=>{
  const {panel,make}=setup(t);
  const grid=new QuickBoxes(),button=make('button');
  let dx=0,left=300;
  panel.getBoundingClientRect=()=>({left:210+dx,top:180,width:380,height:60});
  button.getBoundingClientRect=()=>({left:left+dx,top:190,width:100,height:40});
  panel.items=[button];
  const hover=x=>aimTarget(panel,x,210,panel.items,grid);
  assert.equal(hover(320).element,button);
  dx=60;
  assert.equal(hover(320).element,null);
  assert.equal(hover(380).element,button);
  left=420;
  assert.equal(aimTarget(panel,380,210).element,null);
  grid.reset();
  assert.equal(hover(380).element,null);
  assert.equal(hover(510).element,button);
});

test('settled aim follows projected deltas without layout reads, scroll and presses discard cached hits',t=>{
  const original=Object.getOwnPropertyDescriptor(globalThis,'MutationObserver');
  let report;
  Object.defineProperty(globalThis,'MutationObserver',{configurable:true,value:class {
    constructor(cb){report=cb}
    observe(){}
    disconnect(){}
  }});
  t.after(()=>original?Object.defineProperty(globalThis,'MutationObserver',original):delete globalThis.MutationObserver);
  const {shell,panel,aim,make,down,up,calls}=setup(t);
  shell.dataset.panel='quick';
  panel.dataset={page:'quick'};
  const item=make('play');
  let left=300,reads=0;
  item.getBoundingClientRect=()=>{reads++;return {left,top:190,width:100,height:40}};
  panel.items=[item];
  const now=performance.now()+1000;
  aim.update(now);
  aim.update(now+500,false,48,0);
  assert.equal(item.dataset.aimed,undefined);
  const before=reads;
  aim.update(now+505);
  assert.equal(reads,before);
  assert.equal(item.dataset.aimed,undefined);
  shell.dispatchEvent(new Event('scroll'));
  aim.update(now+510);
  assert.equal(item.dataset.aimed,'true');
  left=450;
  down();up();
  assert.deepEqual(calls,[]);
  left=300;
  report([{attributeName:'disabled'}]);
  aim.update(now+520);
  assert.equal(item.dataset.aimed,'true');
  const last=reads;
  aim.update(now+621);
  assert.ok(reads>last);
});
