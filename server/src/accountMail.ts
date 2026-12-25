import {createHmac,randomBytes,randomInt,timingSafeEqual} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';

export class Refusal extends Error {
  constructor(public status:number, message:string){super(message)}
}
export function check(ok:unknown,message:string,status=400):asserts ok {
  if(!ok)throw new Refusal(status,message);
}

export function address(value:unknown){
  const email=typeof value==='string'?value.trim().toLowerCase():'';
  const [name,domain,...rest]=email.split('@');
  check(email.length<=254 && !rest.length && name.length<=64 && /^[a-z0-9_+.-]+$/.test(name) &&
    !name.startsWith('.')&&!name.endsWith('.')&&!name.includes('..')&&domain?.includes('.') &&
    domain.split('.').every(part=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)),'请输入有效的邮箱地址');
  return email;
}

export type Registration='closed'|'invite';
export interface Letter { to:string; subject:string; text:string }
export type DeliveryProblem='limited'|'timeout'|'rejected'|'network'|'unavailable'|'paused'|'unknown';
export class DeliveryError extends Error {
  constructor(readonly outcome:DeliveryProblem){super('Delivery not confirmed')}
}
export interface MailDelivery {
  paused?:()=>boolean;
  accepts?:(to:string)=>boolean;
  budgetWarning?:(threshold:number)=>void;
  send:(letter:Letter)=>Promise<void>;
  // A stable deployment secret, kept outside the account database.
  key:Buffer;
}
const purposes={
  emailLogin:'登录或注册影院账号',
  bindEmail:'验证新的绑定邮箱',
  changeEmail:'更换绑定邮箱',
  recoveryKey:'换发影院恢复码',
  recoverEmail:'用恢复码找回账号',
  password:'更改影院密码',
  keyAdd:'绑定首把通行密钥',
  link:'关联开房授权'
};
export type Purpose=keyof typeof purposes;
const hour=3600000;
const day=24*hour;
const lifetime=300000;
interface Proof { mac:Buffer; expires:number; attempts:number; ready:boolean }
export class MailGate {
  private lastWarning=0;
  private readonly pending=new Map<string,Proof>();
  private readonly key=randomBytes(32);
  constructor(private db:DatabaseSync,private transport:MailDelivery){
    check(transport.key.length>=32,'邮件服务缺少密钥');
    db.exec("CREATE TABLE IF NOT EXISTS account_policy(singleton INTEGER PRIMARY KEY CHECK(singleton=1), mode TEXT NOT NULL CHECK(mode IN ('closed','invite')), budget INTEGER NOT NULL CHECK(budget BETWEEN 10 AND 5000)) STRICT;");
    db.exec("INSERT OR IGNORE INTO account_policy VALUES(1,'closed',150)");
    db.exec("CREATE TABLE IF NOT EXISTS account_invites(digest TEXT PRIMARY KEY, expires INTEGER NOT NULL) STRICT;");
    db.exec("CREATE TABLE IF NOT EXISTS account_mail_usage(at INTEGER NOT NULL, dest TEXT NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL) STRICT;");
    db.exec('CREATE INDEX IF NOT EXISTS mail_age ON account_mail_usage(at)');
    const cols=db.prepare('PRAGMA table_info(account_mail_usage)').all();
    if(!cols.some(c=>c.name==='outcome'))db.exec("ALTER TABLE account_mail_usage ADD COLUMN outcome TEXT NOT NULL DEFAULT 'legacy'");
    if(!cols.some(c=>c.name==='elapsed'))db.exec('ALTER TABLE account_mail_usage ADD COLUMN elapsed INTEGER');
  }
  get policy(){
    return this.db.prepare('SELECT mode,budget FROM account_policy WHERE singleton=1').get() as unknown as {mode:Registration;budget:number};
  }
  private opaque(value:string){
    return createHmac('sha256',this.transport.key).update(value).digest('hex');
  }
  private reserve(to:string,ip:string,kind:'login'|'security'|'notice'){
    check(!this.transport.paused?.(),'发信已暂停，请稍后再试',503);
    check(this.transport.accepts?.(to)!==false,'邮件内测仅支持指定收件地址',403);
    const now=Date.now(),dest=this.opaque('to:'+to),source=this.opaque('ip:'+ip);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('DELETE FROM account_mail_usage WHERE at<=?').run(now-day);
      const {budget}=this.policy;
      const used=this.db.prepare("SELECT count(*) AS total, count(*) FILTER(WHERE source=? AND at>? AND kind!='notice') AS ips, count(*) FILTER(WHERE dest=? AND kind!='notice') AS sends, max(at) FILTER(WHERE dest=? AND kind!='notice') AS last FROM account_mail_usage")
        .get(source,now-hour,dest,dest) as unknown as {total:number;ips:number;sends:number;last:number|null};
      const limit=kind==='notice'?budget:Math.floor(budget*(kind==='login' ? 0.8 : 0.9));
      check(used.total<limit,'今日发信额度不足，请稍后再试',429);
      if(kind!=='notice'){
        check(used.last===null||used.last<=now-60000,'请等待 60 秒再发送',429);
        check(used.ips<30&&used.sends<8,'发送次数已达上限，请稍后再试',429);
      }
      const row=this.db.prepare("INSERT INTO account_mail_usage(at,dest,source,kind,outcome) VALUES(?,?,?,?,'pending')").run(now,dest,source,kind);
      this.db.exec('COMMIT');
      const pct=Math.floor((used.total+1)*100/budget);
      const threshold=pct>=100?100:pct>=90?90:pct>=80?80:0;
      if(threshold>this.lastWarning){
        try{this.transport.budgetWarning?.(threshold)}catch{/* telemetry must not affect delivery */}
      }
      this.lastWarning=threshold;
      return {id:row.lastInsertRowid,at:now};
    }catch(e){this.db.exec('ROLLBACK');throw e}
  }
  private async deliver(ticket:{id:number|bigint;at:number},letter:Letter){
    let outcome='accepted';
    try{await this.transport.send(letter)}
    catch(e){
      outcome=e instanceof DeliveryError && ['limited','timeout','rejected','network','unavailable','paused'].includes(e.outcome)
        ?e.outcome:'unknown';
      throw e;
    }finally{
      // Telemetry must never invalidate a sent challenge or trigger another delivery.
      try{
        this.db.prepare("UPDATE account_mail_usage SET outcome=?,elapsed=? WHERE rowid=? AND at=? AND outcome='pending'")
          .run(outcome,Math.max(0,Date.now()-ticket.at),ticket.id,ticket.at);
      }catch{console.warn('account.mail.metrics unavailable')}
    }
  }
  private slot(to:string,scope:string){return this.opaque(to+'\0'+scope)}
  private mac(key:string,code:string){return createHmac('sha256',this.key).update(key+'\0'+code).digest()}
  expireProofs(now:number){
    for(const [k,p] of this.pending)if(p.expires<=now)this.pending.delete(k);
  }
  async issue(to:string,purpose:Purpose,scope:string,ip:string){
    check(Object.hasOwn(purposes,purpose),'验证用途无效');
    const now=Date.now();
    this.expireProofs(now);
    const ticket=this.reserve(to,ip,purpose==='emailLogin'?'login':'security');
    const key=this.slot(to,scope),code=randomInt(1000000).toString().padStart(6,'0');
    const proof={mac:this.mac(key,code),expires:now+lifetime,attempts:0,ready:false};
    this.pending.set(key,proof);
    try{
      await this.deliver(ticket,{to,subject:'SyncStage · '+purposes[purpose],
        text:purposes[purpose]+'的验证码为 '+code+'，5 分钟内有效。请勿转发。如果并非本人操作，请忽略。'});
      proof.ready=true;
    }catch{
      if(this.pending.get(key)===proof)this.pending.delete(key);
      throw new Refusal(503,'邮件未能发出，请稍后重试');
    }
    return {ok:true};
  }
  consume(to:string,scope:string,value:unknown){
    const key=this.slot(to,scope),proof=this.pending.get(key);
    const message='验证码无效或已过期，请检查后重试';
    check(proof?.ready&&proof.expires>Date.now(),message,403);
    const valid=typeof value==='string'&&/^\d{6}$/.test(value)&&timingSafeEqual(proof.mac,this.mac(key,value));
    if(valid||++proof.attempts>=5)this.pending.delete(key);
    check(valid,message,403);
  }
  invalidate(to:string){
    this.pending.delete(this.slot(to,'emailLogin'));
  }
  async notice(to:string,event:string){
    try{
      const ticket=this.reserve(to,'','notice');
      await this.deliver(ticket,{to,subject:'SyncStage · 账号安全提醒',text:event+'。如非本人操作，请尽快检查你的登录设备和账号安全。'});
      return true;
    }catch{return false}
  }
}
