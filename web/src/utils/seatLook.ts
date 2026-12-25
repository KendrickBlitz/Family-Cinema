export const lookResponses=['直接','均衡','柔和'] as const;
export type LookResponse=typeof lookResponses[number];
const responseKey='syncstage_look_response';
export function readLookResponse():LookResponse{
  try{
    const saved=localStorage.getItem(responseKey);
    return lookResponses.find(mode=>mode===saved)??'柔和';
  }catch{return '柔和'}
}
export function saveLookResponse(mode:LookResponse){
  try{localStorage.setItem(responseKey,mode)}catch{/* Keep this session's choice. */}
}

const sensitivityKey='syncstage_look_sensitivity';
export function sensitivity(value:number){
  return Number.isFinite(value)?Math.max(25,Math.min(200,Math.round(value/5)*5)):100;
}
export function readSensitivity(){
  try{return sensitivity(Number(localStorage.getItem(sensitivityKey)?.trim()||100))}catch{return 100}
}
export function saveSensitivity(value:number){
  try{localStorage.setItem(sensitivityKey,String(sensitivity(value)))}catch{/* Session only. */}
}

const inertiaKey='syncstage_look_inertia';
export const defaultInertia=50;
function inertiaLevel(value:number){
  return Number.isFinite(value)?Math.max(0,Math.min(100,Math.round(value/5)*5)):defaultInertia;
}
export function readInertia(){
  try{return inertiaLevel(Number(localStorage.getItem(inertiaKey)?.trim()||defaultInertia))}catch{return defaultInertia}
}
export function saveInertia(value:number){
  try{localStorage.setItem(inertiaKey,String(inertiaLevel(value)))}catch{/* Session only. */}
}

// Wait briefly for the opposite single-count correction on each axis.
// A sustained pan passes through; a lone intentional step is never discarded.
class FineAxis {
  pending=0;
  private at=-Infinity;
  private direction=0;
  push(delta:number,now:number){
    if(!Number.isFinite(delta)||!delta)return;
    // Slow pans often straddle 32 ms between counts. Don't repeatedly
    // re-arm the jitter guard during one such movement.
    const continuous=this.direction===Math.sign(delta)&&now-this.at<=90;
    this.pending+=delta;
    this.direction=this.pending?Math.sign(delta):0;
    this.at=now;
    if(continuous||Math.abs(this.pending)>1||Math.abs(delta)>1)return this.take();
  }
  take(){
    const result=this.pending;
    this.pending=0;
    return result;
  }
  due(now:number){return this.pending&&now-this.at>=14?this.take():0}
  clear(){this.pending=this.direction=0;this.at=-Infinity}
}

export class SteadyMouse {
  private x=new FineAxis();
  private y=new FineAxis();
  private emit:(dx:number,dy:number)=>void;
  constructor(emit:(dx:number,dy:number)=>void){this.emit=emit}
  get pending(){return !!(this.x.pending||this.y.pending)}
  push(dx:number,dy:number,now:number){
    this.flush(now);
    const x=this.x.push(dx,now)??0,y=this.y.push(dy,now)??0;
    if(x||y)this.emit(x,y);
  }
  flush(now:number){
    const dx=this.x.due(now),dy=this.y.due(now);
    if(dx||dy)this.emit(dx,dy);
  }
  clear(){this.x.clear();this.y.clear()}
}

export interface SeatLook {
  sensitivity?:number;
  inertia?:number;
  response?:LookResponse;
  enabled:boolean;
  ready:boolean;
  blocked:boolean;
  voiceKey?:string;
}

type LookAngles={yaw:number;pitch:number};

const wrap=(angle:number)=>angle-Math.floor((angle+Math.PI)/(2*Math.PI))*2*Math.PI;

// Three cascaded first-order stages. Each value is the remaining angle
// from that stage to the target. Their exact step is independent of FPS.
class SoftAxis {
  gap=0;
  private middle=0;
  private first=0;
  advance(t:number,decay:number){
    this.gap=(this.gap+t*(this.middle+.5*t*this.first))*decay;
    this.middle=(this.middle+t*this.first)*decay;
    this.first*=decay;
  }
  move(delta:number,ratio:number){
    // Preserve the displayed position, speed and acceleration when the
    // time constant changes. Order the stages on reversal to avoid overshoot.
    const speed=(this.gap-this.middle)*ratio;
    const acceleration=(2*this.middle-this.gap-this.first)*ratio*ratio;
    this.gap+=delta;
    this.middle=betweenZeroAnd(this.gap-speed,this.gap);
    this.first=betweenZeroAnd(this.gap-2*speed-acceleration,this.middle);
  }
  clear(){this.gap=this.middle=this.first=0}
}

