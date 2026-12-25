// Gaze only selects an existing, enabled control. A physical primary
// press and release on the same visible element are both required.
type Value={commit:(fraction:number)=>void;preview:(fraction:number)=>string};
type Hold={start:()=>void;finish:(send:boolean)=>void};
const holds=new WeakMap<HTMLElement,Hold>();
export function bindGazeHold(button:HTMLElement,hold:Hold){
  holds.set(button,hold);
  return ()=>{holds.delete(button)};
}
const values=new WeakMap<HTMLElement,Value>();
export function bindGazeValue(track:HTMLElement,value:Value){
  values.set(track,value);
  return ()=>{values.delete(track)};
}
export function bindGazeRange(input:HTMLInputElement,change:(v:number)=>void,scale=1,format?:(v:number)=>string){
  const min=Number(input.min),max=Number(input.max),step=Number(input.step);
  const value=(fraction:number)=>Math.min(max,min+Math.round((max-min)*fraction/step)*step);
  return bindGazeValue(input,{
    preview:fraction=>format?format(value(fraction)):Math.round(value(fraction)*scale)+'%',
    commit:fraction=>change(value(fraction))
  });
}
type Box={left:number;top:number;width:number;height:number};
export function inside(box:Box,x:number,y:number,padding=0){
  return box.width>0&&box.height>0&&x>=box.left-padding&&y>=box.top-padding&&
    x<=box.left+box.width+padding&&y<=box.top+box.height+padding;
}
export function aimFraction(box:Box,x:number){
  return Math.min(1,Math.max(0,(x-box.left)/Math.max(1,box.width)));
}
const selector='.sc-fixture-hint:enabled,.sc-arm-panel button:enabled,.sc-arm-panel input[type=range]:enabled,'+
  '.rp-transport button:enabled,.sc-track[role=slider],button[data-cursor]:enabled,button[data-aim-action]:enabled,[data-aim-tools] button:enabled,'+
  '.rp-sheet[data-center=true] :is(button,input,select,textarea):enabled,.rp-sheet[data-center=true] summary';
const edge=32;
function proximity(rect:Box,x:number,y:number){
  const dx=Math.max(0,rect.left-x,x-rect.left-rect.width);
  const dy=Math.max(0,rect.top-y,y-rect.top-rect.height);
  const t=Math.max(0,1-Math.hypot(dx,dy)/edge);
  return t*t*(3-2*t);
}
// CSS clipping does not change the DOM rectangle. Exclude the covered
// portion from gaze hit testing while the new page is being revealed.
const clips=new WeakMap<HTMLElement,{animation:Animation;start:number;end:number}>();
export function trackPanelClip(panel:HTMLElement,animation:Animation,start:number,end:number){
  clips.set(panel,{animation,start,end});
  const clear=()=>{if(clips.get(panel)?.animation===animation)clips.delete(panel)};
  animation.finished.then(clear,clear);
}
function controls(panel:HTMLElement){
  return panel.matches(selector)?[panel]:panel.querySelectorAll<HTMLElement>(selector);
}
// Only the settled quick grid moves as a rigid unit. Store its hover boxes
// in panel space. Pointer down/up always bypass this cache.
export class QuickBoxes {
  private boxes=new Map<Element,Box>();
  private visibility=new Map<Element,boolean>();
  private frame?:{stage:Box;panel:Box};
  private until=0;
  reset(){
    this.boxes.clear();
    this.visibility.clear();
    this.frame=undefined;
    this.until=0;
  }
  snapshot(stage:HTMLElement,panel:HTMLElement,now:number){
    if(!this.frame||now>=this.until){
      this.reset();
      const {left,top,width,height}=panel.getBoundingClientRect();
      this.frame={stage:stage.getBoundingClientRect(),panel:{left,top,width,height}};
      this.until=now+100;
    }
    return this.frame;
  }
  visible(el:Element){
    if(!this.visibility.has(el))this.visibility.set(el,getComputedStyle(el).visibility==='visible');
    return this.visibility.get(el);
  }
  box(el:Element,bounds:Box){
    let r=this.boxes.get(el);
    if(!r){
      const {left,top,width,height}=el.getBoundingClientRect();
      r={left:left-bounds.left,top:top-bounds.top,width,height};
      this.boxes.set(el,r);
    }
    return r;
  }
}
export function aimTarget(panel:HTMLElement,x:number,y:number,items?:ReturnType<typeof controls>,grid?:QuickBoxes,
  bounds:Box=panel.getBoundingClientRect()){
  const clipState=clips.get(panel);
  const t=clipState?.animation.effect?.getComputedTiming().progress;
  const inset=clipState&&t!=null?clipState.start+(clipState.end-clipState.start)*t:0;
  const box=inset?{left:bounds.left,width:bounds.width,top:bounds.top+inset,height:bounds.height-2*inset}:bounds;
  if(panel.inert||!inside(box,x,y,edge))return;
  const weight=proximity(box,x,y);
  if(!weight)return;
  const targets=items??controls(panel);
  let available=false;
  const scroll=panel.querySelector?.('.rp-scroll');
  if(grid){
    x-=bounds.left;y-=bounds.top;
  }
  const clip=scroll&&(grid?grid.box(scroll,bounds):scroll.getBoundingClientRect());
  for(const element of targets){
    if(available&&weight<1)break;
    const button=element.closest?.('.rp-toggle')??element;
    const rect=grid?grid.box(button,bounds):button.getBoundingClientRect();
    const clipped=scroll?.contains(element)?clip:undefined;
    if(clipped&&(rect.top+rect.height<=clipped.top||rect.top>=clipped.top+clipped.height))continue;
    if(!rect.width||!rect.height)continue;
    const hit=weight===1&&inside(rect,x,y)&&(!clipped||inside(clipped,x,y));
    if(available&&!hit)continue;
    if(grid?!grid.visible(element):getComputedStyle(element).visibility!=='visible')continue;
    available=true;
    if(hit){
      // Keep hit testing on the real control. Only pull the light within
      // a button, never across a gap or along a continuous slider.
      const dx=rect.left+rect.width/2-x,dy=rect.top+rect.height/2-y;
      const pull=element.matches('button')&&!element.matches('.sc-fixture-hint')
        ?Math.exp(-(dx*dx+dy*dy)/400):0;
      return {element,weight,fraction:aimFraction(rect,x),dx:dx*pull*.42,dy:dy*pull*.42,pull};
    }
  }
  return available?{element:null,weight,fraction:0,dx:0,dy:0,pull:0}:undefined;
}

