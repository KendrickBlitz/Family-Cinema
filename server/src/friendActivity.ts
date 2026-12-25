import {randomBytes} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {check} from './accountMail.js';

type Actor={id:string;sid:string;handle:string};
type Params=Record<string,unknown>;
export type InviteBinding={
  handle:string;
  joinKey:string;
  valid:()=>boolean;
  finish:()=>void;
};
type Stage={
  owner:Pick<Actor,'id'|'sid'>;
  code:string;
  ready:()=>boolean;
  bind:(socketId:string,binding:InviteBinding)=>(()=>void)|undefined;
};
type Invitation={
  ref:string;stage:string;from:string;to:string;targetHandle:string;until:number;wasFriend:boolean;
  ignored?:boolean;guest?:string;cancel?:()=>void;
};
const unavailable='邀请已失效，请联系房主重新邀请。';
const denied='暂时无法向这位用户发送邀请。';
const key=()=>randomBytes(16).toString('hex');
const sessionFilter=`s.expires>? AND s.seen>?-CASE WHEN t.sid IS NULL THEN 7 ELSE 90 END*86400000`;

// Presence is a short lease on an authenticated session. No room, device,
// media or last-seen fields are returned to the observer.
export class FriendActivity {
  private leases=new Map<string,number>();
  private stages=new Map<string,Stage>();
  private invites=new Map<string,Invitation>();
  private cooldown=new Map<string,number>();
  constructor(private db:DatabaseSync,private clock:()=>number=()=>Date.now()){}

  register(stage:Stage){
    const id=key();
    this.stages.set(id,stage);
    return id;
  }
  close(stage:string){
    this.stages.delete(stage);
    for(const i of this.invites.values())if(i.stage===stage)this.drop(i);
  }
  private drop(i:Invitation){
    this.invites.delete(i.ref);
    i.cancel?.();
  }
  private liveSession(id:string,sid:string){
    const now=this.clock();
    return !!this.db.prepare(`SELECT 1 FROM account_sessions s LEFT JOIN account_trust t ON s.id=t.sid
      WHERE s.id=? AND s.owner=? AND ${sessionFilter}`).get(sid,id,now,now);
  }
  private online(id:string){
    const now=this.clock();
    const peers=this.db.prepare(`SELECT a.handle,s.id sid FROM friend_relations f
      JOIN accounts a ON a.id=CASE WHEN f.lo=? THEN f.hi ELSE f.lo END
      JOIN account_sessions s ON s.owner=a.id LEFT JOIN account_trust t ON s.id=t.sid
      WHERE (f.lo=? OR f.hi=?) AND f.accepted IS NOT NULL AND ${sessionFilter}
      AND coalesce(json_extract(a.profile,'$.privacy.presence'),'friends')='friends'
      AND NOT EXISTS(SELECT 1 FROM friend_blocks WHERE (owner=a.id AND target=?) OR (owner=? AND target=a.id))`)
      .all(id,id,id,now,now,id,id);
    return [...new Set(peers.filter(row=>(this.leases.get(String(row.sid))??0)>now).map(row=>String(row.handle)))];
  }
  private permission(from:string,to:string){
    const [lo,hi]=from<to?[from,to]:[to,from];
    const row=this.db.prepare(`SELECT coalesce(json_extract(profile,'$.privacy.invites'),'friends') policy,
      EXISTS(SELECT 1 FROM friend_relations WHERE lo=? AND hi=? AND accepted IS NOT NULL) friend
      FROM accounts WHERE id=? AND NOT EXISTS(SELECT 1 FROM friend_blocks
        WHERE (owner=? AND target=?) OR (owner=? AND target=?))`).get(lo,hi,to,lo,hi,hi,lo);
    return row&&(row.policy==='anyone'||row.policy==='friends'&&row.friend)?{friend:!!row.friend}:undefined;
  }
  private valid(i:Invitation){
    const stage=this.stages.get(i.stage);
    if(!stage||this.invites.get(i.ref)!==i||i.until<=this.clock())return false;
    const access=this.permission(i.from,i.to);
    return !!access&&(!i.wasFriend||access.friend)&&this.liveSession(i.from,stage.owner.sid)
      &&(!i.guest||this.liveSession(i.to,i.guest));
  }
  // Run after changes to the relevant account, including a transient block
  // or privacy change, so restoring a preference cannot revive an invitation.
  changed(id:string){
    for(const i of this.invites.values()){
      if((i.from===id||i.to===id)&&!this.valid(i))this.drop(i);
    }
  }
  sweep(){
    const now=this.clock();
    for(const [sid,until] of this.leases)if(until<=now)this.leases.delete(sid);
    for(const [pair,until] of this.cooldown)if(until<=now)this.cooldown.delete(pair);
    for(const i of this.invites.values())if(i.until<=now||i.guest&&!this.valid(i))this.drop(i);
  }

