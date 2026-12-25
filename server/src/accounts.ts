import {upgradeAccounts} from './accountUpgrade.js';
import {supportsClient,upgradeReply} from './clientVersion.js';
import {createHash, randomBytes, scrypt, timingSafeEqual} from 'node:crypto';
import {MailGate,Refusal,address,check,type MailDelivery,type Purpose} from './accountMail.js';
import {Passkeys,protectedActions} from './passkeys.js';
import {DatabaseSync} from 'node:sqlite';
import {canonicalIp} from './clientIp.js';
import type {FastifyInstance} from 'fastify';
import {applyAvatar,createDefaultAvatar,validDoodle,validArt,detailKeys,detailRanges} from './roomStore.js';
import {Friends,friendSchema} from './friends.js';
import {FriendActivity} from './friendActivity.js';
import {wardrobeSchema,wardrobe} from './wardrobe.js';
import {PrivateMessages} from './privateMessages.js';

export type AccountMode = 'off'|'closed';
export type FriendsMode = 'off'|'basic'|'full';
const day=86400000;
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const random=(n=16)=>randomBytes(n).toString('hex');
const dummy=random();
const hex=(s:unknown):s is string=>typeof s==='string' && /^[0-9a-f]{64}$/.test(s);
const clean=(v:unknown,n:number)=>typeof v==='string' && v.trim() && v.trim().length<=n &&
  !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(v) ? v.trim() : '';
const loginError='账号或密码不正确';
function password(s:unknown):asserts s is string {
  check(typeof s==='string' && Array.from(s).length>=15 && Array.from(s).length<=128 && s.trim().length>0 &&
    !/[\u0000-\u001f]/u.test(s),'密码需为 15～128 个字符，建议使用多个不相关的词。');
}
// Keep expensive work outside SQLite transactions and off the event loop.
function derive(value:string,salt:string):Promise<Buffer> {
  return new Promise((resolve,reject)=>scrypt(value,Buffer.from(salt,'hex'),32,
    {N:32768,r:8,p:3,maxmem:48*1024*1024},(e,d)=>e?reject(e):resolve(d)));
}
type Body=Record<string,unknown>;
function profile(p:Body,previous:Body={}) {
  const signature=p.signature??previous.signature??'';
  check(typeof signature==='string'&&(!signature||clean(signature,60)),'签名最多 60 个字符，请勿输入控制字符');
  const privacy=p.privacy??previous.privacy??{requests:'anyone',invites:'friends',presence:'friends'};
  check(privacy && typeof privacy==='object'&&!Array.isArray(privacy),'隐私选项无效');
  const {requests,invites,presence}=privacy as Body;
  check((requests==='anyone'||requests==='none') &&
    (invites==='friends'||invites==='anyone'||invites==='none') &&
    (presence==='friends'||presence==='none'),'隐私选项无效');
  const nickname=clean(p.nickname,20);
  check(nickname,'请输入 1～20 字昵称');
  check(p.avatar && typeof p.avatar==='object' && !Array.isArray(p.avatar),'人物资料无效');
  const input=p.avatar as Body;
  check(input.schema===undefined||input.schema===2,'不支持的人物资料版本');
  const legacy=input.schema===undefined;
  // Older clients resolve unfamiliar divisions to no team when editing a nickname.
  const unknownTeam=legacy&&typeof previous.teamId==='string'&&/^(val|lol)-/.test(previous.teamId);
  const preserveTeam=p.teamId===undefined||(unknownTeam&&p.teamId===null);
  const teamId=preserveTeam?previous.teamId??null:p.teamId;
  check(teamId===null || typeof teamId==='string' && /^[a-z0-9_-]{1,40}$/.test(teamId),'主队标识无效');
  const base=createDefaultAvatar(nickname);
  if(legacy&&previous.avatar){
    // 5.3.0 submitted a full replacement, but could not edit these traits.
    // Only inherit fields introduced since then, preserving legacy resets.
    const prior=applyAvatar(base,previous.avatar as Body);
    for(const key of ['irisColor','beard','eyeSize','mouthHeight','glassesSize'] as const){
      if(prior[key]!==undefined)base[key]=prior[key];
    }
    if(prior.hairStyle===8)base.hairStyle=8;
  }
  check(input.art==null||validArt(input.art),'分层彩绘格式或大小无效');
  const art=(previous.avatar as Body|undefined)?.art;
  if(input.art===undefined&&validArt(art))base.art=art;
  check(input.doodle==null||validDoodle(input.doodle),'人物涂鸦格式或大小无效');
  // Even earlier schema 2 clients omit this field. Only an explicit null clears it.
  const paint=(previous.avatar as Body|undefined)?.doodle;
  if(input.doodle===undefined&&validDoodle(paint))base.doodle=paint;
  const previousLook=applyAvatar(createDefaultAvatar(nickname),previous.avatar as Body);
  // A database may outlive the coordinator binary. Refuse to rewrite an
  // appearance whose fields this version would silently lose on downgrade.
  if(previous.avatar){
    check(Object.entries(previous.avatar).every(([k,v])=>Object.hasOwn(previousLook,k)&&
      (previousLook as unknown as Body)[k]===v),'当前造型需要更新服务后才能保存，原资料已保留',409);
  }
  for(const key of detailKeys){
    const value=input[key],[min,max]=detailRanges[key];
    check(value==null||typeof value==='number'&&Number.isInteger(value)&&value>=min&&value<=max,'五官参数无效');
    if(value===undefined&&previousLook[key]!==undefined)base[key]=previousLook[key];
  }
  const avatar=applyAvatar(base,input);
  if(p.action==='profileSync'){
    // Reject unknown or clamped fields before committing a guarded write.
    for(const [key,value] of Object.entries(input)){
      if(key==='schema'||key==='badgeText'||key==='teamId')continue;
      const valid=value===null?(detailKeys.includes(key as typeof detailKeys[number])||key==='art'||key==='doodle'):
        Object.hasOwn(avatar,key)&&(avatar as unknown as Body)[key]===value;
      check(valid,'造型包含无法完整保存的字段，请更新服务后重试');
    }
  }
  delete avatar.teamId;
  avatar.badgeText='';
  return JSON.stringify({nickname,teamId,avatar,signature:signature.trim(),privacy:{requests,invites,presence}});
}
interface User {email:string|null; recovery:string|null; id:string; handle:string; salt:string; verifier:string; profile:string; revision:number}
interface Auth extends User {trusted:number;  sid:string; expires:number; }
export class Limits {
  private hits=new Map<string,{reset:number,count:number}>();
  private nextSweep=0;
  expire(now:number){
    for(const [k,v] of this.hits)if(v.reset<=now)this.hits.delete(k);
  }
  take(key:string,max:number,period=60_000) {
    const now=Date.now();
    let entry=this.hits.get(key);
    if(entry)this.hits.delete(key);
    if(!entry||entry.reset<=now){
      if(this.hits.size>=4096){
        // Bound sweep work under churn. Repeated callers stay at the hot end.
        if(now>=this.nextSweep){
          this.nextSweep=now+1000;
          this.expire(now);
        }
        if(this.hits.size>=4096)this.hits.delete(this.hits.keys().next().value!);
      }
      entry={reset:now+period,count:0};
    }
    this.hits.set(key,entry);
    check(++entry.count<=max,'操作过于频繁，请稍后重试',429);
  }
}

