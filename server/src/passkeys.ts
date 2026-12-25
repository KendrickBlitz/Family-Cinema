import {createHash,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import type {FastifyInstance} from 'fastify';
import {
  generateRegistrationOptions,generateAuthenticationOptions,verifyRegistrationResponse,verifyAuthenticationResponse,
  type AuthenticationResponseJSON,type RegistrationResponseJSON,type WebAuthnCredential,
} from '@simplewebauthn/server';
import {check,Refusal} from './accountMail.js';
import {passkeyPage} from './passkeyPage.js';

type Actor={id:string;handle:string;sid:string;email:string|null};
type Key={id:string;cid:string;owner:string;pub:Uint8Array;counter:number;label:string};
type Options={purpose:string;name?:string;create?:Awaited<ReturnType<typeof generateRegistrationOptions>>;
  get?:Awaited<ReturnType<typeof generateAuthenticationOptions>>};
type Flow={expires:number;owner?:string;sid?:string;ip?:string;isLogin:boolean;options:Options;target?:string;set:string;
  ticket?:string;auth?:AuthenticationResponseJSON;registration?:RegistrationResponseJSON};
type Body=Record<string,unknown>;
const secret=()=>randomBytes(32).toString('hex');
const hash=(x:string)=>createHash('sha256').update(x).digest('hex');
const valid=(s:unknown):s is string=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const expired='验证已过期，请在客户端重新发起';
const failed='通行密钥验证失败，请使用对应账号的密钥重试';
export const protectedActions=['keyAdd','keyDelete','keyRename','changeEmail','recoveryKey','password','link'];
const lifetime=150_000;
const maxLoginFlows=128;
const maxAuthFlows=128;
const maxFlowsPerIp=8;
const maxFlowsPerOwner=8;

export class Passkeys {
  private readonly flows=new Map<string,Flow>();
  private readonly origin:string;
  private readonly rpID:string;
  private readonly ledger:DatabaseSync;
  constructor(private db:DatabaseSync,path:string,site:string){
    const url=new URL(site);
    check(url.origin===site&&(site==='http://localhost:3407'||(url.protocol==='https:'&&
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]+$/.test(url.hostname))),'Invalid passkey origin');
    this.origin=site;this.rpID=url.hostname;
    db.exec(`CREATE TABLE IF NOT EXISTS account_passkey_site(n INTEGER PRIMARY KEY CHECK(n=1),origin TEXT NOT NULL,ledger TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS account_passkeys(
        id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        cid TEXT UNIQUE NOT NULL,pub BLOB NOT NULL,counter INTEGER NOT NULL,label TEXT NOT NULL,
        created INTEGER NOT NULL,used INTEGER) STRICT;
      CREATE INDEX IF NOT EXISTS key_owner ON account_passkeys(owner)`);
    // Revocations survive restoring an old grants snapshot. Never recreate a missing ledger for an existing site.
    if(!db.prepare('PRAGMA table_info(account_passkey_site)').all().some(x=>x.name==='floor'))
      db.exec('ALTER TABLE account_passkey_site ADD COLUMN floor INTEGER NOT NULL DEFAULT 0');
    const meta=db.prepare('SELECT * FROM account_passkey_site').get();
    const file=path+'.revocations';
    check(!meta||meta.origin===site&&existsSync(file),'Passkey site or revocation ledger mismatch');
    this.ledger=new DatabaseSync(file);
    try{
      this.ledger.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS identity(id TEXT PRIMARY KEY) STRICT; CREATE TABLE IF NOT EXISTS revoked(id TEXT PRIMARY KEY) STRICT');
      let id=this.ledger.prepare('SELECT id FROM identity').get()?.id;
      if(!id&&!meta){id=secret();this.ledger.prepare('INSERT INTO identity VALUES(?)').run(id)}
      check(id&&(!meta||meta.ledger===id),'Wrong passkey revocation ledger');
      const size=this.ledger.prepare('SELECT count(*) n FROM revoked').get()!.n;
      check(!meta||Number(size)>=Number(meta.floor),'Stale passkey revocation ledger');
      if(!meta)db.prepare('INSERT INTO account_passkey_site VALUES(1,?,?,?)').run(site,id,size);
      else db.prepare('UPDATE account_passkey_site SET floor=?').run(size);
      const drop=db.prepare('DELETE FROM account_passkeys WHERE id=?');
      const logout=db.prepare('DELETE FROM account_sessions WHERE owner=?');
      // An older main snapshot may also contain a used recovery code and the former login address.
      for(const {id,recovery} of db.prepare('SELECT id,recovery FROM accounts WHERE recovery IS NOT NULL').iterate()){
        if(this.retired(String(id),String(recovery)))logout.run(id);
      }
      for(const {id,owner} of db.prepare('SELECT id,owner FROM account_passkeys').all()){
        if(this.ledger.prepare('SELECT 1 FROM revoked WHERE id=?').get(id)){
          logout.run(owner);
          drop.run(id);
        }
      }
    }catch(e){this.ledger.close();throw e}
  }
  close(){this.flows.clear();this.ledger.close()}
  list(owner:string){
    return this.db.prepare('SELECT id,label,created,used FROM account_passkeys WHERE owner=? ORDER BY created,id').all(owner);
  }
  private version(owner:string){
    return this.list(owner).map(k=>k.id).join('.');
  }
  private record(id:string){
    this.ledger.prepare('INSERT OR IGNORE INTO revoked VALUES(?)').run(id);
    this.db.prepare('UPDATE account_passkey_site SET floor=?').run(this.ledger.prepare('SELECT count(*) n FROM revoked').get()!.n);
  }
  private retired(owner:string,digest:string){
    return this.ledger.prepare('SELECT 1 FROM revoked WHERE id=?').get(hash('recovery:'+owner+':'+digest));
  }
  checkAccount(owner:string,digest:string|null){
    check(!digest||!this.retired(owner,digest),'账号恢复记录与当前备份不一致，请联系管理员核对',403);
  }
  retireRecovery(owner:string){
    const old=this.db.prepare('SELECT recovery FROM accounts WHERE id=?').get(owner)?.recovery;
    if(typeof old!=='string')return;
    this.checkAccount(owner,old);
    this.record(hash('recovery:'+owner+':'+old));
  }
  private drop(owner:string,id:string){
    this.record(id);
    this.db.prepare('DELETE FROM account_passkeys WHERE owner=? AND id=?').run(owner,id);
  }
  recover(owner:string){
    for(const key of this.list(owner))this.drop(owner,String(key.id));
    for(const [id,f] of this.flows)if(f.owner===owner)this.flows.delete(id);
  }
  expireFlows(now:number){
    for(const [id,f] of this.flows)if(f.expires<=now)this.flows.delete(id);
  }
  async begin(p:Body,user?:Actor,ip?:string){
    check(typeof p.purpose==='string','验证用途无效');
    const purpose=p.purpose;
    const isLogin=!user;
    check(user?!!user.email&&protectedActions.includes(purpose):purpose==='keyLogin','验证用途无效');
    const now=Date.now();
    let poolCount=0,ipCount=0,ownerCount=0;
    this.expireFlows(now);
    for(const f of this.flows.values()){
      if(f.isLogin===isLogin)poolCount++;
      if(isLogin&&ip&&f.ip===ip)ipCount++;
      if(!isLogin&&f.owner===user.id)ownerCount++;
    }
    if(isLogin){
      check(poolCount<maxLoginFlows,'正在验证的请求过多，请稍后再试',429);
      if(ip)check(ipCount<maxFlowsPerIp,'正在验证的请求过多，请稍后再试',429);
    }else{
      check(poolCount<maxAuthFlows&&ownerCount<maxFlowsPerOwner,'正在验证的请求过多，请稍后再试',429);
    }
    const keys=user?this.db.prepare('SELECT id,cid,label FROM account_passkeys WHERE owner=? ORDER BY created,id').all(user.id):[];
    const set=keys.map(k=>k.id).join('.');
    const add=purpose==='keyAdd',edit=purpose==='keyRename'||purpose==='keyDelete';
    check(!user||keys.length||add,'请重新载入账号',409);
    check(!add||keys.length<8,'最多可添加 8 把密钥');
    const target=edit?keys.find(k=>k.id===p.id):undefined;
    check(!edit||target,'找不到这把密钥',409);
    const options:Options={purpose};
    if(target)options.name=String(target.label);
    // Reserve capacity before generation yields. No handle leaves this method until ready.
    const verifier=secret(),id=hash(verifier);
    this.flows.set(id,{options,owner:user?.id,sid:user?.sid,ip:isLogin?ip:undefined,isLogin,
      expires:now+lifetime,set,target:target?String(target.id):undefined});
    try{
      const ids=keys.map(k=>({id:String(k.cid)}));
      if(!add||keys.length)options.get=await generateAuthenticationOptions({
        rpID:this.rpID,userVerification:'required',timeout:90000,allowCredentials:ids.length?ids:undefined,
      });
      if(user&&add)options.create=await generateRegistrationOptions({
        rpName:'SyncStage',rpID:this.rpID,userID:Buffer.from(user.id,'hex'),userName:user.handle,
        userDisplayName:user.handle,timeout:90000,excludeCredentials:ids,attestationType:'none',
        authenticatorSelection:{residentKey:'required',userVerification:'required'},
      });
      check(this.flows.has(id),expired,410);
      return {id,verifier};
    }catch(error){
      this.flows.delete(id);
      throw error;
    }
  }
  routes(app:FastifyInstance){
    app.get('/passkey',async(_,reply)=>{
      const nonce=secret();
      return reply.headers({'Cache-Control':'no-store','Referrer-Policy':'no-referrer',
        'Cross-Origin-Opener-Policy':'same-origin','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"})
        .type('text/html; charset=utf-8').send(passkeyPage(nonce));
    });
    app.post('/passkey/browser',{bodyLimit:32768},async(req,reply)=>{
      reply.header('Cache-Control','no-store');
      const p=req.body as Body;
      if(req.headers.origin!==this.origin||req.headers['content-type']!=='application/json'||!valid(p?.id))
        return reply.code(403).send({error:failed});
      const flow=this.flows.get(p.id);
      if(!flow||flow.ticket||flow.expires<=Date.now())return reply.code(410).send({error:expired});
      if(p.action==='options')return flow.options;
      if(p.action!=='answer'||!!p.auth!==!!flow.options.get||!!p.registration!==!!flow.options.create)
        return reply.code(400).send({error:failed});
      // A browser response alone never commits a change or gets an account session.
      flow.auth=p.auth as AuthenticationResponseJSON|undefined;
      flow.registration=p.registration as RegistrationResponseJSON|undefined;
      flow.ticket=secret();
      return {ticket:flow.ticket};
    });
  }
  async verify(p:Body,user?:Actor){
    const {verifier,ticket}=p;
    check(valid(verifier)&&valid(ticket),failed,403);
    const id=hash(verifier),f=this.flows.get(id);
    check(f&&f.expires>Date.now()&&f.ticket===ticket&&f.options.purpose===p.action&&f.sid===user?.sid
      &&f.owner===user?.id&&(!f.target||f.target===p.id),expired,403);
    this.flows.delete(id);
    const common={expectedOrigin:this.origin,expectedRPID:this.rpID,requireUserVerification:true};
    let auth:Key|undefined,counter=0,created:WebAuthnCredential|undefined;
    try{
      if(f.options.get){
        const response=f.auth!;
        auth=this.db.prepare('SELECT * FROM account_passkeys WHERE cid=?').get(response.id) as unknown as Key;
        check(auth&&(!user||auth.owner===user.id)&&(!user?!!response.response.userHandle:true),failed,403);
        if(response.response.userHandle)check(response.response.userHandle===Buffer.from(auth.owner,'hex').toString('base64url'),failed,403);
        const result=await verifyAuthenticationResponse({...common,response,expectedChallenge:f.options.get.challenge,
          credential:{id:auth.cid,publicKey:new Uint8Array(auth.pub),counter:auth.counter}});
        check(result.verified,failed,403);
        counter=result.authenticationInfo.newCounter;
      }
      if(f.options.create){
        const result=await verifyRegistrationResponse({...common,response:f.registration!,expectedChallenge:f.options.create.challenge});
        check(result.verified,failed,403);
        created=result.registrationInfo.credential;
      }
    }catch{throw new Refusal(403,failed)}
    const owner=user?.id??auth?.owner;
    check(owner,failed,403);
    return {owner,commit:()=>{
      // Called synchronously in the account transaction, after repeating session validation.
      check(f.expires>Date.now()&&(!user||this.version(owner)===f.set),expired,409);
      if(auth){
        check(!this.ledger.prepare('SELECT 1 FROM revoked WHERE id=?').get(auth.id),failed,403);
        check(this.db.prepare('UPDATE account_passkeys SET used=?,counter=? WHERE id=? AND owner=? AND counter=?')
          .run(Date.now(),counter,auth.id,owner,auth.counter).changes,failed,403);
      }
      if(created||p.action==='keyRename'){
        const name=typeof p.name==='string'?p.name.trim():'';
        check(name&&name.length<=32&&!/[\p{Cc}\p{Cf}]/u.test(name),'请输入 1～32 个字符的密钥名称');
        if(created){
          check(!this.db.prepare('SELECT 1 FROM account_passkeys WHERE cid=?').get(created.id),'密钥已登记',409);
          this.db.prepare('INSERT INTO account_passkeys VALUES(?,?,?,?,?,?,?,NULL)')
            .run(secret(),owner,created.id,created.publicKey,created.counter,name,Date.now());
        }else this.db.prepare('UPDATE account_passkeys SET label=? WHERE owner=? AND id=?').run(name,owner,f.target!);
      }else if(p.action==='keyDelete')this.drop(owner,f.target!);
    }};
  }
}
