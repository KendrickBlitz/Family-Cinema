import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hooks=registerHooks({resolve(id,ctx,next){
  return next(['./avatarArchive','./avatarPreferences','./shareDefaults'].includes(id)?id+'.ts':id,ctx);
}});
const {checkpoint,migrateProfile,restoreMissing}=await import('../src/utils/profileUpgrade.ts');
hooks.deregister();

const schema='syncstage_local_schema',pending='syncstage_local_pending',shelf='syncstage_guest_wardrobe_v1';
function storage(initial={}){
  const data=new Map(Object.entries(initial));
  return {getItem:k=>data.get(k)??null,removeItem:k=>data.delete(k),setItem:(k,v)=>data.set(k,v)};
}
const old={syncstage_lobby_accessory:'headband',syncstage_share_codec:'av1'};
const deleted=JSON.stringify({version:2,rows:[{slot:1,revision:2,updated:100,label:null,avatar:null}]});
test('legacy settings migrate by steps once, backup excludes accounts, urls and device secrets',async()=>{
  const store=storage({...old,[shelf]:deleted,token:'x',syncstage_url_cloud:'x',chat:'x',account:'x'});
  const saves=[];
  await migrateProfile(store,v=>saves.push(v));
  await migrateProfile(store,v=>saves.push(v));
  assert.deepEqual(saves,[{...old,[shelf]:deleted}]);
  assert.equal(store.getItem(schema),'2');
  assert.equal(store.getItem('syncstage_lobby_headwear'),'band');
  assert.equal(JSON.parse(store.getItem('syncstage_share_defaults_v1')).videoCodec,'av1');
  assert.equal(store.getItem(shelf),deleted);
  assert.equal(store.getItem('token'),'x');
});
test('intermediate profile leaves explicit cosmetics intact and resumes interrupted writes',async()=>{
  const store=storage({...old,[schema]:'1',syncstage_lobby_headwear:'none',
    [pending]:JSON.stringify({to:1,values:{syncstage_lobby_headwear:'cap',syncstage_lobby_eyewear:'round'}})});
  await migrateProfile(store,async()=>{});
  assert.equal(store.getItem('syncstage_lobby_headwear'),'none');
  assert.equal(store.getItem('syncstage_lobby_eyewear'),'round');
  assert.equal(store.getItem(pending),null);
  assert.equal(store.getItem(schema),'2');
});
test('quota, denied checkpoint and concurrent edits never publish a partial migration',async()=>{
  const store=storage(old),write=store.setItem;
  await assert.rejects(migrateProfile(store,()=>Promise.reject(Error('backup refused'))),/refused/);
  store.setItem=(key,value)=>{if(key===schema)throw Error('quota');write(key,value)};
  await assert.rejects(migrateProfile(store,async()=>{}),/quota/);
  assert.equal(store.getItem(pending),null);
  assert.equal(store.getItem(schema),null);
  assert.deepEqual(checkpoint(store),old);
  await assert.rejects(migrateProfile(store,async()=>write('syncstage_nick','edited')),/变化/);
  assert.equal(store.getItem('syncstage_nick'),'edited');
});
test('manual repair skips existing shelf tombstones, new guest and newer settings',()=>{
  const store=storage({syncstage_nick:'new',[shelf]:deleted,syncstage_look_sensitivity:'75'});
  const count=restoreMissing(store,{syncstage_nick:'old',...old,[shelf]:'{"version":0,"rows":[]}',syncstage_look_sensitivity:'50'});
  assert.equal(count,1);
  assert.deepEqual(checkpoint(store),{syncstage_nick:'new',[shelf]:deleted,syncstage_look_sensitivity:'75',syncstage_share_codec:'av1'});
  assert.throws(()=>restoreMissing(store,{token:'x'}));
  assert.throws(()=>restoreMissing(store,{[shelf]:'{"version":3,"rows":[]}'}));
});
test('future and oversized records stop before backup or writes',async()=>{
  const store=storage({...old,[schema]:'9'});
  await assert.rejects(migrateProfile(store,()=>assert.fail()),/格式/);
  assert.throws(()=>restoreMissing(store,old),/格式/);
  assert.equal(store.getItem(schema),'9');
  assert.throws(()=>checkpoint(storage({[shelf]:'z'.repeat(524288)})),/上限/);
});
test('guest shelf unknown slots are preserved byte for byte and not silently simplified',()=>{
  const raw=JSON.stringify({version:1,rows:[{slot:2,revision:1,updated:11,avatar:{future:12},label:'future'}]});
  const store=storage();
  assert.equal(restoreMissing(store,{[shelf]:raw}),1);
  assert.equal(store.getItem(shelf),raw);
});