export function bindSpatialAim(shell:HTMLElement,stage:HTMLElement,
  surface:(confirm:boolean)=>HTMLElement|undefined,
  release:()=>void,toggle:()=>void,suspend=release){
  const dot=document.createElement('span');
  dot.className='sc-aim';
  dot.setAttribute('aria-hidden','true');
  shell.appendChild(dot);
  let hover:HTMLElement|null=null,pressed:HTMLElement|null=null,pointer=-1;
  let next=0,lastX=-1,lastY=-1,lastPresence=-1;
  let speed=1,goal=1,changedAt=0;
  // Time-based gain is sampled by mouse packets without reading the DOM.
  function gain(now:number){
    if(speed===goal)return goal;
    const ms=Math.max(0,now-changedAt);
    return ms>=240?goal:goal+(speed-goal)*Math.exp(-ms/(goal<speed?40:48));
  }
  function slowTo(value:number,now:number){
    if(goal===value)return;
    speed=gain(now);
    goal=value;
    changedAt=now;
  }
  const grid=new QuickBoxes();
  const resetGrid=()=>grid.reset();
  let settleAt=0;
  let observed:HTMLElement|undefined,items:ReturnType<typeof controls>|undefined;
  const observer=typeof MutationObserver==='undefined'?undefined:
    new MutationObserver(records=>{
      items=undefined;resetGrid();
      if(records.some(record=>record.attributeName==='data-page'))settleAt=performance.now()+420;
    });
  function observe(panel?:HTMLElement){
    if(panel===observed)return;
    observer?.disconnect();
    observed=panel;
    settleAt=performance.now()+420;
    resetGrid();
    items=undefined;
    if(panel)observer?.observe(panel,{childList:true,subtree:true,characterData:true,attributes:true,
      attributeFilter:['data-page','hidden','class','open','disabled','type','role','data-center','data-aim-action','data-cursor','data-aim-tools']});
  }
  let hold:Hold|undefined;
  function cancel(send=false){
    const pending=hold;
    hold=undefined;
    if(pressed){
      delete dot.dataset.pressed;
      delete pressed.dataset.aimPress;
    }
    pressed=null;pointer=-1;
    pending?.finish(send);
  }
  function show(element:HTMLElement|null,visible:boolean,fraction=0){
    const label=element&&values.get(element)?.preview(fraction);
    if(label){
      if(dot.dataset.preview!==label)dot.dataset.preview=label;
    }else if(dot.dataset.preview)delete dot.dataset.preview;
    if(hover!==element){
      hover?.removeAttribute('data-aimed');
      hover=element;
      if(hover)hover.dataset.aimed='true';
    }
    const state=visible?element?'target':'panel':'hidden';
    if(dot.dataset.aim!==state)dot.dataset.aim=state;
  }
  function clear(){
    observe();
    cancel();
    next=0;
    speed=goal=1;
    show(null,false);
  }
  function update(now:number,confirm=false,dx=0,dy=0){
    const panel=shell.dataset.freeLook&&surface(confirm);
    observe(panel&&shell.dataset.panel?panel:undefined);
    if(!panel){
      cancel();
      slowTo(1,now);
      show(null,false);
      return;
    }
    // The sheet moves with the camera. Keep hit feedback on the same
    // frame as the projected buttons, including on high-refresh displays.
    if(!confirm&&!shell.dataset.panel&&now<next)return;
    next=now+16;
    if(confirm){items=undefined;resetGrid()}
    if(observer&&observed&&!items)items=controls(panel);
    const cached=!confirm&&!pressed&&observer&&observed&&panel.dataset?.page==='quick'&&
      now>settleAt&&!clips.has(panel)?grid.snapshot(stage,panel,now):undefined;
    const rect=cached?.stage??stage.getBoundingClientRect();
    const cx=rect.left+rect.width/2,cy=rect.top+rect.height/2;
    const hit=aimTarget(panel,cx-dx,cy-dy,items,cached?grid:undefined,cached?.panel);
    // sceneAnchors writes exactly this translation after our read. Carry
    // it forward so the next frame doesn't have to flush the style change.
    if(cached){cached.panel.left+=dx;cached.panel.top+=dy}
    else if(pressed)resetGrid();
    const slider=hit?.element?.matches('input[type=range],.sc-track');
    const weight=hit?.weight??0;
    slowTo(!hit ? 1 : slider ? .54 : 1-.32*weight-.14*hit.pull,now);
    if(hit){
      const opacity=Math.round(72*weight)/100;
      if(lastPresence!==opacity){
        lastPresence=opacity;
        dot.style.setProperty('--aim-presence',String(opacity));
      }
    }
    const x=cx+(hit?.dx??0),y=cy+(hit?.dy??0);
    if(pressed&&hit?.element!==pressed)cancel();
    if(hit&&(x!==lastX||y!==lastY)){
      lastX=x;lastY=y;
      dot.style.transform='translate('+x+'px,'+y+'px)';
    }
    show(hit?.element??null,!!hit,hit?.fraction);
    return hit;
  }
  function down(event:PointerEvent){
    if(!shell.dataset.freeLook||event.pointerType!=='mouse'||!event.isPrimary)return;
    if(event.button===2){
      event.preventDefault();event.stopPropagation();
      cancel();toggle();return;
    }
    if(event.button!==0)return;
    const hit=update(performance.now(),true);
    if(!hit?.element){cancel();return}
    cancel();
    dot.dataset.pressed='true';
    pressed=hit.element;pointer=event.pointerId;
    pressed.dataset.aimPress='true';
    hold=holds.get(pressed);
    hold?.start();
    event.preventDefault();event.stopPropagation();
  }
  function up(event:PointerEvent){
    if(!pressed||event.pointerId!==pointer||event.button!==0)return;
    const element=pressed;
    const holding=!!hold;
    event.preventDefault();event.stopPropagation();
    const hit=update(performance.now(),true);
    const valid=element===hit?.element&&element.isConnected;
    cancel(valid);
    if(!valid||holding)return;
    if(element.matches('input[type=range],.sc-track'))values.get(element)?.commit(hit.fraction);
    else if(element.matches('input[type=text],textarea')||element.matches('input:not([type]),input[type=search],input[type=password],input[type=url],input[type=number]')){
      suspend();
      element.focus({preventScroll:true});
    }
    else if(element.matches('select')){
      suspend();
      element.addEventListener('change',()=>element.blur(),{once:true});
      element.focus({preventScroll:true});
      try{(element as HTMLSelectElement).showPicker?.()}catch{/* Native picker requires browser activation. */}
    }
    else{
      if(element.matches('.sc-fixture-hint'))release();
      else if(element.matches('[data-cursor],input[type=file]'))suspend();
      element.click();
    }
  }
  function scrollSheet(e:WheelEvent){
    if(!shell.dataset.freeLook||!shell.dataset.panel||e.ctrlKey||!e.deltaY)return;
    const panel=surface(true);
    const log=panel?.querySelector<HTMLElement>('[data-chat-log]');
    const rect=stage.getBoundingClientRect();
    const body=log&&inside(log.getBoundingClientRect(),rect.left+rect.width/2,rect.top+rect.height/2)&&
      (e.deltaY<0?log.scrollTop>0:log.scrollTop+log.clientHeight<log.scrollHeight-1)
      ?log:panel?.querySelector<HTMLElement>('.rp-scroll');
    if(!body||body.scrollHeight<=body.clientHeight)return;
    e.preventDefault();e.stopPropagation();
    cancel();
    body.scrollTop+=e.deltaY*(e.deltaMode===1?18:e.deltaMode===2?body.clientHeight:1);
  }
  const events=new AbortController();
  const capture={signal:events.signal,capture:true};
  shell.addEventListener('scroll',resetGrid,capture);
  window.addEventListener('resize',resetGrid,capture);
  shell.addEventListener('wheel',scrollSheet,{...capture,passive:false});
  shell.addEventListener('pointerdown',down,capture);
  shell.addEventListener('pointerup',up,capture);
  window.addEventListener('pointercancel',clear,capture);
  window.addEventListener('blur',clear,capture);
  shell.addEventListener('syncstage-unlock',clear,capture);
  return {update,gain,clear,dispose(){events.abort();clear();dot.remove()}};
}
