import {supportsClient,upgradeReply} from './clientVersion.js';
import {createHash, randomBytes, scrypt, timingSafeEqual} from 'node:crypto';
import {MailGate,Refusal,address,check,type MailDelivery,type Purpose} from './accountMail.js';
import {Passkeys,protectedActions} from './passkeys.js';
import {DatabaseSync} from 'node:sqlite';
import {isIP} from 'node:net';
import type {FastifyInstance} from 'fastify';
import {applyAvatar,createDefaultAvatar} from './roomStore.js';

export type AccountMode = 'off'|'closed';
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
function profile(p:Body) {
  const nickname=clean(p.nickname,20);
  check(nickname,'请输入 1～20 字昵称');
  const teamId=p.teamId??null;
  check(teamId===null || typeof teamId==='string' && /^[a-z0-9_-]{1,40}$/.test(teamId),'主队标识无效');
  check(p.avatar && typeof p.avatar==='object' && !Array.isArray(p.avatar),'人物资料无效');
  const avatar=applyAvatar(createDefaultAvatar(nickname),p.avatar);
  delete avatar.teamId;
  avatar.badgeText='';
  return JSON.stringify({nickname,teamId,avatar});
}
interface User {email:string|null; recovery:string|null; id:string; handle:string; salt:string; verifier:string; profile:string; revision:number}
interface Auth extends User {trusted:number;  sid:string; expires:number; }
class Limits {
  private hits=new Map<string,{reset:number,count:number}>();
  private readonly cap=4096;
  take(key:string,max:number,period=60_000) {
    const now=Date.now();
    let entry=this.hits.get(key);
    if(!entry||entry.reset<=now){
      if(entry)this.hits.delete(key);
      if(this.hits.size>=this.cap){
        for(const [k,v] of this.hits)if(v.reset<=now)this.hits.delete(k);
        while(this.hits.size>=this.cap){
          const oldest=this.hits.keys().next().value;
          if(oldest===undefined)break;
          this.hits.delete(oldest);
        }
      }
      entry={reset:now+period,count:0};
      this.hits.set(key,entry);
    }else{
      // Refresh insertion order (LRU) so active limits stay enforced during floods of distinct keys.
      this.hits.delete(key);
      this.hits.set(key,entry);
    }
    check(++entry.count<=max,'操作过于频繁，请稍后重试',429);
  }
}

