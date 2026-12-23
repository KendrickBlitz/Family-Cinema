import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {renameSync,copyFileSync} from 'node:fs';
import {setup} from './passkeyFixture.mjs';
import {DatabaseSync} from 'node:sqlite';
import {createCoordinator} from '../dist/coordinator.js';
import {directMail} from '../dist/directMail.js';
import {MailGate} from '../dist/accountMail.js';

const rand=()=>randomBytes(32).toString('hex');
const digest=s=>createHash('sha256').update(s).digest('hex');
const env={LAB_DM_STAGE:'live',LAB_MAIL_PROVIDER:'directmail',LAB_DM_FROM:'cinema@example.test',LAB_DM_ACCESS_ID:'mock',LAB_DM_ACCESS_SECRET:rand(),LAB_MAIL_KEY:rand()};
test('DirectMail is explicit, separate secrets and fixed endpoint, no implicit cloud account',()=>{
  assert.equal(directMail({}),undefined);
  assert.throws(()=>directMail({...env,LAB_DM_ACCESS_SECRET:env.LAB_MAIL_KEY}));
  assert.throws(()=>directMail({...env,LAB_MAIL_PROVIDER:'other'}));
  assert.throws(()=>directMail({...env,LAB_DM_FROM:'a@example.test,b@example.test'}));
  assert.equal(directMail(env).key.length,32); // construct SDK without dispatch
});
test('Pilot needs an explicit allowlist and cannot silently broaden or consume quota for other recipients',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const pilot={...env,LAB_DM_STAGE:'pilot'};
  assert.throws(()=>directMail(pilot));
  assert.throws(()=>directMail({...env,LAB_DM_STAGE:undefined}));
  assert.throws(()=>directMail({...env,LAB_DM_PILOT_TO:'pilot@example.test'}));
  const sent=[],alerts=[];
  const delivery=directMail({...pilot,LAB_DM_PILOT_TO:'Pilot@example.test'},{
    async singleSendMailWithOptions(m){ sent.push(m.toAddress);return {statusCode:200,body:{requestId:'mock'}} }
  },()=>{});
  delivery.budgetWarning=p=>alerts.push(p);
  const gate=new MailGate(db,delivery);
  db.exec("UPDATE account_policy SET budget=10");
  await assert.rejects(gate.issue('outsider@example.test','emailLogin','emailLogin','127.0.0.1'),{status:403});
  assert.equal(await gate.notice('other@example.test','test'),false);
  for(let i=0;i<10;i++)assert.equal(await gate.notice('pilot@example.test','test'),true);
  assert.deepEqual(alerts,[80,90,100]);
  assert.equal(await gate.notice('pilot@example.test','test'),false);
  assert.deepEqual(sent,Array(10).fill('pilot@example.test'));
});
test('DirectMail send options, accepted, throttled, timeout and refusal count once and do not leak',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const log=[],calls=[];
  const responses=[{statusCode:200,body:{requestId:'mock'}},{statusCode:429},{code:'ETIMEDOUT'},{statusCode:403},{},
    {name:'RequestTimeoutError'},{code:'ECONNRESET'},{statusCode:503},{statusCode:200,body:{}}];
  const count=responses.length;
  assert.throws(()=>directMail(env,{}),/Live delivery/);
  const destinations=responses.map((_,i)=>'movie'+i+'@example.test');
  const adapter=directMail({...env,LAB_DM_STAGE:'pilot',LAB_DM_PILOT_TO:destinations.join(',')},{async singleSendMailWithOptions(req,runtime){
    req.validate();calls.push({req,runtime});
    const result=responses.shift();
    if(!result.body)throw {...result,message:req.textBody};
    return result;
  }},x=>log.push(x));
  const gate=new MailGate(db,adapter);
  for(let i=0;i<count;i++){
    const dest='movie'+i+'@example.test';
    const send=gate.issue(dest,'emailLogin','emailLogin','127.0.0.1');
    if(!i)await send;else await assert.rejects(send,/邮件未能发出/);
    const {req,runtime}=calls[i];
    assert.equal(runtime.autoretry,false);assert.equal(runtime.maxAttempts,1);
    assert.equal(req.toAddress,dest);assert.equal(req.addressType,1);assert.equal(req.accountName,env.LAB_DM_FROM);
    const verify=()=>gate.consume(dest,'emailLogin',req.textBody.match(/[0-9]{6}/)[0]);
    if(i)assert.throws(verify);else verify();
  }
  assert.deepEqual(log,['accepted','limited','timeout','rejected','unknown','timeout','network','unavailable','unknown']);
  const rows=db.prepare('SELECT * FROM account_mail_usage ORDER BY rowid').all();
  assert.deepEqual(rows.map(x=>x.outcome),log);
  assert.ok(rows.every(row=>row.elapsed>=0));
  assert.ok(!JSON.stringify(rows).includes('example.test'));
  for(const {req} of calls)assert.ok(!JSON.stringify(rows).includes(req.textBody));
  assert.equal(db.prepare('SELECT count(*) n FROM account_mail_usage').get().n,count);
});

