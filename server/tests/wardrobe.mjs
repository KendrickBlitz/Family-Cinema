import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers/accountFixture.mjs';

test('private wardrobe follows the session, independently versions each slot and keeps deletions across restarts',async t=>{
  const f=await fixture(t,{friendsMode:'off',privateChat:false});
  f.enable();
  const email='wardrobe@example.test';
  const first=(await f.login(email,f.invite())).json();
  const second=(await f.login(email)).json();
  const stranger=(await f.login('separate@example.test',f.invite())).json();
  const viewer=first.account.id;
  assert.equal(first.account.wardrobeVersion,1);
  const request=(client,patch={})=>f.call('wardrobe',{viewer:client.account.id,op:'list',...patch},client.token);
  const list=async(client,patch={})=>(await request(client,patch)).json().wardrobe;
  const look={hairStyle:8,accessory:'glasses',jacketColor:'#ef4444',glowstickColor:'#22d3ee',
    eyewear:'round',headwear:'cap',eyeTilt:0,headForm:3,art:'1:2114ffaa00303080408970.3002ffffee50407045',doodle:'22ff00'};
  const save={op:'save',slot:1,label:'小鹿',revision:0,avatar:look};
  assert.equal((await f.call('wardrobe',{viewer,...save})).statusCode,401);
  assert.equal((await request(stranger,{viewer,...save})).statusCode,403);
  assert.deepEqual((await list(first)).rows,[]);
  const responses=await Promise.all([request(first,save),request(second,save)]);
  assert.deepEqual(responses.map(r=>r.statusCode).sort(),[200,409]);
  const stored=await list(second);
  assert.equal(stored.version,1);
  assert.equal(stored.profileRevision,first.account.revision);
  assert.deepEqual(stored.rows[0].avatar,look);
  assert.equal((await list(first,{since:1})).rows,undefined);
  assert.deepEqual((await list(stranger)).rows,[]);
  const other={...save,slot:12,label:'冬天'};
  assert.equal((await request(second,other)).statusCode,200);
  assert.equal((await request(first,{op:'delete',slot:1,revision:0})).statusCode,409);
  assert.equal((await request(second,{op:'delete',slot:1,revision:1})).statusCode,200);
  await f.restart();
  const fresh=await list(first);
  assert.equal(fresh.rows[0].avatar,null);
  assert.equal(fresh.rows[0].label,null);
  assert.equal(fresh.rows[1].label,'冬天');
  assert.equal((await request(first,save)).statusCode,409);
  assert.equal((await request(first,{...save,revision:2})).statusCode,200);
  const me=(await f.call('me',{},first.token)).json().account;
  assert.deepEqual(me.profile,first.account.profile);
  assert.equal(me.revision,first.account.revision);
  assert.ok(!JSON.stringify(me).includes(look.art));
  for(const patch of [{slot:0},{slot:13},{slot:1.5},{label:' '},{label:'x'.repeat(25)},{label:'a\u202eb'},
    {avatar:{}},...['teamId','badgeText','photo','key','faceWidth','art','eyewear'].map(key=>({avatar:{...look,[key]:'bad'}}))]){
    assert.equal((await request(first,{...save,slot:2,...patch})).statusCode,400);
  }
  assert.equal((await list(second)).version,4);
});
