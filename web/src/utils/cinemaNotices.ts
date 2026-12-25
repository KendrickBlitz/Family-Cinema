export type NoticeKind='knock'|'message';
export type NoticePreferences={privateMode:boolean;bell:boolean};
export type NoticeOptions={
  preferences:NoticePreferences;change:(next:NoticePreferences)=>void;
  hideSocial:boolean;notices:CinemaNotices;
};
const key='syncstage_cinema_notices';
export function loadNoticePreferences():NoticePreferences{
  try{
    const stored=JSON.parse(localStorage.getItem(key)??'{}');
    return {privateMode:stored.privateMode===true,bell:stored.bell!==false};
  }catch{return {privateMode:false,bell:true}}
}
export function saveNoticePreferences(value:NoticePreferences){
  try{localStorage.setItem(key,JSON.stringify(value))}catch{/* Session only. */}
}

// One baseline per live socket. Full snapshots can replace one applicant
// with another without changing the number of people waiting.
export function knockChanges(){
  let previous:Set<string>|undefined;
  return (ids:string[])=>{
    const next=new Set(ids);
    const arrived=!!previous&&ids.some(id=>!previous!.has(id));
    previous=next;
    return arrived;
  };
}

type Notice={kind:NoticeKind;count:number;serial:number};
type Bell={play:()=>void;stop:()=>void};
export class CinemaNotices {
  private listeners=new Set<()=>void>();
  private value?:Notice;
  private timer?:ReturnType<typeof setTimeout>;
  private started=0;
  private last=0;
  private serial=0;
  private lastBell=-Infinity;
  private allowed=false;
  private sound=false;
  private focused=false;
  private gate=0;
  private readonly bell:Bell;
  private readonly now:()=>number;
  private readonly covered:()=>boolean;
  constructor(bell:Bell,now=()=>performance.now(),covered=()=>false){
    this.covered=covered;
    this.bell=bell;
    this.now=now;
  }
  subscribe=(fn:()=>void)=>{this.listeners.add(fn);return ()=>{this.listeners.delete(fn)}};
  snapshot=()=>this.value;
  // Native sync may finish after a privacy transition. Do not let that
  // result revive a notification when the user returns.
  ticket=()=>this.allowed&&this.focused&&!this.covered()?this.gate:undefined;
  private publish(value?:Notice){
    this.value=value;
    this.listeners.forEach(fn=>fn());
  }
  private dismiss(){
    clearTimeout(this.timer);
    if(this.value)this.publish();
  }
  configure(allowed:boolean,sound:boolean){
    if(this.allowed!==allowed)this.gate++;
    this.allowed=allowed;
    this.sound=sound;
    if(!allowed)this.dismiss();
    if(!allowed||!sound)this.bell.stop();
  }
  focus(focused:boolean){
    if(this.focused!==focused)this.gate++;
    this.focused=focused;
    if(!focused){this.dismiss();this.bell.stop()}
  }
  reset(){
    this.gate++;
    this.dismiss();
    this.bell.stop();
  }
  knocks(count:number,arrived:boolean){
    if(!count){
      if(this.value?.kind==='knock')this.dismiss();
      this.bell.stop();
    }else if(arrived)this.show('knock',count);
    else if(this.value?.kind==='knock'&&this.value.count!==count)this.publish({...this.value,count});
  }
  message(fresh:boolean,stillUnread:boolean,ticket?:number){
    if(!stillUnread){
      if(this.value?.kind==='message')this.dismiss();
    }else if(fresh&&ticket!==undefined&&ticket===this.ticket()&&this.value?.kind!=='knock'){
      this.show('message',0);
    }
  }
  private show(kind:NoticeKind,count:number){
    if(this.ticket()===undefined)return;
    const now=this.now();
    const merge=this.value?.kind===kind&&now-this.last<=3000;
    if(!merge){this.started=now;this.serial++}
    this.last=now;
    const duration=Math.min(kind==='knock'?4000:2500,this.started+6000-now);
    clearTimeout(this.timer);
    if(duration<=0){this.dismiss();return}
    this.timer=setTimeout(()=>this.dismiss(),duration);
    if(kind==='knock'&&this.sound&&now-this.lastBell>=10000){
      this.lastBell=now;
      this.bell.play();
    }
    if(!merge||count!==this.value?.count)this.publish({kind,count,serial:this.serial});
  }
}
