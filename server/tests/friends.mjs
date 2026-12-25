import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,backup} from 'node:sqlite';
import {fixture} from './helpers/accountFixture.mjs';

const privacy={requests:'none',presence:'none',invites:'friends'};
async function lab(t){
  const base=await fixture(t);
  base.enable();
  async function login(name){
    const r=await base.login(name+'@example.test',base.invite(),{signature:'仅好友可读',trusted:true});
    const {account,token,recovery}=r.json();
    assert.equal(account.friendsEnabled,true);
    return {...account,token,recovery};
  }
  const [a,b,c]=[await login('one'),await login('two'),await login('three')];
  const act=async(who,op,peer,status=200,extra={})=>{
    const r=await base.call('friends',{viewer:who?.handle,op,handle:peer?.handle,ref:peer?.ref,...extra},who?.token);
    assert.equal(r.statusCode,status,r.json().error||op);
    assert.equal(r.headers['cache-control'],'no-store');
    return r.json().friends??r.json().error;
  };
  return {...base,a,b,c,login,act};
}

test('exact ID, anonymous and private lookups, social quotas and projection',async t=>{
  const {a,b,c,act,call}=await lab(t);
  await act(null,'list',null,401);
  await act(a,'lookup',a,400);
  await act(a,'lookup',{handle:'one@example.test'},400);
  await act(a,'lookup',{handle:'同名'},400);
  const hit=(await act(a,'lookup',{handle:' '+b.handle.toUpperCase()+' '})).match;
  assert.deepEqual(Object.keys(hit).sort(),['avatar','handle','nickname','state']);
  assert.equal(hit.handle,b.handle);
  await call('profile',{...b.profile,revision:1,privacy},b.token);
  const missing=await act(a,'lookup',{handle:'not_registered'},404);
  assert.equal(await act(a,'lookup',b,404),missing);
  assert.equal(await act(a,'send',b,404),missing);
  await act(c,'send',b,409,{viewer:a.handle});
  for(let i=0;i<4;i++)await act(a,'lookup',c);
  await act(a,'lookup',c,429);
  assert.equal((await call('me',{},a.token)).json().account.revision,1);
});

test('concurrent sends, multiple devices, unrelated account, restart and backup',async t=>{
  const {a,b,c,login,act,call,restart,db,opts}=await lab(t);
  const b2=await login('two');
  const doodle='11ff00',art='1:2014ccffff0000';
  await call('profile',{...a.profile,avatar:{...a.profile.avatar,art,doodle},revision:1},a.token);
  assert.equal((await act(b,'lookup',a)).match.avatar.doodle,undefined);
  const [first,reverse]=await Promise.all([act(a,'send',b),act(b,'send',a)]);
  assert.equal(db.prepare('SELECT count(*) n FROM friend_relations').get().n,1);
  assert.deepEqual([first.entries[0].state,reverse.entries[0].state],['outgoing','incoming']);
  assert.equal((await act(a,'send',b)).existing,'outgoing');
  const incoming=(await act(b2,'list')).entries[0];
  assert.equal(incoming.avatar.art,undefined);
  assert.equal(incoming.avatar.doodle,undefined);
  assert.equal((await act(b,'count')).incoming,1);
  assert.deepEqual((await act(c,'list')).entries,[]);
  await act(c,'accept',incoming,409,{id:b.id});
  await act(a,'accept',first.entries[0],403);
  await act(b,'withdraw',incoming,403);
  const accepted=(await act(b2,'accept',incoming)).entries[0];
  await act(b,'accept',incoming,409);
  assert.equal(accepted.avatar.art,art);
  assert.equal(accepted.avatar.doodle,doodle);
  assert.equal(accepted.signature,'仅好友可读');
  assert.notEqual(accepted.ref,incoming.ref);
  assert.deepEqual(Object.keys(accepted).sort(),['avatar','handle','nickname','ref','signature','state','teamId']);
  const {revision}=await act(a,'list');
  assert.deepEqual(await act(a,'list',null,200,{revision}),{revision});
  await call('profile',{nickname:'新名字',avatar:b.profile.avatar,revision:1},b.token);
  assert.equal((await act(a,'list',null,200,{revision})).entries[0].nickname,'新名字');
  await restart();
  assert.equal((await act(b,'list')).entries[0].ref,accepted.ref);
  const dest=opts.deviceDb+'.snapshot';
  await backup(db,dest);
  const restored=new DatabaseSync(dest,{readOnly:true});
  try{assert.equal(restored.prepare('SELECT ref FROM friend_relations').get().ref,accepted.ref)}
  finally{restored.close()}
  await act(b,'remove',accepted);
  assert.deepEqual((await act(a,'list')).entries,[]);
  assert.equal((await act(a,'lookup',b)).match.signature,undefined);
  await call('dismissOthers',{},b.token);
  await act(b2,'list',null,401);
});

