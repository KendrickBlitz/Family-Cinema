import {createHash,randomBytes} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {check} from './accountMail.js';
import {applyAvatar,createDefaultAvatar} from './roomStore.js';

const day=86400000;
const unavailable='未找到可添加的用户';
const stale='关系已变化，请刷新后重试';
const key=()=>randomBytes(16).toString('hex');
type Params=Record<string,unknown>;
interface Person {id:string;handle:string;profile:string}
interface Edge {ref:string;sender:string;accepted:number|null}

// One row per unordered pair. A fresh ref on acceptance protects later
// friendships from delayed commands against a previous request.
export const friendSchema=`
  CREATE TABLE IF NOT EXISTS friend_relations(
    lo TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    hi TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    sender TEXT NOT NULL, ref TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, accepted INTEGER,
    PRIMARY KEY(lo,hi), CHECK(lo<hi AND sender IN (lo,hi))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS friend_hi ON friend_relations(hi);
  CREATE INDEX IF NOT EXISTS friend_expiry ON friend_relations(created) WHERE accepted IS NULL;
  CREATE TABLE IF NOT EXISTS friend_blocks(
    owner TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    target TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    ref TEXT NOT NULL UNIQUE, PRIMARY KEY(owner,target), CHECK(owner<>target)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS friend_attempts(
    sender TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    target TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    sent INTEGER NOT NULL, retry INTEGER NOT NULL, PRIMARY KEY(sender,target)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS friend_retry ON friend_attempts(retry);
`;

function card(user:Person,state:'friend'|'incoming'|'outgoing'|'available',ref?:string){
  const {nickname,avatar:stored,signature,teamId}=JSON.parse(user.profile);
  const avatar=applyAvatar(createDefaultAvatar(nickname),stored);
  if(state!=='friend'){delete avatar.doodle;delete avatar.art}
  delete avatar.teamId;
  avatar.badgeText='';
  return {handle:user.handle,nickname,avatar,state,ref,
    ...(state==='friend'?{signature:signature??'',teamId:teamId??null}:{})};
}

export class Friends {
  constructor(private db:DatabaseSync){}

  closeIncoming(id:string){
    this.db.prepare(`DELETE FROM friend_relations WHERE (lo=? OR hi=?) AND sender<>? AND accepted IS NULL`).run(id,id,id);
  }

  // Called in a write transaction with the sender resolved from a live invitation.
  blockInviter(id:string,other:string){
    const [lo,hi]=id<other?[id,other]:[other,id];
    this.db.prepare('DELETE FROM friend_relations WHERE lo=? AND hi=?').run(lo,hi);
    this.db.prepare('INSERT INTO friend_blocks VALUES(?,?,?)').run(id,other,key());
    return {ok:true};
  }

  private counts(id:string,cutoff:number){
    return this.db.prepare(`SELECT count(accepted) friends,
        count(*) FILTER(WHERE accepted IS NULL AND sender<>?) incoming
        FROM friend_relations WHERE (lo=? OR hi=?) AND (accepted IS NOT NULL OR created>?)`)
      .get(id,id,id,cutoff) as {friends:number;incoming:number};
  }

  private list(id:string,cutoff:number,known:unknown){
    const rows=this.db.prepare(`SELECT a.id,a.handle,a.profile,r.ref,r.sender,r.accepted
        FROM friend_relations r JOIN accounts a ON a.id=CASE WHEN r.lo=? THEN r.hi ELSE r.lo END
        WHERE (r.lo=? OR r.hi=?) AND (r.accepted IS NOT NULL OR r.created>?)
        ORDER BY r.created DESC,r.ref`).all(id,id,id,cutoff) as unknown as (Person&Edge)[];
    const entries=rows.map(r=>card(r,r.accepted!==null?'friend':r.sender===id?'outgoing':'incoming',r.ref));
    const blocked=this.db.prepare(`SELECT a.handle,b.ref FROM friend_blocks b JOIN accounts a ON a.id=b.target
      WHERE b.owner=? ORDER BY a.handle`).all(id);
    // Hash only the permitted projection. Editing private fields must not
    // produce a visible change to another user's friend list.
    const revision=createHash('sha256').update(JSON.stringify([entries,blocked])).digest('hex');
    return known===revision?{revision}:{revision,entries,blocked};
  }