function betweenZeroAnd(value:number,end:number){
  return end<0?Math.max(end,Math.min(0,value)):Math.min(end,Math.max(0,value));
}

export class SeatMotion {
  yaw=0;
  pitch=0;
  private horizontal=new SoftAxis();
  private vertical=new SoftAxis();
  private targetYaw=0;
  private targetPitch=0;
  private tau=15;
  private lastStep=0;
  private lastInput=-Infinity;
  private pending=false;

  private advance(now:number){
    const elapsed=now-this.lastStep;
    if(elapsed<=0)return;
    this.lastStep=now;
    const t=elapsed/this.tau,decay=Math.exp(-t);
    this.horizontal.advance(t,decay);
    this.vertical.advance(t,decay);
  }

  input(now:number,target:LookAngles,inertia=defaultInertia){
    if(this.pending)this.advance(now);
    else this.lastStep=now;
    const dx=wrap(target.yaw-this.targetYaw),dy=target.pitch-this.targetPitch;
    // Blend isolated counts for longer than rapid turns. Both axes share
    // the same time constant so a straight diagonal stays straight.
    const x=this.horizontal.gap+dx,y=this.vertical.gap+dy;
    const squared=x*x+y*y;
    const tau=4.5+inertiaLevel(inertia)*(.12/Math.sqrt(1+squared/(.13*.13))+.14/(1+squared/(.012*.012)));
    const ratio=tau/this.tau;
    this.horizontal.move(dx,ratio);
    this.vertical.move(dy,ratio);
    this.tau=tau;
    this.targetYaw=target.yaw;
    this.targetPitch=target.pitch;
    this.pending=true;
    this.lastInput=now;
  }

  private settle(target:LookAngles){
    this.yaw=this.targetYaw=target.yaw;
    this.pitch=this.targetPitch=target.pitch;
    this.horizontal.clear();
    this.vertical.clear();
    this.pending=false;
  }

  reset(target:LookAngles){
    this.settle(target);
    this.lastInput=-Infinity;
  }

  // On unlock leave the picture exactly where the user clicked.
  stop(target:LookAngles){
    if(this.pending){
      target.yaw=this.yaw;
      target.pitch=this.pitch;
    }
    this.reset(target);
  }

  active(now:number){
    return this.pending||now-this.lastInput<48;
  }

  sample(target:LookAngles,now:number,dt:number,response:LookResponse){
    if(!this.pending||response==='直接'||(response==='均衡'&&(now-this.lastInput>=24||dt>=.032))){
      this.settle(target);
    }else if(response==='均衡'){
      // Original short response, retained for the previous feel.
      const alpha=1-Math.exp(-dt/.006);
      this.yaw=wrap(this.yaw+wrap(target.yaw-this.yaw)*alpha);
      this.pitch+=(target.pitch-this.pitch)*alpha;
    }else{
      this.advance(now);
      if(Math.max(Math.abs(this.horizontal.gap),Math.abs(this.vertical.gap))<.00001){
        this.settle(target);
      }else{
        this.yaw=wrap(target.yaw-this.horizontal.gap);
        this.pitch=target.pitch-this.vertical.gap;
      }
    }
    return this;
  }
}

// Keep sharing a bounded pose. Spread the last part of the turn over the
// side and rear views, holding the previous shoulder across the ±π seam.
const rear=Math.PI*11/12;
export function headYaw(yaw:number,previous=0){
  const angle=Math.abs(yaw);
  if(angle>=rear)return Math.sign(previous||yaw)*1.3;
  if(angle<=.7)return yaw;
  const t=(angle-.7)/(rear-.7);
  return Math.sign(yaw)*(.7+.6*t*(1.62-.62*t));
}

// Combined neck and upper body rotation. Camera yaw itself stays unrestricted.
export function seatedTurn(pose:number){
  const angle=Math.min(1.3,Math.abs(pose));
  return Math.sign(pose)*(angle<=.7?angle:.7+(angle-.7)*(1.42/.6));
}

export function rotateSeat(look:{yaw:number;pitch:number},dx:number,dy:number,speed=1,continuous=false){
  if(!Number.isFinite(dx)||!Number.isFinite(dy))return false;
  const next=look.yaw-dx*.0045*speed;
  const yaw=continuous?wrap(next)
    :Math.max(-1.3,Math.min(1.3,next));
  const pitch=Math.max(continuous?-1.32:-.55,Math.min(.6,look.pitch-dy*.004*speed));
  if(yaw===look.yaw&&pitch===look.pitch)return false;
  look.yaw=yaw;
  look.pitch=pitch;
  return true;
}