test('pause, repeated clicks, reserved security headroom, 24h reset and old ledgers',async t=>{
  const db=new DatabaseSync(':memory:'); t.after(()=>db.close());
  db.exec("CREATE TABLE account_mail_usage(at INTEGER NOT NULL,dest TEXT NOT NULL,source TEXT NOT NULL,kind TEXT NOT NULL) STRICT");
  db.prepare("INSERT INTO account_mail_usage VALUES(?, 'a','b','login')").run(Date.now());
  let paused=true,sends=0;
  const warnings=[];
  const gate=new MailGate(db,{key:randomBytes(32),paused:()=>paused,budgetWarning:x=>warnings.push(x),async send(){sends++}});
  assert.equal(db.prepare('SELECT outcome FROM account_mail_usage').get().outcome,'legacy');
  db.exec('UPDATE account_policy SET budget=10');
  const issue=(n,kind='emailLogin')=>gate.issue('lab'+n+'@example.test',kind,kind,'127.0.0.1');
  await assert.rejects(issue(1),{status:503});
  assert.equal(await gate.notice('lab@example.test','paused'),false);
  assert.equal(sends,0);
  paused=false;
  const same=await Promise.allSettled([issue(1),issue(1),issue(1)]);
  assert.equal(same.filter(x=>x.status==='fulfilled').length,1);
  for(let i=2;i<=7;i++)await issue(i);
  await assert.rejects(issue(8),{status:429});
  await issue(8,'recoverEmail');
  await assert.rejects(issue(9,'recoverEmail'),{status:429});
  assert.equal(await gate.notice('lab@example.test','recovery'),true);
  assert.equal(await gate.notice('lab@example.test','exhausted'),false);
  assert.deepEqual(warnings,[80,90,100]);assert.equal(sends,9);
  db.exec('UPDATE account_mail_usage SET at=at-86401000');
  await issue(1);
  assert.equal(db.prepare('SELECT count(*) n FROM account_mail_usage').get().n,1);
});

