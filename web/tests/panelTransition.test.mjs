import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

// Run the actual layout effect with deterministic geometry and inspect WAAPI
// keyframes. Keep refs across commits, including a close during an animation.
const hooks=registerHooks({
  resolve(id,context,next){
    if(id==='react')return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(
      'export const useRef=v=>globalThis.panelTest.ref(v),useLayoutEffect=f=>globalThis.panelTest.effect=f;')};
    return next(id==='../utils/spatialAim'?id+'.ts':id,context);
  }
});
const {usePanelTransition}=await import('../src/hooks/usePanelTransition.ts');
hooks.deregister();

function fixture(t,pinned,reduced=false){
  const refs=[],animations=[],stats={reads:0,writes:0};
  let slot,height,top=0,cleanup;
  const globals={
    panelTest:{ref(value){return refs[slot++]??={current:value}}},
    document:{documentElement:{dataset:{}}},
    matchMedia:()=>({matches:reduced}),innerHeight:800,
    Element:class {closest(){return this}getBoundingClientRect(){return {left:0,top:0,width:60,height:40}}}
  };
  for(const [name,value] of Object.entries(globals)){
    const old=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true});
    t.after(()=>old?Object.defineProperty(globalThis,name,old):delete globalThis[name]);
  }
  function animate(frames,options){
    const entry={frames,options,finished:Promise.resolve(),cancel(){this.cancelled=true}};
    animations.push(entry);
    return entry;
  }
  const shell={dataset:pinned?{freeLook:'true',pinned:'true'}:{},
    querySelector:()=>({getBoundingClientRect:()=>({left:20,width:44,height:40,bottom:790})})};
  const panel={dataset:{center:'true'},closest:()=>shell,querySelector:()=>null,animate,
    get offsetHeight(){stats.reads++;return height},
    getBoundingClientRect:()=>({top:100,left:100,width:300,height,bottom:100+height}),
    style:{getPropertyValue:()=>'',setProperty(){},removeProperty(){}}};
  const body={animate,getBoundingClientRect:panel.getBoundingClientRect,
    get scrollTop(){return top},set scrollTop(v){stats.writes++;top=v}};
  function render(page,depth,size){
    cleanup?.();slot=0;height=size;animations.length=0;
    const state=usePanelTransition(page,depth);
    state.sheet.current=panel;state.scroll.current=body;
    cleanup=globals.panelTest.effect();
    return state;
  }
  function press(state,scroll){
    top=scroll;state.onScroll();
    state.capture({target:new globals.Element(),currentTarget:panel});
  }
  return {render,press,body,animations,stats};
}

for(const pinned of [true,false])test('glass transition, scroll restore and cancellation '+(pinned?'gaze':'dock'),t=>{
  const {render,press,body,animations,stats}=fixture(t,pinned);
  const quick=render('quick',1,500);
  assert.deepEqual(stats,{reads:pinned?0:1,writes:0});
  assert.equal(animations[0].options.duration,pinned?330:390);
  press(quick,93);
  const mix=render('mix',2,200);
  assert.equal(body.scrollTop,0);
  assert.equal(animations[0].frames[1].clipPath,pinned?'inset(150px 0px 150px round 30px)':'inset(300px 0px 0px round 30px)');
  press(mix,0);
  render('quick',1,500);
  assert.equal(body.scrollTop,93);
  assert.equal(animations[0].options.duration,270);
  const running=animations.slice();
  render(undefined,0,0);
  assert.ok(running.every(entry=>entry.cancelled));
  render('quick',1,500);
  assert.equal(body.scrollTop,0);
});

test('reduced motion bypasses animation and preserves nested navigation',t=>{
  const {render,press,body,animations}=fixture(t,true,true);
  press(render('quick',1,500),78);
  render('mix',2,200);
  assert.equal(animations.length,0);
  render('quick',1,500);
  assert.equal(body.scrollTop,78);
  assert.equal(animations.length,0);
});