export function aimPage(page?:string){
  return page==='media'||page==='picture'||page==='quick'||page==='views'||page==='mix'||page==='share'||page==='seats'||
    page==='chat'||page==='sfx'||page==='voice'||page==='room'||page==='members'||page==='knocks'||page==='advanced';
}

const overlays='dialog[open],[data-room-modal],.rp-pop,.sc-member-anchor:not([hidden])';
const inputs='input,textarea,select,[contenteditable=true]';

// The desktop bridge is optional. Old players and browsers keep Pointer Lock
// or movement within the canvas. Never consume two delta sources at once.
export function bindSeatLook(canvas:HTMLCanvasElement,shell:HTMLElement,options:()=>SeatLook|undefined,
  rotate:(dx:number,dy:number)=>void,notify:(text:string)=>void,center:()=>void){
  let entered=false,active=false,pending=false,disposed=false;
  const desktop=window.syncstageDesktop;
  let session:string|undefined;
  let heartbeat=0;
  let timeout=0,windowOnly=false;
  let lastX:number|undefined,lastY=0;
  const owns=()=>document.pointerLockElement===canvas;
  const hasKey=()=>options()?.voiceKey!=='KeyG';
  const resume=()=>hasKey()?'按 G 或点击银幕环视':'点击银幕环视';
  function hint(text:string){
    window.clearTimeout(timeout);
    notify(text);
    timeout=window.setTimeout(()=>notify(''),3800);
  }
  // Only an explicit action from a live gaze session can resume it. Keep
  // its world anchor while the dialog owns focus, including nested dialogs.
  let restoring=false,pickerAway=false,checkTimer=0;
  const restoreGuard=new MutationObserver(scheduleReturn);
  function forgetReturn(){
    restoring=false;
    pickerAway=false;
    delete shell.dataset.lookReturn;
    restoreGuard.disconnect();
    window.clearTimeout(checkTimer);
    checkTimer=0;
  }
  function scheduleReturn(){
    if(!restoring||checkTimer||active||pending)return;
    checkTimer=window.setTimeout(()=>{
      checkTimer=0;
      if(!restoring)return;
      if(pickerAway&&(document.hidden||!document.hasFocus()))return;
      const o=options();
      if(disposed||!o?.ready||!o.enabled||document.hidden||!document.hasFocus()||
        (shell.dataset.panel&&!aimPage(shell.dataset.panel))){forgetReturn();return}
      if(available())request();
    },16);
  }
  function suspend(){
    if(!active)return;
    release();
    restoring=true;
    shell.dataset.lookReturn='true';
    restoreGuard.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['open','data-room-modal']});
    scheduleReturn();
  }
  function available(){
    const o=options();
    return !disposed&&o?.enabled&&o.ready&&!o.blocked&&!document.hidden&&document.hasFocus()&&
      (!shell.dataset.panel||(active||restoring)&&aimPage(shell.dataset.panel))&&!document.querySelector(overlays)&&!document.activeElement?.closest(inputs);
  }
  function release(){
    forgetReturn();
    pending=false;
    if(session){
      const id=session;
      session=undefined;
      window.clearInterval(heartbeat);
      void desktop?.seatMouse?.('stop',id).catch(()=>{});
    }
    if(owns())document.exitPointerLock();
    if(!active)return;
    guard.disconnect();
    active=false;
    delete shell.dataset.freeLook;
    delete shell.dataset.cinemaIdle;
    shell.dispatchEvent(new Event('syncstage-unlock'));
    if(!disposed){
      if(available())hint(resume());
      else notify('');
    }
  }
  const guard=new MutationObserver(()=>{
    if(!available())release();
  });
  function start(){
    if(!pending||!available()){release();return}
    pending=false;
    if(restoring)forgetReturn();
    active=true;
    lastX=undefined;
    shell.dataset.freeLook=session?'native':owns()?'locked':'window';
    guard.observe(document.body,{attributes:true,attributeFilter:['open','data-room-modal'],childList:true,subtree:true});
    const centerTip=options()?.voiceKey==='Home'?'':' · Home 回正';
    hint('右键控制中心'+centerTip+(hasKey()?' · G 或 Esc 显示光标':' · Esc 显示光标'));
  }
  function changed(){
    if(session)return;
    if(owns())start();
    else if(active)release();
  }
  function failed(reason?:unknown){
    if(!pending||session)return;
    if(reason instanceof DOMException&&reason.name==='WrongDocumentError')windowOnly=true;
    start();
  }
  function request(){
    if(active||pending||document.pointerLockElement||!available())return;
    pending=true;
    if(desktop?.seatMouse&&desktop.onSeatMouse){
      const id=session=crypto.randomUUID();
      const fallback=()=>{
        if(session!==id)return;
        session=undefined;
        if(pending&&available())requestBrowser();
        else release();
      };
      void desktop.seatMouse('start',id).then(ok=>{
        if(session!==id)return;
        if(!ok){fallback();return}
        start();
        if(!active)return;
        heartbeat=window.setInterval(()=>{
          if(!available()){release();return}
          void desktop.seatMouse?.('renew',id).then(alive=>{
            if(session===id&&!alive)release();
          },()=>{if(session===id)release()});
        },500);
      },fallback);
      return;
    }
    requestBrowser();
  }
  const unsubscribe=desktop?.onSeatMouse?.(event=>{
    if(!session||event.session!==session)return;
    if(event.closed){release();return}
    if(active&&event.dx!==undefined&&event.dy!==undefined)rotate(event.dx,event.dy);
  });
  function requestBrowser(){
    if(windowOnly||!canvas.requestPointerLock){start();return}
    try{
      canvas.requestPointerLock()?.catch(failed);
    }catch(error){failed(error)}
  }
  function refresh(){
    const o=options();
    if(!o?.ready||(restoring&&!o.enabled))return release();
    if(restoring){scheduleReturn();return}
    if(!entered){
      entered=true;
      if(o.enabled&&available())request();
    }else if((pending||active)&&!available())release();
  }
  function move(e:MouseEvent){
    if(!active||session)return;
    if(owns()){rotate(e.movementX,e.movementY);return}
    // Ignore the initial delta from before entry and use CSS pixels at any DPI.
    if(lastX!==undefined)rotate(e.clientX-lastX,e.clientY-lastY);
    lastX=e.clientX;
    lastY=e.clientY;
  }
  function key(e:KeyboardEvent){
    if(e.repeat||e.isComposing||e.defaultPrevented)return;
    if(restoring&&e.key==='Escape'&&document.activeElement?.closest('.rp-sheet')&&!document.querySelector(overlays)){
      e.preventDefault();
      (document.activeElement as HTMLElement).blur();
      return;
    }
    if((active||pending)&&(e.key==='Escape'||e.key==='Tab')){
      release();
      return;
    }
    if(active&&e.code==='Home'&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&!e.shiftKey&&options()?.voiceKey!=='Home'){
      e.preventDefault();
      center();
      return;
    }
    if(e.code!=='KeyG'||!hasKey()||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey)return;
    const focused=document.activeElement;
    if(focused?.matches?.('.sc-arm-panel input[type=range]'))(focused as HTMLElement).blur();
    if(restoring||!available())return;
    e.preventDefault();
    if(active||pending)release();
    else request();
  }
  function blur(){
    // Only an explicit handoff to a system picker may outlive window blur.
    if(restoring&&(pickerAway||document.querySelector('[data-room-modal="picker"]'))){
      pickerAway=true;
      return;
    }
    release();
  }
  function focus(){
    if(restoring&&pickerAway&&!document.hidden&&document.hasFocus()){
      pickerAway=false;
      scheduleReturn();
    }
    if((active||pending)&&!available())release();
  }
  const events=new AbortController();
  const signal=events.signal;
  document.addEventListener('pointerlockchange',changed,{signal});
  document.addEventListener('pointerlockerror',failed,{signal});
  document.addEventListener('keydown',key,{signal});
  document.addEventListener('focusin',focus,{signal});
  document.addEventListener('focusout',scheduleReturn,{signal});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)blur();else focus()},{signal});
  window.addEventListener('blur',blur,{signal});
  window.addEventListener('focus',focus,{signal});
  window.addEventListener('pagehide',release,{signal});
  canvas.addEventListener('mousemove',move,{signal});
  canvas.addEventListener('mouseleave',()=>{if(active&&!session&&!owns())release()},{signal});
  return {request,refresh,release,suspend,dispose(){
    disposed=true;
    events.abort();
    unsubscribe?.();
    guard.disconnect();
    window.clearTimeout(timeout);
    release();
    delete shell.dataset.freeLook;
  }};
}
