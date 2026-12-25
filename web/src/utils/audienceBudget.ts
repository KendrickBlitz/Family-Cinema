import type {FanAvatar} from '../types';

// Room snapshots can recreate the same values during a seat or voice update.
export function sameLook(a:FanAvatar|undefined,b:FanAvatar){
  if(a===b)return true;
  if(!a)return false;
  for(const key in a)if(a[key as keyof FanAvatar]!==b[key as keyof FanAvatar])return false;
  for(const key in b)if(a[key as keyof FanAvatar]!==b[key as keyof FanAvatar])return false;
  return true;
}

// No queue of member snapshots. Revisit the first deferred slot next frame
// using the live roster, so newer edits supersede pending ones and a departed
// user can never be recreated. Always let removals and local edits through.
export class AudienceBudget {
  private next=0;
  private remaining=0;
  private deadline=0;
  private pending=false;
  begin(count:number){
    const first=this.next<count?this.next:0;
    this.next=0;
    this.pending=false;
    this.remaining=2;
    this.deadline=0;
    return first;
  }
  allow(index:number,previous:FanAvatar|undefined,avatar:FanAvatar,priority:boolean,now:number){
    if(priority||previous&&(previous.art&&!avatar.art||previous.doodle&&!avatar.doodle))return true;
    if(this.remaining>0&&(!this.deadline||now<this.deadline)){
      if(!this.deadline)this.deadline=now+2;
      this.remaining-=avatar.art||avatar.doodle?2:1;
      return true;
    }
    if(!this.pending)this.next=index;
    this.pending=true;
    return false;
  }
}
