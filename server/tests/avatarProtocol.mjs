import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {applyAvatar,detailRanges} from '../dist/roomStore.js';
import {fixture} from './helpers/accountFixture.mjs';

const spec=JSON.parse(readFileSync(new URL('../../tests/fixtures/avatar-v1.json',import.meta.url),'utf8'));
const email='appearance@example.test';
const isolated={friendsMode:'off',privateChat:false};
const look={...spec.base,...spec.samples.AV13};
const save={op:'save',revision:0,slot:1,avatar:look,label:'日常'};

test('shared v1 room corpus: bounds, explicit reset, historical patches and unsupported inputs',()=>{
  assert.equal(Object.keys(detailRanges).length,29);
  for(const [key,range] of Object.entries(detailRanges))assert.deepEqual(range,spec.ranges[key]);
  for(const [key,[lo,hi]] of Object.entries(spec.ranges)){
    for(const n of [lo-1,lo,0,hi,hi+1]){
      const old=n===lo?hi:lo;
      const changed=applyAvatar({[key]:old},{[key]:n});
      assert.equal(changed[key],n<lo||n>hi?old:n,key);
      assert.deepEqual(applyAvatar(changed,{[key]:null}),{},key);
    }
  }
  for(const sample of Object.values(spec.samples)){
    assert.deepEqual(applyAvatar({},sample),sample);
    assert.deepEqual(applyAvatar(sample,{...spec.invalid,...spec.future}),sample);
  }
});

test('guarded profile and shelf invalidate pre-restore revisions, including unchanged version sums',async t=>{
  const f=await fixture(t,isolated);f.enable();
  const {account,token}=(await f.login(email,f.invite())).json();
  const {id:viewer,appearanceEpoch:epoch}=account;
  assert.match(epoch,/^[0-9a-f]{32}$/);
  const call=(action,p)=>f.call(action,{viewer,epoch,...p},token);
  const sync=p=>call('wardrobeSync',p);
  const profile={...account.profile,revision:account.revision,avatar:{...look,schema:2}};
  assert.equal((await sync({...save,viewer:'different'})).statusCode,403);
  assert.equal((await call('profileSync',{...profile,viewer:'different'})).statusCode,403);
  assert.equal((await sync({...save,epoch:undefined})).statusCode,409);
  assert.equal((await sync(save)).statusCode,200);
  const list={op:'list',since:1};
  assert.equal((await sync(list)).json().wardrobe.rows,undefined);
  // Simulate a restored snapshot at the very same slot revision.
  f.db.prepare('UPDATE account_looks SET label=? WHERE owner=?').run('恢复后的造型',viewer);
  await f.restart();
  const next=(await sync(list)).json().wardrobe;
  assert.notEqual(next.epoch,epoch);
  assert.equal(next.rows[0].label,'恢复后的造型');
  assert.equal((await sync({...save,revision:1})).statusCode,409);
  assert.equal((await sync({op:'delete',slot:1,revision:1})).statusCode,409);
  assert.equal((await call('profileSync',profile)).statusCode,409);
  assert.equal((await call('profileSync',{...profile,epoch:next.epoch})).statusCode,200);
  assert.equal((await sync({...save,revision:1,epoch:next.epoch})).statusCode,200);
});