  // The account service authenticates the caller and runs the entire command
  // in one transaction, taking the write lock before reading mutable state.
  call(me:Person,p:Params){
    const now=Date.now(),cutoff=now-14*day,id=me.id;
    check(p.viewer===me.handle,'登录账号已切换，请刷新',409);
    const op=p.op;
    if(op==='count')return {incoming:this.counts(id,cutoff).incoming};
    if(op==='list')return this.list(id,cutoff,p.revision);
    check(typeof op==='string'&&['lookup','send','accept','decline','withdraw','remove','block','unblock'].includes(op),'不支持此操作');
    check(typeof p.handle==='string'&&/^[a-zA-Z][a-zA-Z0-9_]{3,23}$/.test(p.handle.trim()),'请输入完整的影院 ID');
    const handle=p.handle.trim().toLowerCase();
    check(handle!==me.handle,'这是你自己的影院 ID');
    const target=this.db.prepare('SELECT id,handle,profile FROM accounts WHERE handle=?').get(handle) as unknown as Person|undefined;
    const searching=op==='lookup'||op==='send';
    check(target,searching?unavailable:stale,searching?404:409);
    const other=target.id;
    const [lo,hi]=id<other?[id,other]:[other,id];
    if(op==='unblock'){
      check(typeof p.ref==='string'&&this.db.prepare('DELETE FROM friend_blocks WHERE owner=? AND target=? AND ref=?')
        .run(id,other,p.ref).changes,stale,409);
      return this.list(id,cutoff,null);
    }
    check(!this.db.prepare(`SELECT 1 FROM friend_blocks WHERE (owner=? AND target=?) OR (owner=? AND target=?)`)
      .get(id,other,other,id),searching?unavailable:stale,searching?404:409);
    const edge=this.db.prepare(`SELECT ref,sender,accepted FROM friend_relations
      WHERE lo=? AND hi=? AND (accepted IS NOT NULL OR created>?)`).get(lo,hi,cutoff) as unknown as Edge|undefined;
    const state=!edge?'available':edge.accepted!==null?'friend':edge.sender===id?'outgoing':'incoming';
    if(searching){
      check(edge||(JSON.parse(target.profile).privacy?.requests??'anyone')==='anyone',unavailable,404);
      if(op==='lookup')return {match:card(target,state,edge?.ref)};
      if(edge)return {...this.list(id,cutoff,null),existing:state};
      this.db.prepare('DELETE FROM friend_relations WHERE accepted IS NULL AND created<=?').run(cutoff);
      this.db.prepare('DELETE FROM friend_attempts WHERE retry<=?').run(now);
      check(!this.db.prepare('SELECT 1 FROM friend_attempts WHERE sender=? AND target=?').get(id,other),
        '请稍后再向这位用户申请',429);
      const quota=this.db.prepare(`SELECT count(*) daily,count(*) FILTER(WHERE sent>?) hourly
        FROM friend_attempts WHERE sender=? AND sent>?`).get(now-3600000,id,now-day)!;
      check(Number(quota.hourly)<10&&Number(quota.daily)<30,'申请次数过多，请稍后再试',429);
      const mine=this.counts(id,cutoff),theirs=this.counts(other,cutoff);
      check(mine.friends<200&&theirs.friends<200&&theirs.incoming<50,'暂时无法发送申请',409);
      this.db.prepare('INSERT INTO friend_relations(lo,hi,sender,ref,created) VALUES(?,?,?,?,?)').run(lo,hi,id,key(),now);
      this.db.prepare('INSERT INTO friend_attempts VALUES(?,?,?,?)').run(id,other,now,now+day);
    }else{
      check(edge&&p.ref===edge.ref,stale,409);
      if(op==='accept'){
        check(state==='incoming','只能处理收到的申请',403);
        check((JSON.parse(me.profile).privacy?.requests??'anyone')==='anyone','已关闭好友申请',403);
        check(this.counts(id,cutoff).friends<200&&this.counts(other,cutoff).friends<200,'好友数量已达上限',409);
        this.db.prepare('UPDATE friend_relations SET accepted=?,ref=? WHERE ref=?').run(now,key(),edge.ref);
      }else{
        check(op==='block'||op==='remove'&&state==='friend'||op==='decline'&&state==='incoming'||
          op==='withdraw'&&state==='outgoing','无权执行此操作',403);
        this.db.prepare('DELETE FROM friend_relations WHERE ref=?').run(edge.ref);
        if(op==='block')this.db.prepare('INSERT INTO friend_blocks VALUES(?,?,?)').run(id,other,key());
        if(state!=='friend'){
          const recipient=edge.sender===lo?hi:lo;
          this.db.prepare(`INSERT INTO friend_attempts VALUES(?,?,0,?)
            ON CONFLICT(sender,target) DO UPDATE SET retry=excluded.retry`).run(edge.sender,recipient,now+day);
        }
      }
    }
    return this.list(id,cutoff,null);
  }
}
