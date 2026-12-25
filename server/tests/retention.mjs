import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {fixture} from './helpers/accountFixture.mjs';
import {labMedia} from '../dist/labMedia.js';
import {createCoordinator} from '../dist/coordinator.js';

test('SEC5 idle accounts lose expired metadata without deleting active devices, invitations or friendships',async t=>{
  const f=await fixture(t);
  f.enable();
  const {db}=f;
  for(let i=0;i<3;i++){
    const result=await f.login('test'+i+'@example.test',f.invite(),{trusted:i!==0});
    assert.equal(result.statusCode,200);
  }
  const [a,b,c]=db.prepare('SELECT id FROM accounts ORDER BY rowid').all().map(x=>x.id);
  const day=86400000,now=Date.now();
  db.prepare('UPDATE account_sessions SET seen=? WHERE owner IN (?,?)').run(now-8*day,a,b);
  db.prepare('UPDATE account_sessions SET expires=? WHERE owner=?').run(now-1,c);
  db.prepare('UPDATE account_logins SET at=? WHERE owner=?').run(now-91*day,a);
  db.prepare('UPDATE account_mail_usage SET at=? WHERE rowid=1').run(now-day);
  const relation=db.prepare('INSERT INTO friend_relations VALUES(?,?,?,?,?,?)');
  const attempt=db.prepare('INSERT INTO friend_attempts VALUES(?,?,?,?)');
  relation.run(...[a,b].sort(),a,'old',now-15*day,null);
  relation.run(...[a,c].sort(),a,'accepted',now-15*day,now-14*day);
  relation.run(...[b,c].sort(),b,'pending',now-day,null);
  attempt.run(a,b,now-15*day,now-day);
  attempt.run(b,c,now,now+day);
  const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n;
  const tickets=count('account_tickets'),mail=count('account_mail_usage');
  // Sweep on restart, even when the previously enabled social module is off.
  await f.restart({friendsMode:'off',privateChat:false});
  assert.deepEqual(db.prepare('SELECT owner FROM account_sessions').all().map(x=>x.owner),[b]);
  assert.equal(count('account_trust'),1);
  assert.equal(count('account_logins'),2);
  assert.equal(count('account_mail_usage'),mail-1);
  assert.equal(count('friend_attempts'),1);
  assert.deepEqual(db.prepare('SELECT ref FROM friend_relations ORDER BY ref').all().map(x=>x.ref),['accepted','pending']);
  assert.equal(count('account_tickets'),tickets);
  assert.equal(count('accounts'),3);
  await f.restart({friendsMode:'full',privateChat:true});
  assert.equal(count('account_sessions'),1);
  assert.equal(count('friend_relations'),2);
});

test('SEC5 scheduled cleanup drains a backlog in bounded batches without new logins',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
  const {db}=await fixture(t,{privateChat:false,friendsMode:'off'});
  const insert=db.prepare("INSERT INTO account_mail_usage(at,dest,source,kind) VALUES(?,?,?,?)");
  for(let i=0;i<130;i++)insert.run(Date.now()-86400000,'test','test','login');
  const count=()=>db.prepare('SELECT count(*) n FROM account_mail_usage').get().n;
  t.mock.timers.tick(15*60000);
  assert.equal(count(),2);
  t.mock.timers.tick(5000);
  assert.equal(count(),0);
  t.mock.timers.reset();
});

test('SEC5 request errors retain status without reflecting credentials, paths or exception details',async t=>{
  const app=await createCoordinator();
  t.after(()=>app.close());
  const marker=randomUUID();
  const warnings=t.mock.method(console,'warn',()=>{});
  app.get('/api/failure',()=>{throw Error(marker)});
  assert.equal(app.log.level,undefined);
  for(const [path,status] of [['/api/failure',500],['/api/'+marker,404],['/internal/check',403],['/api/rooms',400]]){
    const res=await app.inject({url:path+'?token='+marker,
      headers:{authorization:'Bearer '+marker,'content-type':'application/json'},
      ...(status===400?{method:'POST',payload:'{'+marker}:{})});
    assert.equal(res.statusCode,status);
    assert.equal(res.headers['cache-control'],'no-store');
    assert.equal(res.headers['referrer-policy'],'no-referrer');
    assert(!res.body.includes(marker));
  }
  assert.deepEqual(warnings.mock.calls.map(c=>c.arguments),[['server.request.failed',500]]);
});

test('SEC5 smart media configuration requires protected signaling and a separate management endpoint',()=>{
  const config=(url,admin)=>labMedia(url,admin,'key','x'.repeat(40));
  const pub='wss://signal.example/rtc';
  for(const local of ['http://127.0.0.1:7880','http://media-service:7880','http://10.0.0.1:7880','https://service.example'])
    assert(config(pub,local));
  for(const url of ['ws://signal.example','wss://user@signal.example',pub+'?token=value',pub+'#hash','wss://'])
    assert.throws(()=>config(url,'http://localhost:7880'),/Invalid lab media config/);
  for(const admin of ['http://public.example','http://192.168.1.1.example','https://user@service.example','http://203.0.113.9'])
    assert.throws(()=>config(pub,admin),/Invalid lab media config/);
});

test('SEC5 standalone server refuses missing and example host credentials before listening',()=>{
  for(const password of ['','change_this_host_secret_2026']){
    const result=spawnSync(process.execPath,[fileURLToPath(new URL('../dist/index.js',import.meta.url))],
      {env:{...process.env,HOST_PASSWORD:password,PORT:'0'},windowsHide:true,timeout:8000,encoding:'utf8'});
    assert.equal(result.status,1);
    assert(result.stderr.includes('requires a private HOST_PASSWORD'));
    assert(!result.stderr.includes('change_this_host_secret_2026'));
  }
});
