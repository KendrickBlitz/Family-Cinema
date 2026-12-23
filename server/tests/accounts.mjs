import {seedLegacy} from './legacyAccountFixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {DatabaseSync,backup} from 'node:sqlite';
import {DeviceAccess} from '../dist/deviceAccess.js';
import {createCoordinator} from '../dist/coordinator.js';

const token=()=>randomBytes(32).toString('hex');
const account=()=>({handle:'SS_'+token().slice(0,7),password:token(),nickname:'晚场',teamId:'furia',
  avatar:{eyes:3,hairStyle:6,eyewear:'sun',userId:'ignored',role:'host'},label:'Laptop'});
async function lab(t){
  const dir=mkdtempSync(join(tmpdir(),'cinema-account-'));
  const path=join(dir,'grants.sqlite');
  const grants=new DeviceAccess(path);
  const device=token(), invite=grants.issue('studio',0);
  assert(grants.allow(device,invite.code));
  const app=await createCoordinator({deviceDb:path,access:token(),accountMode:'closed'});
  const db=new DatabaseSync(path);
  const servers=[app];
  t.after(async()=>{
    for(const api of servers)await api.close();
    db.close();grants.close();rmSync(dir,{recursive:true,force:true});
  });
  function call(action,p={},auth='',headers={}){
    return app.inject({method:'POST',url:'/api/account',payload:{action,...p},headers:{'x-syncstage-version':'5.3.0',...headers,...(auth?{authorization:'Bearer '+auth}:{})}});
  }
  return {call,app,dir,db,grants,device,invite,servers};
}

test('account endpoints require the account client version, even for policy', async t=>{
  const {app,call}=await lab(t);
  const missing=await app.inject({method:'POST',url:'/api/account',payload:{action:'policy'}});
  assert.equal(missing.statusCode,426);
  assert.equal((await call('policy',{},'',{'x-syncstage-version':'5.2.0'})).statusCode,426);
  assert.equal((await call('policy')).statusCode,200);
});

test('upgrade preserves grants; legacy account, snapshot restore, rollback to previous coordinator',async t=>{
  const {call,dir,db,grants,device,invite}=await lab(t);
  const p=account();
  assert.equal((await call('register',p)).statusCode,403);
  seedLegacy(db,p,invite.id);
  const r=await call('login',p);
  assert.equal(r.statusCode,200);
  assert.equal(r.headers['cache-control'],'no-store');
  const {account:u,token:s}=r.json();
  assert.equal(u.handle,p.handle.toLowerCase());
  assert.equal(u.links[0].id,invite.id);
  assert.equal(u.profile.avatar.eyes,3);
  assert.equal(u.profile.avatar.role,undefined);
  assert(!JSON.stringify(u).includes(s));
  assert(!JSON.stringify(u).includes(device));
  assert(!JSON.stringify(db.prepare('SELECT * FROM accounts').all()).includes(p.password));
  assert.notEqual(db.prepare('SELECT digest FROM account_sessions').get().digest,s);
  assert.equal((await call('register',{...account(),device})).statusCode,403);
  const copy=join(dir,'copy.sqlite');
  await backup(db,copy);
  const restored=new DatabaseSync(copy);
  assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.equal(restored.prepare('PRAGMA foreign_key_check').all().length,0);
  assert.equal(restored.prepare('SELECT count(*) n FROM accounts JOIN account_links ON accounts.id=account_links.owner JOIN grants ON grants.id=grant_id JOIN account_sessions ON account_sessions.owner=accounts.id').get().n,1);
  restored.close();
  const previous=await createCoordinator({deviceDb:copy,access:token()});
  assert.equal((await previous.inject({method:'POST',url:'/api/account',payload:{action:'policy'}})).statusCode,404);
  const old=new DeviceAccess(copy);
  assert(old.allow(device));
  old.close();
  await previous.close();
  assert.equal((await call('unlink',{id:invite.id},s)).statusCode,200);
  assert(grants.allow(device));
  assert.equal((await call('link',{password:p.password,device},s)).statusCode,200);
  assert(grants.revoke(invite.id));
  assert.equal((await call('me',{},s)).json().account.links[0].active,0);
  assert(!grants.allow(device));
});