test('WebAuthn origin, scope, expired challenge, no session in browser, no enrollment without proof',async t=>{
  const {app,user,call,browser,code}=await setup(t);
  const page=await app.inject('/passkey');
  assert.match(page.headers['content-security-policy'],/frame-ancestors 'none'/);
  assert.equal(page.headers['cache-control'],'no-store');
  assert.equal((await call('keyBegin',{purpose:'keyAdd'},user.token)).statusCode,403);
  const {id,verifier}=(await call('keyBegin',{purpose:'keyAdd',code:await code('keyAdd',user.token)},user.token)).json();
  assert.equal(digest(verifier),id);
  assert.equal((await browser('options',id,{},'http://localhost:3408')).statusCode,403);
  const options=(await browser('options',id)).json();
  assert.equal(options.create.authenticatorSelection.userVerification,'required');
  assert.equal(options.create.rp.id,'localhost');
  assert.ok(!JSON.stringify(options).includes(verifier));
  const {ticket}=(await browser('answer',id,{registration:{}})).json();
  assert.ok(ticket);
  assert.equal((await browser('answer',id,{registration:{}})).statusCode,410);
  assert.equal((await call('keyLogin',{verifier,ticket})).statusCode,403);
  assert.equal((await call('keyAdd',{verifier,ticket,name:'手机'},user.token)).statusCode,403);
  assert.deepEqual((await call('me',{},user.token)).json().account.passkeys,[]);
  const login=(await call('keyBegin',{purpose:'keyLogin'})).json();
  const now=Date.now();t.mock.method(Date,'now',()=>now+200000);
  assert.equal((await browser('options',login.id)).statusCode,410);
});
test('Recovery with the original mailbox races once, keeps UID, drops sessions and invalidates stale login and recovery codes',async t=>{
  const {user,call,code,letters,params}=await setup(t);
  const email='movie@example.test';
  const pending=await code('emailLogin',null,email);
  const pin=await code('recoverEmail',null,email);
  const before=letters.length;
  const results=await Promise.all([1,2].map(()=>call('recoverEmail',{recovery:user.recovery,email,code:pin})));
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,403]);
  const success=results.find(r=>r.statusCode===200).json();
  assert.equal(success.account.id,user.account.id);
  assert.notEqual(success.recovery,user.recovery);
  assert.equal(letters.length-before,1);
  assert.equal((await call('me',{},user.token)).statusCode,401);
  assert.equal((await call('emailLogin',{email,code:pending})).statusCode,403);
  assert.equal((await call('recoverEmail',{email,code:await code('recoverEmail'),recovery:user.recovery})).statusCode,403);
  const next='other@example.test',proof=await code('recoverEmail',null,next);
  params.accountMail.send=async()=>{throw Error('mock unavailable')};
  const changed=(await call('recoverEmail',{email:next,code:proof,recovery:success.recovery})).json();
  assert.equal(changed.account.id,user.account.id);
  assert.equal(changed.noticeFailed,true);
  assert.equal((await call('me',{},success.token)).statusCode,401);
  assert.equal((await call('me',{},changed.token)).statusCode,200);
});
test('Restoring a superseded main DB cannot restore the former email or recovery code',async t=>{
  const {call,user,code,restore}=await setup(t);
  const rollback=await restore();
  const next='new@example.test';
  assert.equal((await call('recoverEmail',{email:next,code:await code('recoverEmail',null,next),recovery:user.recovery})).statusCode,200);
  await rollback();
  assert.equal((await call('me',{},user.token)).statusCode,401);
  assert.equal((await call('emailLogin',{email:'movie@example.test',code:await code('emailLogin')})).statusCode,403);
  assert.equal((await call('recoverEmail',{email:next,code:await code('recoverEmail',null,next),recovery:user.recovery})).statusCode,403);
});
test('Reject a ledger older than the recorded revocation floor',async t=>{
  const {params,user,app,code,call}=await setup(t);
  const path=params.deviceDb+'.revocations';
  copyFileSync(path,path+'.old');
  assert.equal((await call('recoveryKey',{code:await code('recoveryKey',user.token)},user.token)).statusCode,200);
  await app.close();
  copyFileSync(path+'.old',path);
  await assert.rejects(createCoordinator(params),/Stale passkey/);
});
test('Passkey database refuses disabled configuration, different origin and missing revocations',async t=>{
  const {params,app}=await setup(t);
  await app.close();
  await assert.rejects(createCoordinator({...params,passkeyOrigin:undefined}),/configuration required/);
  await assert.rejects(createCoordinator({...params,passkeyOrigin:'https://other.example.test'}),/mismatch/);
  renameSync(params.deviceDb+'.revocations',params.deviceDb+'.old');
  await assert.rejects(createCoordinator(params),/mismatch/);
});