test('one corrupt or future record cannot hide valid looks or be overwritten through legacy operations',async t=>{
  const f=await fixture(t,isolated);f.enable();
  const {account,token}=(await f.login(email,f.invite())).json();
  const {id:viewer,appearanceEpoch:epoch}=account;
  const sync=(p,action='wardrobeSync')=>f.call(action,{viewer,epoch,...p},token);
  const put=f.db.prepare('INSERT INTO account_looks VALUES(?,?,1,1,?,?)');
  const opaque=JSON.stringify({...look,...spec.future});
  put.run(viewer,1,'新版',opaque);put.run(viewer,2,'损坏','{');
  const rows=(await sync({...save,slot:3})).json().wardrobe.rows;
  assert.deepEqual(rows.map(r=>r.locked),['unsupported','invalid',undefined]);
  assert.equal(rows[0].avatar,null);
  assert.equal(rows[1].label,null);
  assert.deepEqual(rows[2].avatar,look);
  for(const action of ['wardrobe','wardrobeSync'])for(const slot of [1,2]){
    assert.equal((await sync({...save,slot,revision:1},action)).statusCode,409);
    assert.equal((await sync({op:'delete',slot,revision:1},action)).statusCode,409);
  }
  assert.equal(f.db.prepare('SELECT avatar FROM account_looks WHERE owner=? AND slot=1').get(viewer).avatar,opaque);
  f.db.prepare('UPDATE account_looks SET revision=0 WHERE owner=? AND slot=1').run(viewer);
  assert.equal((await sync({...save,slot:4})).statusCode,409);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM account_looks WHERE owner=?').get(viewer).n,3);
});

test('shared snapshots survive account saves and maximum paintings survive a full shelf',async t=>{
  const f=await fixture(t,isolated);f.enable();
  const {account,token}=(await f.login(email,f.invite())).json();
  const {id:viewer,appearanceEpoch:epoch}=account;
  const call=(action,p)=>f.call(action,{viewer,epoch,...p},token);
  let revision=account.revision;
  const large={...spec.base,eyewear:'square',headwear:'beanie',hairStyle:8,
    ...Object.fromEntries(Object.entries(spec.ranges).map(([key,[,max]])=>[key,max])),
    art:'1:2014ffffff'+'0000'.repeat(1533),doodle:'00'+'1234'.repeat(255)};
  for(const sample of [...Object.values(spec.samples),large,spec.base]){
    const avatar={...spec.base,...sample};
    const input=sample===spec.samples['5.3.0']?avatar:{schema:2,art:null,doodle:null,
      ...Object.fromEntries(Object.keys(detailRanges).map(k=>[k,null])),...avatar};
    const result=await call('profileSync',{...account.profile,revision,avatar:input});
    assert.equal(result.statusCode,200);
    assert.deepEqual(result.json().account.profile.avatar,{...avatar,badgeText:''});
    revision++;
  }
  for(let slot=1;slot<=12;slot++){
    const result=await call('wardrobeSync',{...save,slot,label:'影'.repeat(24),avatar:large});
    assert.equal(result.statusCode,200);
  }
  const rows=(await call('wardrobeSync',{op:'list'})).json().wardrobe.rows;
  assert.equal(rows.length,12);
  for(const row of rows)assert.deepEqual(row.avatar,large);
  assert.equal((await call('wardrobeSync',{...save,revision:1,avatar:{...large,art:large.art+'0000'}})).statusCode,400);
  assert.equal((await call('wardrobeSync',{op:'delete',slot:1,revision:1})).statusCode,200);
  assert.equal((await call('wardrobeSync',{...save,revision:2})).statusCode,200);
  assert.equal((await call('wardrobeSync',{...save,revision:1})).statusCode,409);
});
test('an older service cannot silently replace a profile carrying an unsupported trait',async t=>{
  const f=await fixture(t,isolated);f.enable();
  const {account,token}=(await f.login(email,f.invite())).json();
  const params={...account.profile,revision:account.revision,viewer:account.id,epoch:account.appearanceEpoch};
  const newer={...account.profile,avatar:{...account.profile.avatar,...spec.future}};
  assert.equal((await f.call('profileSync',{...params,avatar:newer.avatar},token)).statusCode,400);
  f.db.prepare('UPDATE accounts SET profile=? WHERE id=?').run(JSON.stringify(newer),account.id);
  for(const action of ['profile','profileSync']){
    assert.equal((await f.call(action,params,token)).statusCode,409);
  }
  const current=(await f.call('me',{},token)).json().account;
  assert.equal(current.revision,account.revision);
  assert.deepEqual(current.profile,newer);
});
