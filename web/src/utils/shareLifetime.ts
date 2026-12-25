// A capture can be cancelled while an audio worklet or the OS picker is
// still pending. Release late arrivals too, without touching the next share.
export class ShareLifetime {
  private releases:Array<()=>void>=[];
  closed=false;
  private release(fn:()=>void){
    try{fn()}catch{/* A disconnected device must not block the remaining cleanup. */}
  }
  own(fn:()=>void){
    if(this.closed)this.release(fn);
    else this.releases.push(fn);
  }
  check(){
    if(this.closed)throw new Error('投屏已结束');
  }
  close(){
    if(this.closed)return;
    this.closed=true;
    for(const release of this.releases.reverse())this.release(release);
    this.releases.length=0;
  }
}

// Only the route that installed a track may detach it.
export class AudioRoutes {
  private active=new Map<string,{direct:boolean;track:MediaStreamTrack}>();
  attach(id:string,direct:boolean,track:MediaStreamTrack){
    this.active.set(id,{direct,track});
  }
  remove(id:string,relayTrack?:MediaStreamTrack){
    const entry=this.active.get(id);
    if(!entry || (relayTrack ? entry.direct || entry.track!==relayTrack : !entry.direct))return false;
    this.active.delete(id);
    return true;
  }
}