class Accounts {
  private db:DatabaseSync;
  private limits=new Limits();
  private busy=0;
  private readonly cap:number;
  private readonly mail?:MailGate;
  readonly keys?:Passkeys;
  constructor(path:string,limit:number,delivery?:MailDelivery,site?:string){
    check(Number.isInteger(limit)&&limit>=1&&limit<=50000,'LAB_ACCOUNT_LIMIT');
    this.cap=limit;
    this.db=new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=2000; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON');
    // A single grants.sqlite snapshot covers accounts, sessions and linked grants.
    this.transaction(()=>this.db.exec(`
      CREATE TABLE IF NOT EXISTS accounts(
        id TEXT PRIMARY KEY, handle TEXT UNIQUE NOT NULL, salt TEXT NOT NULL,
        verifier TEXT NOT NULL, profile TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
        created INTEGER NOT NULL, registered_by TEXT UNIQUE
      ) STRICT;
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
      CREATE TABLE IF NOT EXISTS account_trust(
        sid TEXT PRIMARY KEY REFERENCES account_sessions(id) ON DELETE CASCADE
      ) STRICT;
    `));
    this.transaction(()=>{
      const fields=this.db.prepare('PRAGMA table_info(accounts)').all();
      for(const key of ['email','recovery']){
        if(!fields.some(v=>v.name===key))this.db.exec('ALTER TABLE accounts ADD COLUMN '+key+' TEXT');
        this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS account_'+key+' ON accounts('+key+')');
      }
    });
    try{
      if(delivery)this.mail=new MailGate(this.db,delivery);
      if(site&&delivery)this.keys=new Passkeys(this.db,path,site);
      else check(!site&&!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='account_passkey_site'").get(),'Passkey configuration required');
    }catch(e){this.db.close();throw e}
  }
  close(){this.keys?.close();this.db.close()}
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
  private authorize(token:unknown){
    check(hex(token),'请重新登录',401);
    const now=Date.now();
    const row=this.db.prepare('SELECT a.*,s.id AS sid,s.expires,t.sid IS NOT NULL AS trusted FROM accounts a JOIN account_sessions s ON s.owner=a.id LEFT JOIN account_trust t ON s.id=t.sid WHERE digest=? AND s.expires>? AND s.seen>CASE WHEN t.sid IS NULL THEN ? ELSE ? END')
      .get(hash(token),now,now-7*day,now-90*day) as unknown as Auth|undefined;
    check(row,'登录已过期或设备已退出，请重新登录',401);
    this.keys?.checkAccount(row.id,row.recovery);
    this.db.prepare('UPDATE account_sessions SET seen=? WHERE id=? AND seen<?').run(now,row.sid,now-60000);
    return row;
  }
  private view(account:Auth) {
    const now=Date.now();
    const sessions=this.db.prepare('SELECT id,label,created,seen,expires,t.sid IS NOT NULL AS trusted FROM account_sessions s LEFT JOIN account_trust t ON s.id=t.sid WHERE owner=? AND expires>? AND seen>CASE WHEN t.sid IS NULL THEN ? ELSE ? END ORDER BY seen DESC')
      .all(account.id,now,now-7*day,now-90*day);
    const links=this.db.prepare('SELECT l.grant_id AS id,l.linked,g.revoked IS NULL AND (g.expires IS NULL OR g.expires>?) AS active FROM account_links l JOIN grants g ON l.grant_id=g.id WHERE l.owner=?')
      .all(now,account.id);
    return {id:account.id,handle:account.handle,profile:JSON.parse(account.profile),revision:account.revision,
      ...(this.keys?{passkeys:this.keys.list(account.id)}:{}),email:account.email,hasPassword:!!account.verifier,hasRecovery:!!account.recovery,mailEnabled:!!this.mail,current:account.sid,sessions,links};
  }
  private session(id:string,label:unknown,trusted=false){
    const now=Date.now(),token=random(32);
    this.db.prepare('DELETE FROM account_sessions WHERE owner=? AND (expires<=? OR seen<=CASE WHEN id IN (SELECT sid FROM account_trust) THEN ? ELSE ? END)').run(id,now,now-90*day,now-7*day);
    this.db.prepare('DELETE FROM account_sessions WHERE id IN (SELECT id FROM account_sessions WHERE owner=? ORDER BY seen DESC,created DESC LIMIT -1 OFFSET 7)').run(id);
    const sid=random();
    this.db.prepare('INSERT INTO account_sessions VALUES(?,?,?,?,?,?,?)').run(sid,id,hash(token),clean(label,32)||'Windows 桌面端',now,now,now+(trusted?365:30)*day);
    if(trusted)this.db.prepare('INSERT INTO account_trust VALUES(?)').run(sid);
    return {token,account:this.view(this.authorize(token))};
  }
  private link(owner:string,grant:string){
    const previous=this.db.prepare('SELECT owner FROM account_links WHERE grant_id=?').get(grant);
    check(!previous||previous.owner===owner,'该设备已关联其他账号，请先在原账号解绑',409);
    if(!previous)this.db.prepare('INSERT INTO account_links VALUES(?,?,?)').run(grant,owner,Date.now());
  }
  // Resolve permissions from a live session on every creation, never from a supplied UID.
  canHost(header?:string){
    try{
      const user=this.authorize(header?.match(/^Bearer ([0-9a-f]{64})$/)?.[1]);
      return !!this.db.prepare('SELECT 1 FROM account_links l JOIN grants g ON l.grant_id=g.id WHERE l.owner=? AND g.activated IS NOT NULL AND g.revoked IS NULL AND (g.expires IS NULL OR g.expires>?)').get(user.id,Date.now());
    }catch{return false}
  }
  private claimHost(owner:string,invitation:unknown,device:unknown){
    const now=Date.now();
    if(invitation){
      const code=clean(invitation,40);
      check(/^SS-[A-Za-z0-9_-]{22}$/.test(code),'请使用开房授权码，不能使用注册邀请码');
      const row=this.db.prepare('UPDATE grants SET activated=?,invite=NULL WHERE invite=? AND device IS NULL AND activated IS NULL AND revoked IS NULL AND redeemBy>? AND (expires IS NULL OR expires>?) RETURNING id').get(now,hash(code),now,now);
      check(row,'开房授权码无效、已使用或已过期',403);
      this.link(owner,String(row.id));
    }else{
      const id=this.grant(device);
      this.link(owner,id);
      // Retire the original device bearer only after the account owns this grant.
      this.db.prepare('UPDATE grants SET device=NULL WHERE id=?').run(id);
    }
  }
  private async work<T>(fn:()=>Promise<T>){
    check(this.busy<2,'验证繁忙，请稍后再试',429);
    this.busy++;
    try{return await fn()}finally{this.busy--}
  }
  private async notify<T>(gate:MailGate,result:T,addresses:string[],event:string){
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
    return {...this.session(id,p.label,p.trusted===true),recovery};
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
        if(user)return this.session(String(user.id),p.label,p.trusted===true);
        const {mode}=gate.policy;
        check(mode!=='closed','该邮箱没有绑定账号，暂未开放注册。已有账号请先用密码登录。',403);
        check(Number(this.db.prepare('SELECT count(*) n FROM accounts').get()!.n)<this.cap,'注册名额已满',429);
        check(mode==='invite','当前未开放邀请注册',403);
        {
          const ticket=clean(p.invitation,80);
          check(ticket&&this.db.prepare('DELETE FROM account_invites WHERE digest=? AND expires>?').run(hash(ticket),Date.now()).changes,'账号邀请无效或已过期',403);
        }
        const id=random(),handle='ss_'+random(7);
        const value=profile({...p,nickname:p.nickname||'影迷'+handle.slice(-4),avatar:p.avatar??{}});
        this.db.prepare("INSERT INTO accounts(id,handle,salt,verifier,profile,created) VALUES(?,?,'','',?,?)")
          .run(id,handle,value,Date.now());
        return this.resetAccess(id,email,p,false);
      });
      return this.notify(gate,result,[email],'影院账号已在新会话登录');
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
    this.limits.take('api:'+ip,120);
    if(this.keys&&this.mail){
      if(op==='keyBegin'){
        this.limits.take('key:'+ip,16);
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
          if(!current)return this.session(proof.owner,p.label,p.trusted===true);
          if(op==='keyDelete')this.db.prepare('DELETE FROM account_sessions WHERE owner=? AND id<>?').run(current.id,current.sid);
          return {account:this.view(current)};
        });
        if(!current)return result;
        return this.notify(this.mail,result,[current.email!],op==='keyDelete'?'通行密钥已移除，其他设备已退出':op==='keyAdd'?'已添加新的通行密钥':'通行密钥已改名');
      }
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
        return this.session(user.id,p.label,p.trusted===true);
      });
      if(this.mail&&user.email)return this.notify(this.mail,result,[user.email],'影院账号已通过密码登录');
      return result;
    }
    const current=this.authorize(token);
    if((op==='resume'||op==='me'&&p.rotate===true)&&current.trusted){
      return this.transaction(()=>{
        const next=random(32);
        check(this.db.prepare('UPDATE account_sessions SET digest=? WHERE id=? AND digest=?').run(hash(next),current.sid,hash(String(token))).changes,'请重新登录',401);
        return {token:next,account:this.view(this.authorize(next))};
      });
    }
    if(op==='me'||op==='resume')return {account:this.view(current)};
    if(op==='logout'){
      this.db.prepare('DELETE FROM account_sessions WHERE id=?').run(current.sid);
      return {ok:true};
    }
    if(op==='profile'){
      check(Number.isSafeInteger(p.revision),'请重新载入资料');
      const value=profile(p);
      check(this.db.prepare('UPDATE accounts SET profile=?,revision=revision+1 WHERE id=? AND revision=?')
        .run(value,current.id,Number(p.revision)).changes,'其他设备已更新，请先重新载入资料',409);
      return {account:this.view(this.authorize(token))};
    }
    if(op==='dismiss'||op==='unlink'){
      check(!this.mail||op!=='unlink','账号开房权限请联系管理员撤销',403);
      const id=clean(p.id,32);
      check(id&&id!==current.sid,'请选择其他设备');
      const removed=op==='dismiss'
        ?this.db.prepare('DELETE FROM account_sessions WHERE owner=? AND id=?').run(current.id,id)
        :this.db.prepare('DELETE FROM account_links WHERE owner=? AND grant_id=?').run(current.id,id);
      check(removed.changes,'记录已变化，请刷新',409);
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
        return this.session(live.id,p.label,p.trusted===true);
      });
      if(current.email&&this.mail)return this.notify(this.mail,result,[current.email],op==='password'?'影院密码已更新，其他设备已退出':'开房权限已绑定到账号');
      return result;
    }
    throw new Refusal(400,'不支持此操作');
  }
}

export function attachAccounts(app:FastifyInstance,path:string,mode:AccountMode,limit:number,proxy:boolean,delivery?:MailDelivery,site?:string){
  if(mode==='off')return;
  check(path && mode==='closed','账号服务配置无效');
  const accounts=new Accounts(path,limit,delivery,site);
  accounts.keys?.routes(app);
  app.addHook('onClose',async()=>accounts.close());
  app.post('/api/account',{bodyLimit:4096},async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    try{
      check(!req.headers.origin && req.headers['content-type']?.split(';')[0]==='application/json','仅限桌面端请求',403);
      if(!supportsClient(req.headers['x-syncstage-version']))return reply.code(426).send(upgradeReply);
      check(req.body && typeof req.body==='object' && !Array.isArray(req.body),'请求无效');
      const forwarded=req.headers['x-syncstage-client'];
      const ip=proxy && typeof forwarded==='string' && isIP(forwarded)?forwarded:req.ip;
      return await accounts.call(req.body as Body,req.headers.authorization?.match(/^Bearer ([0-9a-f]{64})$/)?.[1],ip);
    }catch(e){
      if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
      return reply.code(503).send({error:'账号服务暂不可用'});
    }
  });
  return accounts;
}
