import {seedLegacy} from './legacyAccountFixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {DatabaseSync,backup} from 'node:sqlite';
import {DeviceAccess} from '../dist/deviceAccess.js';
import {createCoordinator} from '../dist/coordinator.js';
import {encryptJsonPayload,generateRandomPassphrase} from '../../web/src/utils/e2eeCrypto.ts';

const random=()=>randomBytes(32).toString('hex');
const hash=s=>createHash('sha256').update(s).digest('hex');
const profile={nickname:'晚场',teamId:'furia',avatar:{hairStyle:6,role:'host'}};
const a='guest@example.test',b='other@example.test',c='third@example.test';
async function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'ss-mail-'));
  const dbPath=join(root,'grants.sqlite'),access=random(),letters=[];
  const transport={key:randomBytes(32),async send(m){letters.push(m)}};
  const opts={access,deviceDb:dbPath,accountMode:'closed'};
  const open=()=>createCoordinator({...opts,accountMail:transport});
  let app=await open();
  const db=new DatabaseSync(dbPath),grants=new DeviceAccess(dbPath);
  t.after(async()=>{await app.close();db.close();grants.close();rmSync(root,{recursive:true,force:true})});
  const keyCheck=await encryptJsonPayload(generateRandomPassphrase(),{lab:1});
  const post=(url,payload,s)=>app.inject({method:'POST',url,payload,headers:{'x-syncstage-version':'5.3.0',...(s?{authorization:'Bearer '+s}:{})}});
  const call=(action,p={},s)=>post('/api/account',{action,...p},s);
  const room=(s,p={})=>post('/api/rooms',{...profile,keyCheck,...p},s);
  function back(){db.exec('UPDATE account_mail_usage SET at=at-61000')}
  async function code(purpose,email,s){
    back();
    const r=await call('sendCode',{purpose,email},s);
    assert.equal(r.statusCode,200);
    const value=letters.at(-1).text.match(/[0-9]{6}/)[0];
    assert(!r.body.includes(value));
    return value;
  }
  function invite(ms=86400000){
    const ticket='SSA-'+random();
    db.prepare('INSERT INTO account_invites VALUES(?,?)').run(hash(ticket),Date.now()+ms);
    return ticket;
  }
  async function login(email,invitation,extra={}){
    const pin=await code('emailLogin',email);
    return call('emailLogin',{email,code:pin,invitation,...profile,...extra});
  }
  const enable=()=>db.exec("UPDATE account_policy SET mode='invite'");
  return {opts,call,room,grants,db,code,login,enable,invite,letters,access,transport,
    restart:async()=>{await app.close();app=await open()}};
}