class Accounts {
  // One coordinator owns this database. A restart (including a restore) must
  // invalidate pre-restart write bases, even when revision numbers coincide.
  private readonly appearanceEpoch=random();
  private db:DatabaseSync;
  private limits=new Limits();
  private socialLimits=new Limits();
  private chatLimits=new Limits();
  private readonly chat?:PrivateMessages;
  private readonly friends?:Friends;
  readonly activity?:FriendActivity;
  private busy=0;
  private readonly cap:number;
  private readonly mail?:MailGate;
  readonly keys?:Passkeys;
  constructor(path:string,limit:number,delivery?:MailDelivery,site?:string,friendsMode:FriendsMode='off',privateChat=false){
    check(Number.isInteger(limit)&&limit>=1&&limit<=50000,'LAB_ACCOUNT_LIMIT');
    this.cap=limit;
    this.db=new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=2000; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON');
    let chat:PrivateMessages|undefined,friends:Friends|undefined,activity:FriendActivity|undefined;
    let mail:MailGate|undefined,keys:Passkeys|undefined;
    try{
      upgradeAccounts(this.db,path,()=>{
        // A single grants.sqlite snapshot covers accounts, sessions and linked grants.
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS accounts(
            id TEXT PRIMARY KEY, handle TEXT UNIQUE NOT NULL, salt TEXT NOT NULL,
            verifier TEXT NOT NULL, profile TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
            created INTEGER NOT NULL, registered_by TEXT UNIQUE
          ) STRICT;
          ${wardrobeSchema}
          CREATE TRIGGER IF NOT EXISTS account_identity_fixed
            BEFORE UPDATE OF id,handle ON accounts
            WHEN NEW.id IS NOT OLD.id OR NEW.handle IS NOT OLD.handle
            BEGIN SELECT RAISE(ABORT,'Account identity is immutable'); END;
          CREATE TABLE IF NOT EXISTS account_sessions(
            id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
            digest TEXT UNIQUE NOT NULL, label TEXT NOT NULL, created INTEGER NOT NULL,
            seen INTEGER NOT NULL, expires INTEGER NOT NULL
          ) STRICT;
          CREATE INDEX IF NOT EXISTS account_sessions_owner ON account_sessions(owner,seen);
          CREATE TABLE IF NOT EXISTS account_links(
            grant_id TEXT PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE,
            owner TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, linked INTEGER NOT NULL
          ) STRICT;
          CREATE INDEX IF NOT EXISTS account_links_owner ON account_links(owner);
          CREATE TABLE IF NOT EXISTS account_grant_sources(
            grant_id TEXT PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE,
            source TEXT NOT NULL CHECK(source IN ('migration','code','combined','admin'))
          ) STRICT;
          CREATE TABLE IF NOT EXISTS account_logins(
            sid TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
            at INTEGER NOT NULL, method TEXT NOT NULL, label TEXT NOT NULL, trusted INTEGER NOT NULL,
            installation TEXT, unfamiliar INTEGER NOT NULL
          ) STRICT;
          CREATE INDEX IF NOT EXISTS login_owner ON account_logins(owner,at DESC);
          CREATE TABLE IF NOT EXISTS account_trust(
            sid TEXT PRIMARY KEY REFERENCES account_sessions(id) ON DELETE CASCADE
          ) STRICT;
        `);
        if(friendsMode!=='off'){
          this.db.exec(friendSchema);
          friends=new Friends(this.db);
          if(friendsMode==='full')activity=new FriendActivity(this.db);
        }
        const fields=this.db.prepare('PRAGMA table_info(accounts)').all();
        for(const key of ['email','recovery']){
          if(!fields.some(v=>v.name===key))this.db.exec('ALTER TABLE accounts ADD COLUMN '+key+' TEXT');
          this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS account_'+key+' ON accounts('+key+')');
        }
        if(delivery){
          mail=new MailGate(this.db,delivery);
          // Keep the original two-column table compatible with ordinary 5.3 invitations.
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS account_tickets(
              id TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, label TEXT NOT NULL,
              created INTEGER, expires INTEGER NOT NULL, host_days INTEGER CHECK(host_days BETWEEN 0 AND 3650),
              claimed INTEGER, owner TEXT REFERENCES accounts(id), retired INTEGER
            ) STRICT;
            CREATE INDEX IF NOT EXISTS ticket_created ON account_tickets(created DESC);
            INSERT OR IGNORE INTO account_tickets(id,digest,label,expires)
              SELECT lower(hex(randomblob(8))),digest,'',expires FROM account_invites;
            CREATE TRIGGER IF NOT EXISTS ticket_close AFTER DELETE ON account_invites
              BEGIN
                UPDATE account_tickets SET retired=CAST(strftime('%s','now') AS INTEGER)*1000
                WHERE digest=OLD.digest AND claimed IS NULL AND retired IS NULL;
              END;
          `);
        }
        if(site&&delivery)keys=new Passkeys(this.db,path,site);
        else check(!site&&!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='account_passkey_site'").get(),'Passkey configuration required');
        if(privateChat)chat=new PrivateMessages(this.db,path);
      });
    }catch(e){keys?.close();this.db.close();throw e}
    this.keys=keys;
    this.mail=mail;
    this.friends=friends;
    this.activity=activity;
    this.chat=chat;
  }
  // Authentication checks deadlines independently. Bound each synchronous SQLite
  // write, including the backlog on a restored database. Leave audit tickets intact.
  sweepExpired(){
    const now=Date.now();
    for(const limits of [this.limits,this.socialLimits,this.chatLimits])limits.expire(now);
    this.keys?.expireFlows(now);
    this.mail?.expireProofs(now);
    const db=this.db;
    const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
    let backlog=false;
    const trim=(table:string,where:string,...args:number[])=>{
      if(!exists.get(table))return;
      const result=db.prepare(`DELETE FROM ${table} WHERE rowid IN
        (SELECT rowid FROM ${table} WHERE ${where} LIMIT 128)`).run(...args);
      if(result.changes===128)backlog=true;
    };
    trim('account_sessions','expires<=? OR seen<=CASE WHEN id IN (SELECT sid FROM account_trust) THEN ? ELSE ? END',
      now,now-90*day,now-7*day);
    trim('account_logins','at<=?',now-90*day);
    trim('account_mail_usage','at<=?',now-day);
    trim('friend_relations','accepted IS NULL AND created<=?',now-14*day);
    trim('friend_attempts','retry<=?',now);
    return backlog;
  }
  close(){this.keys?.close();this.db.close()}
  listenChat(app:FastifyInstance){
    const chat=this.chat;
    if(!chat){
      // Engine.IO also listens for upgrades. Reject the exact chat path
      // without touching existing Socket.IO transports or opening a mailbox.
      app.server.on('upgrade',(req,socket)=>{
        if(req.url==='/api/chat')socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      });
      return;
    }
    chat.listen(app,(digest,op)=>{
      const me=this.authorizeDigest(digest,false);
      this.chatLimits.take(me.id,480);
      if(op==='claim'||op==='connect'||op==='approve')this.chatLimits.take(op+me.id,30);
      if(op==='send')this.chatLimits.take('send'+me.id,120);
      return {id:me.id,sid:me.sid,handle:me.handle};
    },(me,p)=>this.transaction(()=>chat.call(me,p)));
  }
  private transaction<T>(fn:()=>T){
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=fn();this.db.exec('COMMIT');return result}
    catch(e){this.db.exec('ROLLBACK');throw e}
  }
  private grant(device:unknown){
    check(hex(device),'请先在这台电脑完成一次开房授权',403);
    const row=this.db.prepare('SELECT id FROM grants WHERE device=? AND activated IS NOT NULL AND revoked IS NULL AND (expires IS NULL OR expires>?)').get(hash(device),Date.now());
    check(row,'设备尚未授权或已过期',403);
    return String(row.id);
  }
  private authorize(token:unknown,touch=true){
    check(hex(token),'请重新登录',401);
    return this.authorizeDigest(hash(token),touch);
  }
  private authorizeDigest(digest:string,touch:boolean){
    const now=Date.now();
    const row=this.db.prepare('SELECT a.*,s.id AS sid,s.expires,t.sid IS NOT NULL AS trusted FROM accounts a JOIN account_sessions s ON s.owner=a.id LEFT JOIN account_trust t ON s.id=t.sid WHERE digest=? AND s.expires>? AND s.seen>CASE WHEN t.sid IS NULL THEN ? ELSE ? END')
      .get(digest,now,now-7*day,now-90*day) as unknown as Auth|undefined;
    check(row,'登录已过期或设备已退出，请重新登录',401);
    this.keys?.checkAccount(row.id,row.recovery);
    if(touch)this.db.prepare('UPDATE account_sessions SET seen=? WHERE id=? AND seen<?').run(now,row.sid,now-60000);
    return row;
  }
  private view(account:Auth) {
    const now=Date.now();
    const sessions=this.db.prepare('SELECT id,label,created,seen,expires,t.sid IS NOT NULL AS trusted FROM account_sessions s LEFT JOIN account_trust t ON s.id=t.sid WHERE owner=? AND expires>? AND seen>CASE WHEN t.sid IS NULL THEN ? ELSE ? END ORDER BY seen DESC')
      .all(account.id,now,now-7*day,now-90*day);
    const links=this.db.prepare('SELECT l.grant_id AS id,l.linked,g.expires,g.revoked,s.source,g.activated IS NOT NULL AND g.revoked IS NULL AND (g.expires IS NULL OR g.expires>?) AS active FROM account_links l JOIN grants g ON l.grant_id=g.id LEFT JOIN account_grant_sources s ON s.grant_id=g.id WHERE l.owner=? ORDER BY l.linked DESC')
      .all(now,account.id);
    const logins=this.db.prepare('SELECT sid,at,method,label,trusted,unfamiliar FROM account_logins WHERE owner=? AND at>? ORDER BY at DESC,rowid DESC LIMIT 10')
      .all(account.id,now-90*day);
    return {wardrobeVersion:1,appearanceEpoch:this.appearanceEpoch,friendsEnabled:!!this.friends,friendActivity:!!this.activity,privateChat:this.chat?2:undefined,
      logins,id:account.id,handle:account.handle,profile:JSON.parse(account.profile),revision:account.revision,
      ...(this.keys?{passkeys:this.keys.list(account.id)}:{}),email:account.email,hasPassword:!!account.verifier,hasRecovery:!!account.recovery,mailEnabled:!!this.mail,current:account.sid,sessions,links};
  }
  private session(id:string,p:Body,method:string){
    const trusted=p.trusted===true,label=clean(p.label,32)||'Windows 桌面端';
    const now=Date.now(),token=random(32);
    this.db.prepare('DELETE FROM account_sessions WHERE owner=? AND (expires<=? OR seen<=CASE WHEN id IN (SELECT sid FROM account_trust) THEN ? ELSE ? END)').run(id,now,now-90*day,now-7*day);
    this.db.prepare('DELETE FROM account_sessions WHERE id IN (SELECT id FROM account_sessions WHERE owner=? ORDER BY seen DESC,created DESC LIMIT -1 OFFSET 7)').run(id);
    const sid=random();
    this.db.prepare('INSERT INTO account_sessions VALUES(?,?,?,?,?,?,?)').run(sid,id,hash(token),label,now,now,now+(trusted?365:30)*day);
    if(trusted)this.db.prepare('INSERT INTO account_trust VALUES(?)').run(sid);
    // The installation marker is advisory. It never authenticates a device or suppresses login mail.
    const marker=hex(p.clientTag)?hash(id+':'+p.clientTag):null;
    const familiar=marker&&this.db.prepare('SELECT 1 FROM account_logins WHERE owner=? AND installation=? AND at>?').get(id,marker,now-90*day);
    const unfamiliar=marker&&!familiar?1:0;
    this.db.prepare('INSERT INTO account_logins VALUES(?,?,?,?,?,?,?,?)').run(sid,id,now,method,label,+trusted,marker,unfamiliar);
    this.db.prepare('DELETE FROM account_logins WHERE owner=? AND (at<=? OR sid NOT IN (SELECT sid FROM account_logins WHERE owner=? ORDER BY at DESC,rowid DESC LIMIT 10))').run(id,now-90*day,id);
    return {token,account:this.view(this.authorize(token))};
  }
  private link(owner:string,grant:string,source?:'migration'|'code'|'combined'){
    const previous=this.db.prepare('SELECT owner FROM account_links WHERE grant_id=?').get(grant);
    check(!previous||previous.owner===owner,'该设备已关联其他账号，请先在原账号解绑',409);
    if(!previous)this.db.prepare('INSERT INTO account_links VALUES(?,?,?)').run(grant,owner,Date.now());
    if(source)this.db.prepare('INSERT OR IGNORE INTO account_grant_sources VALUES(?,?)').run(grant,source);
  }
  // Resolve permissions from a live session on every creation, never from a supplied UID.
  hostOwner(header?:string){
    try{
      const user=this.authorize(header?.match(/^Bearer ([0-9a-f]{64})$/)?.[1]);
      if(this.db.prepare('SELECT 1 FROM account_links l JOIN grants g ON l.grant_id=g.id WHERE l.owner=? AND g.activated IS NOT NULL AND g.revoked IS NULL AND (g.expires IS NULL OR g.expires>?)').get(user.id,Date.now()))return {id:user.id,sid:user.sid};
    }catch{return undefined}
  }
  private claimHost(owner:string,invitation:unknown,device:unknown){
    const now=Date.now();
    check(!this.db.prepare('SELECT 1 FROM account_links l JOIN grants g ON l.grant_id=g.id WHERE l.owner=? AND g.activated IS NOT NULL AND g.revoked IS NULL AND (g.expires IS NULL OR g.expires>?)').get(owner,now),'当前账号已有有效开房权限，无需重复绑定',409);
    if(invitation){
      const code=clean(invitation,40);
      check(/^SS-[A-Za-z0-9_-]{22}$/.test(code),'请使用开房授权码，不能使用注册邀请码');
      const row=this.db.prepare('UPDATE grants SET activated=?,invite=NULL WHERE invite=? AND device IS NULL AND activated IS NULL AND revoked IS NULL AND redeemBy>? AND (expires IS NULL OR expires>?) RETURNING id').get(now,hash(code),now,now);
      check(row,'开房授权码无效、已使用或已过期',403);
      this.link(owner,String(row.id),'code');
    }else{
      const id=this.grant(device);
      this.link(owner,id,'migration');
      // Retire the original device bearer only after the account owns this grant.
      this.db.prepare('UPDATE grants SET device=NULL WHERE id=?').run(id);
    }
  }
  private async work<T>(fn:()=>Promise<T>){
    check(this.busy<2,'验证繁忙，请稍后再试',429);
    this.busy++;
    try{return await fn()}finally{this.busy--}
  }
  private async notify<T>(gate:MailGate,result:T,addresses:string[],event:string,isLogin=false){
    const login=(result as {account?:{logins?:{unfamiliar?:unknown;method?:unknown}[]}}).account?.logins?.[0];
    if(isLogin&&login?.unfamiliar&&['email','passkey','password'].includes(String(login.method)))event='检测到新设备登录。'+event;
    const sent=await Promise.all([...new Set(addresses)].map(to=>gate.notice(to,event)));
    return {...result,noticeFailed:sent.some(ok=>!ok)};
  }
  private resetAccess(id:string,email:string,p:Body,dropPassword:boolean){
    this.keys?.retireRecovery(id);
    const recovery='SSR-'+random(16).match(/.{8}/g)!.join('-');
    this.db.prepare('UPDATE accounts SET email=?,recovery=? WHERE id=?').run(email,hash(recovery),id);
    if(dropPassword)this.keys?.recover(id);
    if(dropPassword)this.db.prepare("UPDATE accounts SET salt='',verifier='' WHERE id=?").run(id);
    this.db.prepare('DELETE FROM account_sessions WHERE owner=?').run(id);
    return {...this.session(id,p,dropPassword?'recovery':p.action==='emailLogin'?'signup':'security'),recovery};
  }
  private async verifySensitive(p:Body,current:Auth){
    if(!this.keys?.list(current.id).length)return;
    return this.keys.verify(p,current);
  }
  private async emailAction(gate:MailGate,p:Body,token:unknown,ip:string){
    const op=p.action;
    const purpose=(op==='sendCode'?p.purpose:op) as Purpose;
    const current=purpose==='emailLogin'||purpose==='recoverEmail'?undefined:this.authorize(token);
    if(op==='sendCode'){
      if(!current)return gate.issue(address(p.email),purpose,purpose,ip);
      check(['changeEmail','bindEmail','password','recoveryKey','link','keyAdd'].includes(purpose),'验证用途无效');
      const target=purpose==='bindEmail'?address(p.email):current.email;
      check(target,'请先绑定邮箱');
      if(purpose==='bindEmail')check(target!==current.email,'请填写其他邮箱');
      return gate.issue(target,purpose,purpose+':'+current.sid,ip);
    }
    this.limits.take('proof:'+ip,40);
    if(op==='emailLogin'){
      const email=address(p.email);
      gate.consume(email,'emailLogin',p.code);
      const result=this.transaction(()=>{
        const user=this.db.prepare('SELECT id FROM accounts WHERE email=?').get(email);
        if(user)return this.session(String(user.id),p,'email');
        const {mode}=gate.policy;
        check(mode!=='closed','该邮箱没有绑定账号，暂未开放注册。已有账号请先用密码登录。',403);
        check(Number(this.db.prepare('SELECT count(*) n FROM accounts').get()!.n)<this.cap,'注册名额已满',429);
        check(mode==='invite','当前未开放邀请注册',403);
        const ticket=clean(p.invitation,80);
        const digest=hash(ticket),now=Date.now();
        const meta=this.db.prepare('SELECT host_days,retired,claimed,expires FROM account_tickets WHERE digest=?').get(digest);
        check(ticket&&(!meta||meta.retired===null&&meta.claimed===null&&Number(meta.expires)>now)
          &&this.db.prepare('SELECT 1 FROM account_invites WHERE digest=? AND expires>?').get(digest,now),
          '注册邀请无效、过期或已使用。请向管理员领取新邀请并重新获取验证码。',403);
        const id=random(),handle='ss_'+random(7);
        const value=profile({...p,nickname:p.nickname||'影迷'+handle.slice(-4),avatar:p.avatar??{}});
        this.db.prepare("INSERT INTO accounts(id,handle,salt,verifier,profile,created) VALUES(?,?,'','',?,?)")
          .run(id,handle,value,now);
        if(meta){
          this.db.prepare('UPDATE account_tickets SET claimed=?,owner=? WHERE digest=?').run(now,id,digest);
          if(meta.host_days!=null){
            const grant=random(8),days=Number(meta.host_days);
            this.db.prepare("INSERT INTO grants(id,label,created,redeemBy,activated,expires) VALUES(?,'组合邀请',?,?,?,?)")
              .run(grant,now,now,now,days?now+days*day:null);
            this.link(id,grant,'combined');
          }
        }
        check(this.db.prepare('DELETE FROM account_invites WHERE digest=?').run(digest).changes,'邀请已失效',403);
        return this.resetAccess(id,email,p,false);
      });
      return this.notify(gate,result,[email],'影院账号已在新会话登录',true);
    }
    if(op==='recoverEmail'){
      const email=address(p.email);
      gate.consume(email,'recoverEmail',p.code);
      const digest=hash(clean(p.recovery,64));
      const old=this.db.prepare('SELECT id,email FROM accounts WHERE recovery=?').get(digest);
      check(old?.email,'恢复码无效或已使用',403);
      this.keys?.checkAccount(String(old.id),digest);
      check(!this.db.prepare('SELECT id FROM accounts WHERE email=? AND id<>?').get(email,old.id),'此邮箱不可用',409);
      const result=this.transaction(()=>this.resetAccess(String(old.id),email,p,true));
      gate.invalidate(String(old.email));gate.invalidate(email);
      return this.notify(gate,result,[String(old.email),email],'账号已恢复，原通行密钥、会话、密码与恢复码均已失效');
    }
    check(current,'请先登录',401);
    this.limits.take('reauth:'+current.id,6);
    const proof=await this.verifySensitive(p,current);
    this.authorize(token);
    const rotating=op==='recoveryKey';
    const email=rotating?current.email:address(p.email);
    check(email,'请先绑定邮箱');
    if(!rotating){
      check(email!==current.email,'请填写其他邮箱');
      gate.consume(email,'bindEmail:'+current.sid,p.newCode);
      check(!this.db.prepare('SELECT id FROM accounts WHERE email=?').get(email),'此邮箱不可用',409);
    }
    if(current.email)gate.consume(current.email,purpose+':'+current.sid,p.code);
    else{
      const pwd=p.password;
      check(current.verifier&&typeof pwd==='string'&&pwd.length<=256,'请确认当前密码');
      const key=await this.work(()=>derive(pwd,current.salt));
      check(timingSafeEqual(key,Buffer.from(current.verifier,'hex')),'当前密码不正确',403);
    }
    const result=this.transaction(()=>{
      const live=this.authorize(token);
      if(this.keys?.list(live.id).length)check(proof,'请验证通行密钥',403);
      proof?.commit();
      return this.resetAccess(live.id,email,p,false);
    });
    gate.invalidate(email);
    if(current.email)gate.invalidate(current.email);
    return this.notify(gate,result,current.email?[current.email,email]:[email],
      rotating?'恢复码已换发，其他会话已退出':'绑定邮箱已更新，其他会话和原恢复码已失效');
  }
  async call(p:Body,token:unknown,ip:string){
    const op=p.action;
    if(op==='wardrobe'||op==='wardrobeSync'){
      this.limits.take('looks-ip:'+ip,300);
      return this.transaction(()=>{
        const current=this.authorize(token,false);
        this.limits.take('looks:'+current.id,60);
        return wardrobe(this.db,current.id,current.revision,p,this.appearanceEpoch);
      });
    }
    if(op==='friends'){
      const {friends:relations,activity}=this;
      check(relations,'好友功能未开放',404);
      this.socialLimits.take('ip:'+ip,300);
      const me=this.authorize(token,false);
      this.socialLimits.take('user:'+me.id,60);
      if(p.op==='lookup'||p.op==='send'||p.op==='invite'){
        this.socialLimits.take('lookup-ip:'+ip,60);
        this.socialLimits.take(p.op+':'+me.id,10);
      }
      const read=p.op==='list'||p.op==='count'||p.op==='lookup';
      if(read){
        const data=relations.call(me,p);
        if(activity&&p.social===true&&p.op!=='lookup')return {friends:{...data,...activity.sync(me,p)}};
        return {friends:data};
      }
      if(['invite','ignore','retract','prepareInvite','bindInvite'].includes(String(p.op))){
        check(activity,'观影邀请未开放',404);
        return {friends:activity.call(me,p)};
      }
      const result=this.transaction(()=>{
        const user=this.authorize(token);
        if(p.op==='blockInviter'){
          check(activity,'观影邀请未开放',404);
          return {friends:relations.blockInviter(user.id,activity.inviter(user,p))};
        }
        return {friends:relations.call(user,p)};
      });
      this.activity?.changed(me.id);
      return result;
    }
    this.limits.take('api:'+ip,120);
    if(this.keys&&this.mail){
      if(op==='keyBegin'){
        this.limits.take((p.purpose==='keyLogin'?'keyLogin:':'key:')+ip,16);
        if(p.purpose==='keyLogin')return this.keys.begin(p,undefined,ip);
        const user=this.authorize(token);
        check(user.email&&protectedActions.includes(String(p.purpose)),'请先绑定邮箱');
        this.limits.take('keyOwner:'+user.id,10);
        if(p.purpose==='keyAdd'&&!this.keys.list(user.id).length)
          this.mail.consume(user.email,'keyAdd:'+user.sid,p.code);
        return this.keys.begin(p,user);
      }
      if(op==='keyLogin'||op==='keyAdd'||op==='keyRename'||op==='keyDelete'){
        const current=op==='keyLogin'?undefined:this.authorize(token);
        const proof=await this.keys.verify(p,current);
        const result=this.transaction(()=>{
          if(current)this.authorize(token);
          proof.commit();
          if(!current)return this.session(proof.owner,p,'passkey');
          if(op==='keyDelete')this.db.prepare('DELETE FROM account_sessions WHERE owner=? AND id<>?').run(current.id,current.sid);
          return {account:this.view(current)};
        });
        if(!current){
          const email=result.account.email;
          return email?this.notify(this.mail,result,[email],'影院账号已通过通行密钥登录',true):result;
        }
        return this.notify(this.mail,result,[current.email!],op==='keyDelete'?'通行密钥已移除，其他设备已退出':op==='keyAdd'?'已添加新的通行密钥':'通行密钥已改名');
      }
    }
    if(op==='policy'&&p.invitation){
      this.limits.take('ticket:'+ip,15);
      const code=clean(p.invitation,80),now=Date.now();
      const row=this.mail?.policy.mode==='invite'&&/^SSA-[A-Za-z0-9_-]{20,76}$/.test(code)
        ?this.db.prepare('SELECT i.expires,t.host_days FROM account_invites i LEFT JOIN account_tickets t USING(digest) WHERE i.digest=? AND i.expires>? AND t.claimed IS NULL AND t.retired IS NULL').get(hash(code),now):null;
      return {ticket:row?{expires:row.expires,hostDays:row.host_days}:null};
    }
    if(op==='policy')return {...(this.keys?{passkeys:true}:{}),registration:this.mail?.policy.mode??'closed',mailEnabled:!!this.mail};
    if(op==='sendCode'||op==='emailLogin'||op==='recoverEmail'||op==='changeEmail'||op==='recoveryKey'){
      check(this.mail,'邮箱服务尚未开启',503);
      return this.emailAction(this.mail,p,token,ip);
    }
    if(op==='register')throw new Refusal(403,'请使用邮箱验证码和账号邀请码注册');
    if(op==='login'){
      this.limits.take('auth:'+ip,15);
      const handle=clean(p.handle,24).toLowerCase();
      check(/^[a-z][a-z0-9_]{3,23}$/.test(handle),'账号需以字母开头，使用 4～24 位字母、数字或下划线');
      this.limits.take('name:'+hash(handle),10);
      const pwd=p.password;
      check(typeof pwd==='string'&&pwd.length<=256&&pwd.length>0,loginError,403);
      const user=this.db.prepare('SELECT * FROM accounts WHERE handle=?').get(handle) as unknown as User|undefined;
      const key=await this.work(()=>derive(pwd,user?.salt||dummy));
      const ok=timingSafeEqual(key,Buffer.from(user?.verifier||'0'.repeat(64),'hex'));
      check(ok&&user?.verifier,loginError,403);
      const result=this.transaction(()=>{
        check(this.db.prepare('SELECT 1 FROM accounts WHERE id=? AND verifier=?').get(user.id,user.verifier),loginError,403);
        return this.session(user.id,p,'password');
      });
      if(this.mail&&user.email)return this.notify(this.mail,result,[user.email],'影院账号已通过密码登录',true);
      return result;
    }
    const current=this.authorize(token);
    if((op==='resume'||op==='me'&&p.rotate===true)&&current.trusted){
      return this.transaction(()=>{
        const next=hex(p.rotationNonce)?hash('syncstage-resume-v1:'+token+':'+p.rotationNonce):random(32);
        check(next!==token,'凭据更新无效');
        check(this.db.prepare('UPDATE account_sessions SET digest=? WHERE id=? AND digest=?').run(hash(next),current.sid,hash(String(token))).changes,'请重新登录',401);
        return {token:next,account:this.view(this.authorize(next))};
      });
    }
    if(op==='me'||op==='resume')return {account:this.view(current)};
    if(op==='dismissOthers'){
      return this.transaction(()=>{
        const live=this.authorize(token);
        this.db.prepare('DELETE FROM account_sessions WHERE owner=? AND id<>?').run(live.id,live.sid);
        return {account:this.view(live)};
      });
    }
    if(op==='logout'){
      this.db.prepare('DELETE FROM account_sessions WHERE id=?').run(current.sid);
      this.activity?.changed(current.id);
      return {ok:true};
    }
    if(op==='profile'||op==='profileSync'){
      if(op==='profileSync'){
        check(p.viewer===current.id,'账号已切换，请重新登录',403);
        check(p.epoch===this.appearanceEpoch,'服务已重启，请核对最新账号资料',409);
      }
      check(Number.isSafeInteger(p.revision),'请重新载入资料');
      const value=profile(p,JSON.parse(current.profile));
      const stored=JSON.parse(value);
      this.transaction(()=>{
        check(this.db.prepare('UPDATE accounts SET profile=?,revision=revision+1 WHERE id=? AND revision=?')
          .run(value,current.id,Number(p.revision)).changes,'其他设备已更新，请先重新载入资料',409);
        if(stored.privacy.requests==='none'){
          // Keep privacy changes effective during a temporary rollback.
          if(this.friends)this.friends.closeIncoming(current.id);
          else if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='friend_relations'").get())
            new Friends(this.db).closeIncoming(current.id);
        }
      });
      this.activity?.changed(current.id);
      const account=this.view(this.authorize(token));
      // Avoid an endless automatic re-save on old players that cannot select
      // the stored division. Its real ID remains in the database.
      if(p.teamId===null&&stored.teamId)account.profile.teamId=null;
      return {account};
    }
    if(op==='dismiss'||op==='unlink'){
      check(!this.mail||op!=='unlink','账号开房权限请联系管理员撤销',403);
      const id=clean(p.id,32);
      check(id&&id!==current.sid,'请选择其他设备');
      const removed=op==='dismiss'
        ?this.db.prepare('DELETE FROM account_sessions WHERE owner=? AND id=?').run(current.id,id)
        :this.db.prepare('DELETE FROM account_links WHERE owner=? AND grant_id=?').run(current.id,id);
      check(removed.changes,'记录已变化，请刷新',409);
      this.activity?.changed(current.id);
      return {account:this.view(current)};
    }
    if(op==='link'||op==='password'){
      this.limits.take('reauth:'+current.id,6);
      const pwd=p.password, next=p.next;
      const proof=await this.verifySensitive(p,current);
      const byMail=!!(current.email&&this.mail);
      if(!byMail)check(current.verifier&&typeof pwd==='string'&&pwd.length<=256&&pwd.length>0,'请确认当前密码');
      if(op==='password'){password(next);check(next!==pwd,'新密码需与原密码不同')}
      const salt=random();
      const verifier=await this.work(async()=>{
        if(byMail)this.mail!.consume(current.email!,op+':'+current.sid,p.code);
        else check(timingSafeEqual(await derive(pwd as string,current.salt),Buffer.from(current.verifier,'hex')),'当前密码不正确',403);
        return op==='password'?(await derive(next as string,salt)).toString('hex'):'';
      });
      const result=this.transaction(()=>{
        const live=this.authorize(token);
        if(this.keys?.list(live.id).length)check(proof,'请验证通行密钥',403);
        proof?.commit();
        if(op==='link'){
          if(this.mail)this.claimHost(live.id,p.invitation,p.device);
          else this.link(live.id,this.grant(p.device));
          return {account:this.view(live)};
        }
        this.db.prepare('UPDATE accounts SET salt=?, verifier=? WHERE id=?').run(salt,verifier,live.id);
        this.db.prepare('DELETE FROM account_sessions WHERE owner=?').run(live.id);
        return this.session(live.id,p,'security');
      });
      if(current.email&&this.mail)return this.notify(this.mail,result,[current.email],op==='password'?'影院密码已更新，其他设备已退出':'开房权限已绑定到账号');
      return result;
    }
    throw new Refusal(400,'不支持此操作');
  }
}

