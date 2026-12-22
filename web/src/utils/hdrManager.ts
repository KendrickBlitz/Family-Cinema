// Display ownership belongs to the room, independent of the presentation
// device. Replacing a movie or rebuilding WebGPU must not release a monitor.
export type ViewerHdrInfo={
  state:'idle'|'active'|'owned'|'manual'|'busy'|'unavailable'|'failed';
  device:string;enabled:boolean;supported:boolean;owned:boolean;
};
export type HdrAction='acquire'|'release'|'status';
export type ManagementState=ViewerHdrInfo['state']|'starting'|'restoring'|'restored'|'waiting';
type Notify=(state:ManagementState)=>void;
type Bridge=(action:HdrAction)=>Promise<ViewerHdrInfo>;

// Share the short-lived display transition with the entry veil and the lobby.
// Never wait for a source, or hold up release, playback, input or networking.
type DisplayStep='idle'|'switching'|'settling'|'restoring';
class DisplayTransition {
  private owner?:HdrRoom;
  private step:DisplayStep='idle';
  private timer?:ReturnType<typeof setTimeout>;
  private frames=0;
  private listeners=new Set<()=>void>();
  snapshot=()=>this.step;
  subscribe=(listener:()=>void)=>{
    this.listeners.add(listener);
    return ()=>{this.listeners.delete(listener)};
  };
  private update(step:DisplayStep){
    if(step===this.step)return;
    this.step=step;
    for(const listener of this.listeners)listener();
  }
  start(room:HdrRoom,step:'switching'|'restoring'){
    clearTimeout(this.timer);
    this.owner=room;
    this.frames=0;
    this.timer=setTimeout(()=>this.end(room),1800);
    this.update(step);
  }
  acquired(room:HdrRoom){
    if(this.owner===room&&this.step==='switching')this.update('settling');
  }
  presented(room:HdrRoom){
    if(this.owner===room&&this.step==='settling'&&++this.frames>=2)this.end(room);
  }
  end(room:HdrRoom){
    if(this.owner!==room)return;
    clearTimeout(this.timer);
    this.owner=undefined;
    this.update('idle');
  }
  canWake(frames:number,elapsed:number){
    // Keep the existing cold-start minimum. A late/stalled first HDR frame
    // can only extend it by 520ms. A previous room restoring never gates entry.
    return frames>=4&&elapsed>=180&&
      (elapsed>=700||this.step==='idle'||this.step==='restoring');
  }
  // Capture only the display switch still pending at the instant of waking.
  // Freeze the accumulated delay on readiness, then taper to zero by the
  // original deadline instead of jumping directly to the normal curve.
  wakeRamp(){
    if(this.step!=='switching'&&this.step!=='settling')return undefined;
    const owner=this.owner;
    let delay=0, tracking=true;
    return (progress:number)=>{
      if(tracking){
        tracking=this.owner===owner&&(this.step==='switching'||this.step==='settling');
        if(tracking)delay=Math.min(progress,0.36);
      }
      return progress-0.8*delay*(1-progress);
    };
  }
}
export const hdrTransition=new DisplayTransition();

// A second room can mount while the first room's asynchronous restore is
// still running. Keep all commands in order, including a late acquire.
let tail=Promise.resolve();
export class HdrRoom {
  private bridge:Bridge;
  private notify:Notify;
  private refresh:()=>void;
  private enabled=false;
  private demanded=false;
  private requested=false;
  private closed=false;
  private generation=0;
  private device='';
  private standby?:ReturnType<typeof setTimeout>;
  private pending='';
  private on?:boolean;
  private owned=false;
  private override=false;
  private timer?:ReturnType<typeof setTimeout>;
  constructor(bridge:Bridge,notify:Notify,refresh:()=>void){
    this.bridge=bridge;this.notify=notify;this.refresh=refresh;
  }
  setEnabled(next:boolean){
    if(this.closed||next===this.enabled)return;
    this.enabled=next;
    if(!next)this.stop();
    else this.notify('waiting');
  }
  // First verified playback starts management. Keep the lease when pausing,
  // hiding the window, seeking, changing sources or lowering GPU load.
  // Release only after a continuous return to ordinary video. Pausing a
  // movie, transient format probes and short source switches do not flash the desktop.
  ordinary(){
    if(!this.demanded || this.standby || this.closed || this.override)return;
    this.standby=setTimeout(()=>{
      this.standby=undefined;
      if(!this.enabled||!this.demanded||this.closed||this.override)return;
      this.stop();
    },6000);
  }
  demand(){
    if(this.standby){clearTimeout(this.standby);this.standby=undefined}
    if(!this.enabled||this.closed||this.demanded)return;
    this.demanded=true;
    this.begin();
  }
  presented(){hdrTransition.presented(this)}
  private begin(){
    if(this.override||!this.device||!this.demanded||this.requested)return;
    this.requested=true;
    this.notify('starting');
    this.enqueue('acquire');
  }
  display(id:string,active:boolean){
    if(this.closed||!id)return;
    if(!this.requested){
      this.device=id;this.on=active;
      this.begin();return;
    }
    if(id!==this.device){
      if(this.pending===id)return;
      clearTimeout(this.timer);
      this.pending=id;
      this.timer=setTimeout(()=>{
        if(this.closed||!this.requested||this.pending!==id)return;
        this.pending='';this.device=id;this.on=active;
        // The native side checks the current window again, and restores
        // the previous target before taking the new one.
        if(!this.override)this.enqueue('acquire');
      },650);
      return;
    }
    clearTimeout(this.timer);this.pending='';
    if(this.on!==active){
      this.on=active;
      if(!this.override)this.enqueue('status');
    }
  }
  private enqueue(action:HdrAction){
    const generation=this.generation;
    tail=tail.then(async()=>{
      if(action!=='release'&&(generation!==this.generation||this.closed||this.override))return;
      if(action==='acquire'&&this.on===false)hdrTransition.start(this,'switching');
      if(action==='release'&&this.owned)hdrTransition.start(this,'restoring');
      const result=await this.bridge(action);
      // A late acquire still needs restoring after the room has unmounted.
      this.owned=result.owned&&result.state==='owned';
      if(action==='release'||!this.owned||!result.enabled)hdrTransition.end(this);
      else if(action==='acquire')hdrTransition.acquired(this);
      if(this.closed||generation!==this.generation)return;
      if(action==='release'){
        this.notify(result.owned||result.state==='failed'?'failed':
          result.state==='manual'?'manual':this.enabled?'waiting':'restored');
        this.refresh();return;
      }
      if(result.device)this.device=result.device;
      this.on=result.enabled;
      if(result.state==='manual'||(action==='status'&&!result.enabled&&result.state==='idle')){
        this.override=true;this.notify('manual');
      }else this.notify(result.state);
      if(action==='acquire')this.refresh();
    }).catch(()=>{
      hdrTransition.end(this);
      if(!this.closed&&this.generation===generation)this.notify('failed');
    });
    return tail;
  }
  private stop(){
    hdrTransition.end(this);
    this.generation++;
    clearTimeout(this.timer);this.pending='';
    clearTimeout(this.standby);this.standby=undefined;
    this.demanded=this.override=false;
    if(this.requested){
      this.requested=false;
      this.notify('restoring');
      this.enqueue('release');
    }else this.notify('idle');
  }
  close(){
    if(!this.closed){this.stop();this.closed=true;this.notify('idle')}
    return tail;
  }
}