test('withdraw, ignore, block, unblock, expired requests and privacy changes invalidate old references',async t=>{
  const {a,b,c,act,call,db,restart}=await lab(t);
  const old=(await act(a,'send',b)).entries[0];
  await act(a,'withdraw',old);
  await act(a,'send',b,429);
  db.exec('UPDATE friend_attempts SET retry=0');
  await act(a,'send',b);
  await act(a,'withdraw',old,409);
  await act(b,'decline',(await act(b,'list')).entries[0]);
  await act(a,'send',b,429);
  await act(c,'send',b);
  const block=(await act(b,'block',(await act(b,'list')).entries[0])).blocked[0];
  assert.deepEqual(Object.keys(block).sort(),['handle','ref']);
  await restart();
  assert.deepEqual((await act(c,'list')).entries,[]);
  await act(c,'lookup',b,404);
  await act(b,'send',c,404);
  await act(a,'unblock',block,409);
  await act(b,'unblock',block);
  assert.deepEqual((await act(b,'list')).entries,[]);
  await act(b,'send',a);
  db.exec('UPDATE friend_relations SET created=0');
  assert.equal((await act(a,'count')).incoming,0);
  await act(b,'send',c);
  await call('profile',{...c.profile,privacy,revision:1},c.token);
  assert.deepEqual((await act(b,'list')).entries,[]);
  await act(b,'send',c,404);
});

test('blocking a friend hides details across logins without exposing the block',async t=>{
  const {a,b,c,login,act}=await lab(t);
  await act(a,'send',b);
  const friend=(await act(b,'accept',(await act(b,'list')).entries[0])).entries[0];
  await act(b,'block',friend);
  const a2=await login('one');
  assert.deepEqual((await act(a2,'list')).entries,[]);
  assert.equal(await act(a2,'lookup',b,404),await act(c,'lookup',{handle:'unknown'},404));
  assert.deepEqual((await act(c,'list')).blocked,[]);
  await act(a2,'block',{handle:b.handle,ref:friend.ref},409);
});

test('upgrade pre-friends database, old profile writes, account recovery and read-only background sync',async t=>{
  const {a,b,c,call,code,db,restart,act}=await lab(t);
  // Recreate the pre-B1 schema only in the disposable fixture.
  db.exec('DROP TABLE friend_relations; DROP TABLE friend_blocks; DROP TABLE friend_attempts;');
  await restart();
  const previous=Date.now()-120000;
  db.prepare('UPDATE account_sessions SET seen=? WHERE owner=?').run(previous,a.id);
  await act(a,'count');await act(a,'list');
  assert.equal(db.prepare('SELECT seen FROM account_sessions WHERE owner=?').get(a.id).seen,previous);
  await act(a,'send',b);
  await act(b,'accept',(await act(b,'list')).entries[0]);
  await call('profile',{...a.profile,revision:1,privacy},a.token);
  await call('profile',{nickname:'兼容更新',avatar:a.profile.avatar,revision:2},a.token);
  await act(c,'lookup',a,404);
  const email='restore@example.test';
  const r=await call('recoverEmail',{email,recovery:a.recovery,code:await code('recoverEmail',email)});
  assert.equal(r.statusCode,200);
  const recovered={...r.json().account,token:r.json().token};
  assert.equal(recovered.handle,a.handle);
  assert.equal((await act(recovered,'list')).entries[0].handle,b.handle);
  await act(a,'list',null,401);
  assert.equal((await act(b,'list')).entries[0].nickname,'兼容更新');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('full inbox and friend capacity limit both send and approval without losing pending rows',async t=>{
  const {a,b,c,db,act}=await lab(t);
  await act(a,'send',b);
  const received=(await act(b,'list')).entries[0];
  const stamp=Date.now();
  const add=db.prepare("INSERT INTO accounts(id,handle,salt,verifier,profile,created) VALUES(?,?,'','',?,?)");
  const relate=db.prepare('INSERT INTO friend_relations VALUES(?,?,?,?,?,?)');
  for(let i=1;i<=200;i++){
    const id='test'+i;
    add.run(id,id,JSON.stringify(b.profile),stamp);
    if(i<=49)relate.run(...[b.id,id].sort(),id,id,stamp,null);
  }
  assert.equal((await act(b,'count')).incoming,50);
  await act(c,'send',b,409);
  db.prepare('DELETE FROM friend_relations WHERE ref<>?').run(received.ref);
  for(let i=1;i<=200;i++){
    const id='test'+i;
    relate.run(...[b.id,id].sort(),id,id,stamp,stamp);
  }
  await act(c,'send',b,409);
  await act(b,'accept',received,409);
  assert.equal((await act(b,'list')).entries.length,201);
  assert.equal((await act(b,'count')).incoming,1);
});
