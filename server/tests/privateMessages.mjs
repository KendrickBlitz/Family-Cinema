import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import WebSocket from 'ws';
import {PrivateMessages} from '../dist/privateMessages.js';
import {fixture} from './helpers/accountFixture.mjs';

const random=(n=32)=>randomBytes(n).toString('base64').replaceAll('=','');
const id=()=>randomBytes(16).toString('hex');
async function lab(t){
  let db;
  t.after(()=>db?.close());
  const f=await fixture(t);f.enable();
  async function user(n){
    const {account,token}=(await f.login(n+'@example.test',f.invite(),{trusted:true})).json();
    assert.equal(account.privateChat,2);
    const {publicKey,privateKey}=generateKeyPairSync('ed25519');
    const curve=random();
    const proof=sign(null,Buffer.from('SyncStage/chat/v1/'+account.handle+'/'+account.current+'/'+curve),privateKey);
    const registration={op:'register',sign:publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64').slice(0,-1),
      proof:proof.toString('base64'),keys:[{otk:random(),sig:random(64)}],batch:id()};
    return {...account,token,curve,registration};
  }
  const [a,b,c]=[await user('one'),await user('two'),await user('three')];
  const friend=async(who,op,extra={})=>(await f.call('friends',{viewer:who.handle,op,...extra},who.token)).json().friends;
  await friend(a,'send',{handle:b.handle});
  const {entries}=await friend(b,'accept',(await friend(b,'list')).entries[0]);
  const edge=entries[0].ref;
  let url=await f.listen();
  const restart=async(features)=>{await f.restart(features);url=await f.listen()};
  async function connect(u){
    const ws=new WebSocket(url.replace('http','ws')+'/api/chat',{headers:{
      'X-SyncStage-Version':'5.3.0',authorization:'Bearer '+u.token
    }});
    const next=async()=>String((await once(ws,'message',{signal:AbortSignal.timeout(4000)}))[0]);
    const hello=JSON.parse(await next());
    assert.equal(hello.viewer,u.handle);
    const call=async(op,extra={})=>{
      const payload={viewer:u.handle,curve:u.curve,op,...extra};
      const response=next();
      ws.send(JSON.stringify(payload));
      let value=await response;
      while(value==='!')value=await next();
      return JSON.parse(value);
    };
    const r=await call('register',u.registration);
    assert.ok(!r.error);
    return {ws,call,r,next};
  }
  const packet=()=>({handle:b.handle,edge,target:b.curve,session:random(),mid:id(),kind:0,body:random(100)});
  db=new DatabaseSync(f.opts.deviceDb+'.messages');
  return {...f,a,b,c,user,friend,connect,restart,packet,edge,db};
}

test('encrypted mailbox survives service restart, deduplicates and acknowledges only by recipient',async t=>{
  const {a,b,c,connect,restart,packet,idle}=await lab(t);
  const alice=await connect(a),bob=await connect(b),eve=await connect(c);
  const envelope=packet();
  assert.equal(await idle(),true);
  assert.equal((await eve.call('send',envelope)).status,403);
  assert.equal((await alice.call('claim',envelope)).otk,b.registration.keys[0].otk);
  assert.equal((await alice.call('claim',envelope)).status,425);
  const wake=bob.next();
  assert.equal((await alice.call('send',envelope)).ok,true);
  assert.equal(await wake,'!');
  assert.equal((await alice.call('send',envelope)).ok,true);
  const {messages}=await bob.call('sync');
  assert.equal(messages.length,1);
  assert.equal(messages[0].body,envelope.body);
  assert.deepEqual((await eve.call('sync')).messages,[]);
  const ids=[messages[0].seq];
  await eve.call('ack',{ids});
  await restart();
  const recipient=await connect(b);
  assert.equal((await recipient.call('sync')).messages.length,1);
  await recipient.call('ack',{ids});
  const sender=await connect(a);
  await sender.call('send',envelope);
  assert.deepEqual((await recipient.call('sync')).messages,[]);
});

test('online-only drops the offline backlog and keeps recall delivery available',async t=>{
  const {a,b,connect,packet,db,restart}=await lab(t);
  const alice=await connect(a),bob=await connect(b);
  const p=packet();
  await alice.call('send',p);
  assert.equal((await bob.call('preferences',{accept:true,offline:false,receipt:'none',revision:0})).ok,true);
  assert.deepEqual((await bob.call('sync')).messages,[]);
  await alice.call('send',packet());
  const row=db.prepare('SELECT created,expires FROM envelopes').get();
  assert.equal(row.expires-row.created,30000);
  await bob.call('ack',{ids:(await bob.call('sync')).messages.map(m=>m.seq)});
  const closed=once(bob.ws,'close');
  bob.ws.close();await closed;
  assert.equal((await alice.call('send',packet())).ok,true);
  assert.equal((await alice.call('send',{...packet(),action:'recall',undo:p.mid})).ok,true);
  const again=await connect(b);
  assert.deepEqual((await again.call('sync')).messages.map(m=>m.action),['recall']);
  await alice.call('send',packet());
  assert.equal((await again.call('sync')).messages.length,2);
  await restart();
  const restored=await connect(b);
  assert.deepEqual((await restored.call('sync')).messages.map(m=>m.action),['recall']);
});