  sync(me:Actor,p:Params){
    this.leases.set(me.sid,this.clock()+100000);
    this.changed(me.id);
    const all=[...this.invites.values()];
    const received=all.filter(i=>i.to===me.id&&!i.guest&&!i.ignored);
    if(p.op==='count')return {invitationCount:received.length};
    const summary=(i:Invitation)=>{
      const peer=this.db.prepare("SELECT handle,json_extract(profile,'$.nickname') nickname FROM accounts WHERE id=?").get(i.from)!;
      return {ref:i.ref,handle:peer.handle,nickname:peer.nickname,expires:i.until};
    };
    const stage=this.stages.get(String(p.stage));
    const owner=stage?.owner.id===me.id&&stage.owner.sid===me.sid;
    // Do not turn an invitation into a profile lookup for non-friends.
    const sent=owner?all.filter(i=>i.stage===p.stage).map(i=>({ref:i.ref,handle:i.targetHandle,expires:i.until})):[];
    return {online:this.online(me.id),received:received.map(summary),sent,serverTime:this.clock()};
  }

  inviter(me:Actor,p:Params){
    const i=typeof p.ref==='string'&&this.invites.get(p.ref);
    check(p.viewer===me.handle&&i&&i.to===me.id&&!i.guest&&!i.ignored&&this.valid(i),unavailable,409);
    return i.from;
  }

  call(me:Actor,p:Params){
    check(me.handle===p.viewer,'登录账号已切换，请刷新',409);
    const now=this.clock();
    this.changed(me.id);
    if(p.op==='invite'){
      check(typeof p.stage==='string','无效场次');
      const stage=this.stages.get(p.stage);
      check(stage&&stage.owner.id===me.id&&stage.owner.sid===me.sid&&stage.ready(),'仅当前在线房主可邀请。',403);
      check(typeof p.handle==='string'&&/^[a-zA-Z][a-zA-Z0-9_]{3,23}$/.test(p.handle.trim()),'请输入完整的影院 ID');
      const targetHandle=p.handle.trim().toLowerCase();
      const peer=this.db.prepare('SELECT id FROM accounts WHERE handle=?').get(targetHandle);
      const to=String(peer?.id);
      const allowed=peer&&to!==me.id&&this.permission(me.id,to);
      check(allowed,denied,403);
      const pair=me.id+':'+to;
      check((this.cooldown.get(pair)??0)<=now,'刚刚邀请过，请稍后再试。',429);
      const active=[...this.invites.values()];
      check(!active.some(i=>i.stage===p.stage&&i.to===to),'本场已发出邀请。',409);
      check(active.filter(i=>i.to===to).length<30&&active.length<3000,denied,429);
      const ref=key();
      this.invites.set(ref,{ref,stage:p.stage,from:me.id,to,targetHandle,until:now+300000,wasFriend:allowed.friend});
      this.cooldown.set(pair,now+60000);
      return {ok:true};
    }
    const i=typeof p.ref==='string'&&this.invites.get(p.ref);
    check(i&&this.valid(i),unavailable,409);
    const stage=this.stages.get(i.stage)!;
    if(p.op==='retract'){
      check(i.from===me.id&&stage.owner.sid===me.sid&&i.stage===p.stage,unavailable,409);
      this.drop(i);
      return {ok:true};
    }
    check(i.to===me.id&&!i.guest&&!i.ignored,unavailable,409);
    if(p.op==='ignore'){
      // No read/decline receipt. Keep the sender's outbox unchanged until expiry.
      i.ignored=true;
      return {ok:true};
    }
    check(stage.ready(),'房主正在重连，请稍后再试。',409);
    if(p.op==='prepareInvite')return {code:stage.code};
    check(p.op==='bindInvite'&&typeof p.socketId==='string'&&p.socketId.length<=64&&
      typeof p.joinKey==='string'&&/^B[A-Za-z0-9+/]{86}=$/.test(p.joinKey),'请重新敲门。');
    const cancel=stage.bind(p.socketId,{
      handle:me.handle,joinKey:p.joinKey,
      valid:()=>this.valid(i),
      finish:()=>{this.invites.delete(i.ref)}
    });
    check(cancel,unavailable,409);
    i.guest=me.sid;
    i.cancel=cancel;
    return {ok:true};
  }
}