test('closed by default, one-use signup, no legacy bypass and no grant on registration',async t=>{
  const {call,login,enable,invite,db,room,access,grants}=await fixture(t);
  assert.equal((await login(a)).statusCode,403);
  enable();
  assert.equal((await call('register',{handle:'eligible',password:random()})).statusCode,403);
  assert.equal((await login(a)).statusCode,403);
  assert.equal((await login(b,invite(-1))).statusCode,403);
  const grant=grants.issue('host');
  assert.equal((await login(c,grant.code)).statusCode,403);
  const i=invite();
  assert.equal((await login(a,i,{nickname:' '})).statusCode,400);
  const signed=(await login(a.toUpperCase(),i)).json();
  assert.equal(signed.account.profile.teamId,'furia');
  assert.equal(signed.account.profile.avatar.hairStyle,6);
  assert.equal(signed.account.profile.avatar.role,undefined);
  assert.equal(signed.account.email,a);
  assert.equal(signed.account.hasPassword,false);
  assert.equal(signed.account.links.length,0);
  assert.equal((await login(b,i)).statusCode,403);
  assert.equal((await room(signed.token,{access})).statusCode,403);
  assert.equal((await room('',{access})).statusCode,403);
  assert.equal((await room('',{device:random(),invitation:grant.code})).statusCode,403);
  db.exec("UPDATE account_policy SET mode='closed'");
  assert.equal((await login(a)).json().account.id,signed.account.id);
  assert.equal((await call('login',{handle:signed.account.handle,password:random()})).statusCode,403);
});
test('system-issued identity survives duplicate nicknames, rename and recovery',async t=>{
  const {enable,login,invite,db,call,code}=await fixture(t);enable();
  const first=(await login(a,invite(),{id:'chosen',handle:'chosen'})).json();
  const second=(await login(b,invite())).json();
  const {id,handle,revision}=first.account;
  assert.match(id,/^[a-f0-9]{32}$/);
  assert.match(handle,/^ss_[a-f0-9]{14}$/);
  assert.notEqual(handle,second.account.handle);
  assert.equal(first.account.profile.nickname,second.account.profile.nickname);
  assert.throws(()=>db.prepare("UPDATE accounts SET handle='other' WHERE id=?").run(id),/immutable/);
  const next=(await call('profile',{...profile,nickname:'夜场',revision,id:second.account.id,handle:'other'},first.token)).json();
  assert.equal(next.account.id,id);
  assert.equal(next.account.handle,handle);
  assert.equal(next.account.profile.nickname,'夜场');
  const recovered=(await call('recoverEmail',{email:c,recovery:first.recovery,code:await code('recoverEmail',c)})).json();
  assert.equal(recovered.account.id,id);
  assert.equal(recovered.account.handle,handle);
  assert.equal(recovered.account.profile.nickname,'夜场');
});
test('host follows UID across sessions, revoked, expired or stolen grants cannot open rooms',async t=>{
  const {enable,login,invite,grants,room,call,code,db}=await fixture(t);enable();
  const one=(await login(a,invite())).json(),two=(await login(a)).json();
  const outsider=(await login(b,invite())).json();
  const grant=grants.issue('host');
  const link=async (s,email)=>call('link',{invitation:grant.code,code:await code('link',email,s)},s);
  assert.equal((await link(one.token,a)).statusCode,200);
  assert.equal((await link(outsider.token,b)).statusCode,403);
  assert.equal((await room(two.token)).statusCode,200);
  assert.equal((await room(outsider.token,{id:one.account.id})).statusCode,403);
  assert.equal((await call('unlink',{id:grant.id},one.token)).statusCode,403);
  db.prepare('UPDATE grants SET expires=0 WHERE id=?').run(grant.id);
  assert.equal((await room(one.token)).statusCode,403);
  grants.revoke(grant.id);
  assert.equal((await room(two.token)).statusCode,403);
  const device=random();assert(grants.allow(device,grants.issue('old').code));
  assert.equal((await room('',{device})).statusCode,403);
  assert.equal((await call('link',{device,code:await code('link',a,one.token)},one.token)).statusCode,200);
  assert(!grants.allow(device));
  assert.equal((await room(two.token)).statusCode,200);
  assert.equal((await call('logout',{},two.token)).statusCode,200);
  assert.equal((await room(two.token)).statusCode,403);
});
test('OTP purpose, expiry, attempts, single use, send failures and persistent quotas',async t=>{
  const {call,db,enable,invite,code,restart,transport}=await fixture(t);enable();
  const send=email=>call('sendCode',{purpose:'emailLogin',email});
  const challenge=await code('emailLogin',a);
  assert.equal((await send(a)).statusCode,429);
  const check=(pin)=>call('emailLogin',{email:a,code:pin,invitation:invite()});
  for(let i=0;i<5;i++)assert.equal((await check('invalid')).statusCode,403);
  assert.equal((await check(challenge)).statusCode,403);
  const old=await code('emailLogin',a),clock=Date.now;
  try{Date.now=()=>clock()+301000;assert.equal((await check(old)).statusCode,403)}finally{Date.now=clock}
  const next=await code('emailLogin',a);
  assert.equal((await call('recoverEmail',{email:a,code:next})).statusCode,403);
  const signed=await check(next);assert.equal(signed.statusCode,200);
  assert.equal((await check(next)).statusCode,403);
  await restart();
  assert.equal((await send(a)).statusCode,429);
  transport.send=async()=>{throw Error('sensitive')};
  const failed=await send(b);
  assert.equal(failed.statusCode,503);assert(!failed.body.includes('sensitive'));
  db.exec("UPDATE account_policy SET budget=10");
  for(let i=0;i<3;i++)await send('extra'+i+'@example.test');
  assert.equal((await send(c)).statusCode,429);
  assert(!JSON.stringify(db.prepare('SELECT * FROM account_mail_usage').all()).includes(a));
});
test('trusted resume rotates token, respects inactivity and 365-day absolute expiry',async t=>{
  const {enable,login,invite,call,db,restart}=await fixture(t);enable();
  const s=(await login(a,invite(),{trusted:true})).json();
  const normal=(await login(a)).json();
  const age=days=>db.prepare('UPDATE account_sessions SET seen=?').run(Date.now()-days*86400000);
  age(8);await restart();
  assert.equal((await call('me',{},normal.token)).statusCode,401);
  const r=(await call('me',{rotate:true},s.token)).json();
  assert(r.token&&r.token!==s.token);
  assert.equal((await call('me',{},s.token)).statusCode,401);
  assert.equal((await call('me',{},r.token)).statusCode,200);
  age(91);assert.equal((await call('me',{},r.token)).statusCode,401);
  const fresh=(await login(a,null,{trusted:true})).json();
  db.exec('UPDATE account_sessions SET expires=0');
  assert.equal((await call('me',{},fresh.token)).statusCode,401);
});
test('snapshot preserves account ownership, closing invitations and clearing sessions blocks rollback access',async t=>{
  const {opts,enable,login,invite,code,call,grants,db}=await fixture(t);
  enable();
  const signed=(await login(a,invite(),{trusted:true})).json();
  const grant=grants.issue('host');
  assert.equal((await call('link',{code:await code('link',a,signed.token),invitation:grant.code},signed.token)).statusCode,200);
  const copy=opts.deviceDb+'.restored';
  await backup(db,copy);
  const restored=new DatabaseSync(copy);
  try{
    assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(restored.prepare('SELECT owner FROM account_links WHERE grant_id=?').get(grant.id).owner,signed.account.id);
    assert.equal(restored.prepare('SELECT count(*) n FROM account_trust').get().n,1);
    restored.exec("PRAGMA foreign_keys=ON; BEGIN; UPDATE account_policy SET mode='closed'; DELETE FROM account_invites; DELETE FROM account_sessions; COMMIT");
    assert.equal(restored.prepare('SELECT count(*) n FROM account_trust').get().n,0);
    assert.deepEqual(restored.prepare('PRAGMA foreign_key_check').all(),[]);
  }finally{restored.close()}
  await assert.rejects(createCoordinator({...opts,deviceDb:copy}),/requires the configured email connector/);
});
test('two users racing one invitation, unique addresses and notification failure after commit',async t=>{
  const {enable,invite,login,code,call,db,transport}=await fixture(t);
  enable();
  const invitation=invite();
  const codes=await Promise.all([a,b].map(email=>code('emailLogin',email)));
  transport.send=async()=>{throw Error('delivery')};
  const responses=await Promise.all([a,b].map((email,i)=>call('emailLogin',{email,code:codes[i],invitation})));
  assert.deepEqual(responses.map(r=>r.statusCode).sort(),[200,403]);
  const success=responses.find(r=>r.statusCode===200).json();
  assert.equal(success.noticeFailed,true);
  assert.equal(db.prepare('SELECT count(*) n FROM accounts').get().n,1);
  assert.equal((await call('me',{},success.token)).statusCode,200);
});
test('recovery commits and revokes old access even when the security notice has no receipt',async t=>{
  const {enable,invite,login,call,code,transport,letters}=await fixture(t);
  enable();
  const first=(await login(a,invite())).json();
  const active=(await login(a)).json();
  const pin=await code('recoverEmail',a);
  assert.equal(letters.length,5);
  const send=transport.send;
  let attempts=0;
  transport.send=async()=>{attempts++;throw Error('network interrupted')};
  const payload={email:a,code:pin,recovery:first.recovery};
  const reply=await call('recoverEmail',payload);
  assert.equal(reply.statusCode,200);
  const restored=reply.json();
  assert.equal(restored.noticeFailed,true);
  assert.equal(restored.account.id,first.account.id);
  assert.ok(restored.recovery&&restored.recovery!==first.recovery);
  assert.equal((await call('me',{},first.token)).statusCode,401);
  assert.equal((await call('me',{},active.token)).statusCode,401);
  assert.equal((await call('me',{},restored.token)).statusCode,200);
  assert.equal((await call('recoverEmail',payload)).statusCode,403);
  assert.equal(attempts,1);
  transport.send=send;
  const recover=async recovery=>call('recoverEmail',{email:a,recovery,code:await code('recoverEmail',a)});
  assert.equal((await recover(first.recovery)).statusCode,403);
  assert.equal((await recover(restored.recovery)).statusCode,200);
});
test('legacy password migration, two-address verification, recovery rotation and full revocation',async t=>{
  const {opts,enable,login,invite,call,db,code,letters}=await fixture(t);
  const creds={handle:'test_pass',password:random()};
  seedLegacy(db,{...profile,...creds});
  const s=(await call('login',creds)).json();
  const bound=(await call('changeEmail',{email:a,password:creds.password,newCode:await code('bindEmail',a,s.token)},s.token)).json();
  assert.equal(bound.account.id,s.account.id);
  assert.equal((await call('me',{},s.token)).statusCode,401);
  const replacement=(await call('recoveryKey',{code:await code('recoveryKey',a,bound.token)},bound.token)).json();
  assert(replacement.recovery&&replacement.recovery!==bound.recovery);
  const second=(await login(a)).json();
  const token=replacement.token;
  const proof=await code('changeEmail',a,token);
  assert.equal((await call('changeEmail',{email:b,newCode:await code('bindEmail',b,second.token),code:proof},second.token)).statusCode,403);
  const changed=(await call('changeEmail',{email:b,newCode:await code('bindEmail',b,token),code:proof},token)).json();
  assert.equal(changed.account.email,b);
  assert.equal((await call('me',{},second.token)).statusCode,401);
  const recover=async recovery=>call('recoverEmail',{email:c,code:await code('recoverEmail',c),recovery});
  assert.equal((await recover(replacement.recovery)).statusCode,403);
  const restored=(await recover(changed.recovery)).json();
  assert.equal(restored.account.id,s.account.id);
  assert.equal(restored.account.email,c);
  assert(!restored.account.hasPassword);
  assert.equal((await recover(changed.recovery)).statusCode,403);
  assert.equal((await call('me',{},changed.token)).statusCode,401);
  assert.equal((await call('login',creds)).statusCode,403);
  assert(!JSON.stringify(db.prepare('SELECT * FROM accounts').all()).includes(restored.recovery));
  assert(letters.some(x=>x.to===b&&x.text.includes('账号已恢复')));
  enable();assert.equal((await login(a,invite())).statusCode,200);
});