test('expired and rejected requests cannot authorize a new device',async t=>{
  const {a,connect,user,db}=await lab(t);
  const first=await connect(a),a2=await user('one'),next=await connect(a2);
  for(const expired of [true,false]){
    const {code}=await next.call('register',{...a2.registration,join:true});
    const {pending:[{ref}]}=await first.call('sync');
    if(expired)db.exec('UPDATE pairing SET expires=0');
    else assert.ok((await first.call('reject',{ref})).ok);
    assert.equal((await first.call('approve',{ref,code})).status,409);
    assert.equal((await next.call('sync')).status,409);
  }
});

test('new device requires an approved code and gets a separate ciphertext and ack scope',async t=>{
  const {a,b,connect,user,packet,db}=await lab(t);
  const one=await connect(a),two=await connect(b);
  const old=packet();
  await one.call('send',old);
  const b2=await user('two');
  const next=await connect(b2);
  assert.equal(next.r.other,true);
  assert.equal((await next.call('sync')).status,409);
  assert.equal((await next.call('register',{...b2.registration,proof:'invalid'})).status,403);
  const {code}=await next.call('register',{...b2.registration,join:true});
  const {pending:[{ref}]}=await two.call('sync');
  assert.equal((await one.call('approve',{ref,code})).status,409);
  assert.equal((await two.call('approve',{ref,code:'wrong'})).status,403);
  assert.equal((await two.call('approve',{ref,code})).ok,true);
  assert.equal((await two.call('approve',{ref,code})).status,409);
  await next.call('register',b2.registration);
  assert.deepEqual((await next.call('sync')).messages,[]);
  const p=packet();
  const state={...p,mid:id(),action:'state',handle:a.handle,target:b2.curve};
  assert.equal((await two.call('send',{...state,target:a.curve})).status,409);
  assert.equal((await two.call('send',state)).ok,true);
  assert.deepEqual((await one.call('sync')).messages,[]);
  const own=(await next.call('sync')).messages;
  assert.equal(own.length,1);
  assert.equal(own[0].mine,true);
  await next.call('ack',{ids:[own[0].seq]});
  assert.equal((await one.call('send',p)).status,409);
  const copy={...packet(),target:b2.curve};
  assert.equal((await one.call('send',{...p,packets:[p,copy]})).ok,true);
  const first=(await two.call('sync')).messages;
  const second=(await next.call('sync')).messages;
  assert.equal(first.length,2);
  assert.equal(second.length,1);
  assert.equal(second[0].body,copy.body);
  await next.call('ack',{ids:first.map(m=>m.seq)});
  assert.equal((await two.call('sync')).messages.length,2);
  await two.call('revoke',{target:b2.curve});
  assert.equal((await next.call('sync')).status,409);
  assert.equal((await next.call('register',b2.registration)).other,true);
  assert.equal(db.prepare('SELECT count(*) n FROM envelopes WHERE target=?').get(b2.curve).n,0);
  assert.equal((await two.call('sync')).messages.length,2);
});

test('recall is author-bound, removes undelivered data and obeys 24-hour window',async t=>{
  const {a,b,connect,packet,edge,db}=await lab(t);
  const one=await connect(a),two=await connect(b);
  const p=packet();
  await one.call('send',p);
  const control={...packet(),action:'recall',undo:p.mid};
  assert.equal((await two.call('send',{...control,target:a.curve,handle:a.handle,edge})).status,403);
  assert.equal((await one.call('send',control)).ok,true);
  await one.call('send',p);
  const list=(await two.call('sync')).messages;
  assert.equal(list.length,1);
  assert.equal(list[0].action,'recall');
  assert.equal(list[0].undo,p.mid);
  assert.equal((await one.call('send',{...control,mid:id(),undo:control.mid})).status,403);
  db.exec('UPDATE accepted SET expires=expires-86400001');
  assert.equal((await one.call('send',{...control,mid:id()})).status,403);
});

test('private preferences fail closed for strangers, stale revisions and invisible receipts',async t=>{
  const {a,b,connect,packet,call}=await lab(t);
  const one=await connect(a),two=await connect(b);
  const policy={accept:true,offline:true,receipt:'read',revision:0};
  assert.equal((await one.call('send',{...packet(),action:'read'})).status,403);
  assert.ok((await one.call('preferences',policy)).ok);
  assert.equal((await one.call('preferences',policy)).status,409);
  assert.equal((await one.call('send',{...packet(),action:'read'})).ok,true);
  assert.equal((await two.call('sync')).messages.length,1);
  await call('profile',{...a.profile,revision:a.revision,privacy:{...a.profile.privacy,presence:'none'}},a.token);
  assert.equal((await one.call('send',{...packet(),action:'read'})).status,403);
  assert.deepEqual((await two.call('sync')).messages,[]);
  await one.call('send',packet());
  assert.ok((await two.call('preferences',{...policy,accept:false})).ok);
  assert.deepEqual((await two.call('sync')).messages,[]);
  assert.equal((await one.call('send',packet())).status,403);
});