export function attachAccounts(app:FastifyInstance,path:string,mode:AccountMode,limit:number,proxy:boolean,delivery?:MailDelivery,site?:string,friendsMode:FriendsMode='off',privateChat=false){
  if(mode==='off')return;
  check(path && mode==='closed','账号服务配置无效');
  const accounts=new Accounts(path,limit,delivery,site,friendsMode,privateChat);
  accounts.keys?.routes(app);
  let cleanup:NodeJS.Timeout;
  const collect=()=>{
    let delay=15*60000;
    try{if(accounts.sweepExpired())delay=5000}
    catch{console.warn('account retention sweep unavailable');delay=60000}
    cleanup=setTimeout(collect,delay).unref();
  };
  collect();
  app.addHook('onClose',async()=>{clearTimeout(cleanup);accounts.close()});
  app.post('/api/account',{bodyLimit:12288},async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    try{
      check(!req.headers.origin && req.headers['content-type']?.split(';')[0]==='application/json','仅限桌面端请求',403);
      if(!supportsClient(req.headers['x-syncstage-version']))return reply.code(426).send(upgradeReply);
      check(req.body && typeof req.body==='object' && !Array.isArray(req.body),'请求无效');
      const forwarded=req.headers['x-syncstage-client'];
      const ip=(proxy && typeof forwarded==='string' && canonicalIp(forwarded)) || canonicalIp(req.ip);
      return await accounts.call(req.body as Body,req.headers.authorization?.match(/^Bearer ([0-9a-f]{64})$/)?.[1],ip);
    }catch(e){
      if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
      return reply.code(503).send({error:'账号服务暂不可用'});
    }
  });
  return accounts;
}