test('sessions are isolated, profile updates use optimistic concurrency, password rotates all tokens',async t=>{
  const {call,db,device}=await lab(t);
  const a=account(),b=account();
  seedLegacy(db,a);seedLegacy(db,b);
  const r=(await call('login',a)).json();
  const other=(await call('login',b)).json();
  assert.equal(r.account.links.length,0);
  assert.equal((await call('register',{...a,handle:a.handle.toLowerCase()})).statusCode,403);
  const login=(await call('login',a)).json();
  assert.equal(login.account.sessions.length,2);
  assert.equal((await call('dismiss',{id:r.account.current},other.token)).statusCode,409);
  const updated=await call('profile',{...a,nickname:'新昵称',revision:1},r.token);
  assert.equal(updated.json().account.revision,2);
  assert.equal((await call('profile',{...a,revision:1},login.token)).statusCode,409);
  assert.equal((await call('me',{},login.token)).json().account.profile.nickname,'新昵称');
  assert.equal((await call('dismiss',{id:r.account.current},login.token)).statusCode,200);
  assert.equal((await call('me',{},r.token)).statusCode,401);
  assert.equal((await call('link',{device,password:a.password},login.token)).statusCode,200);
  assert.equal((await call('link',{device,password:b.password},other.token)).statusCode,409);
  const first=(await call('login',a)).json();
  const next=token();
  const changed=(await call('password',{password:a.password,next},login.token)).json();
  assert.equal(changed.account.sessions.length,1);
  for(const session of [login,first])assert.equal((await call('me',{},session.token)).statusCode,401);
  assert.equal((await call('login',a)).statusCode,403);
  assert.equal((await call('logout',{},changed.token)).statusCode,200);
  assert.equal((await call('me',{},changed.token)).statusCode,401);
  assert.equal((await call('login',{...a,password:next})).statusCode,200);
  db.prepare('UPDATE account_sessions SET seen=0 WHERE id=?').run(other.account.current);
  assert.equal((await call('me',{},other.token)).statusCode,401);
});

test('closed registration blocks even authorized devices and preserves login, grants and session limits',async t=>{
  const {call,dir,db,device,grants,servers}=await lab(t);
  const p=account();
  seedLegacy(db,p);
  const signed=(await call('login',p)).json();
  const closed=await createCoordinator({deviceDb:join(dir,'grants.sqlite'),access:token(),accountMode:'closed'});
  servers.push(closed);
  const post=payload=>closed.inject({method:'POST',url:'/api/account',headers:{'x-syncstage-version':'5.3.0'},payload});
  assert.equal((await post({action:'policy'})).json().registration,'closed');
  assert.equal((await post({action:'register',...account(),device})).statusCode,403);
  assert.equal((await post({action:'register',...account()})).statusCode,403);
  assert.equal((await post({action:'reset',...p})).statusCode,401);
  for(let i=0;i<8;i++)assert.equal((await post({action:'login',...p})).statusCode,200);
  assert.equal((await call('me',{},signed.token)).statusCode,401);
  assert.equal(db.prepare('SELECT count(*) n FROM account_sessions').get().n,8);
  assert.equal(db.prepare('SELECT count(*) n FROM accounts').get().n,1);
  assert(grants.allow(device));
});

test('account API rejects browser origins, malformed inputs and rate limits logins',async t=>{
  const {call}=await lab(t);
  assert.equal((await call('policy',{},'',{origin:'http://localhost'})).statusCode,403);
  assert.equal((await call('register',account())).statusCode,403);
  for(let i=0;i<15;i++)assert.equal((await call('login',{handle:'!'})).statusCode,400);
  assert.equal((await call('login',account())).statusCode,429);
  assert.equal((await call('me')).statusCode,401);
});