test('expired envelopes, revoked senders and blocked friends cannot reach the inbox',async t=>{
  const {a,b,friend,connect,packet,edge,db}=await lab(t);
  const one=await connect(a),two=await connect(b);
  await one.call('send',packet());
  db.exec('UPDATE envelopes SET expires=0');
  assert.deepEqual((await two.call('sync')).messages,[]);
  await one.call('send',packet());
  assert.equal((await two.call('sync')).messages.length,1);
  await friend(b,'block',{handle:a.handle,ref:edge});
  assert.deepEqual((await two.call('sync')).messages,[]);
  assert.equal((await one.call('send',packet())).status,403);
  assert.equal(db.prepare('SELECT count(*) n FROM envelopes').get().n,0);
});

test('chat rollback reconciles privacy, friendship and session changes before redelivery',async t=>{
  const {a,b,c,friend,connect,packet,edge,db,restart,call}=await lab(t);
  const one=await connect(a);
  await connect(b);await connect(c);
  assert.ok((await one.call('preferences',{accept:true,offline:true,receipt:'read',revision:0})).ok);
  assert.ok((await one.call('send',{...packet(),action:'read'})).ok);
  assert.ok((await one.call('send',packet())).ok);
  await restart({privateChat:false});
  assert.equal((await call('profile',{...a.profile,revision:a.revision,
    privacy:{...a.profile.privacy,presence:'none'}},a.token)).statusCode,200);
  await call('logout',{},c.token);
  await restart({privateChat:true});
  const first=(await (await connect(b)).call('sync')).messages;
  assert.deepEqual(first.map(m=>m.action),['message']);
  assert.equal(db.prepare('SELECT count(*) n FROM devices WHERE owner=?').get(c.id).n,0);
  await restart({privateChat:false});
  await friend(b,'remove',{handle:a.handle,ref:edge});
  await restart({privateChat:true});
  assert.deepEqual((await (await connect(b)).call('sync')).messages,[]);
  assert.equal(db.prepare('SELECT count(*) n FROM envelopes').get().n,0);
});

test('recipient quotas and revocation apply even to live sockets',async t=>{
  const {a,b,connect,packet,call,db}=await lab(t);
  const one=await connect(a),two=await connect(b);
  const p=packet();
  await one.call('send',p);
  db.exec(`INSERT INTO envelopes(sender,recipient,edge,mid,session,kind,body,created,expires)
    SELECT sender,recipient,edge,mid,session,kind,body,created,expires FROM envelopes,
    (WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<1999) SELECT x FROM n)`);
  assert.equal((await one.call('send',packet())).status,507);
  await call('logout',{},a.token);
  assert.equal((await one.call('sync')).status,401);
  assert.deepEqual((await two.call('sync')).messages,[]);
});

test('single-device upgrade retains mailbox ownership and reassigns prekeys to the original device',async t=>{
  const f=await fixture(t);
  f.enable();
  const {account:a}=(await f.login('legacy@example.test',f.invite(),{trusted:true})).json();
  const {account:b}=(await f.login('peer@example.test',f.invite(),{trusted:true})).json();
  const base=f.opts.deviceDb+'.legacy';
  const legacy=new DatabaseSync(base+'.messages');
  const from=random(),to=random(),edge=id();
  const [lo,hi]=[a.id,b.id].sort();
  f.db.prepare('INSERT INTO friend_relations VALUES(?,?,?,?,?,?)').run(lo,hi,a.id,edge,Date.now(),Date.now());
  try{
    legacy.exec(`
      CREATE TABLE devices(owner TEXT PRIMARY KEY,sid TEXT NOT NULL,curve TEXT UNIQUE NOT NULL,sign TEXT NOT NULL,batch TEXT) STRICT;
      CREATE TABLE prekeys(owner TEXT NOT NULL,otk TEXT NOT NULL,sig TEXT NOT NULL,PRIMARY KEY(owner,otk)) STRICT;
      CREATE TABLE envelopes(seq INTEGER PRIMARY KEY AUTOINCREMENT,sender TEXT NOT NULL,recipient TEXT NOT NULL,
        edge TEXT NOT NULL,mid TEXT NOT NULL,session TEXT NOT NULL,kind INTEGER NOT NULL,
        body TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL) STRICT;`);
    const add=legacy.prepare('INSERT INTO devices VALUES(?,?,?,?,?)');
    add.run(a.id,a.current,from,random(),id());
    add.run(b.id,b.current,to,random(),id());
    legacy.prepare('INSERT INTO prekeys VALUES(?,?,?)').run(b.id,random(),random(64));
    legacy.prepare('INSERT INTO envelopes VALUES(NULL,?,?,?,?,?,?,?,?,?)')
      .run(a.id,b.id,edge,id(),random(),0,random(100),Date.now(),Date.now()+86400000);
  }finally{legacy.close()}
  new PrivateMessages(f.db,base);
  const row=f.db.prepare('SELECT source,target,action FROM dm.envelopes').get();
  assert.deepEqual({...row},{source:from,target:to,action:'message'});
  assert.equal(f.db.prepare('SELECT owner FROM dm.prekeys').get().owner,to);
});
