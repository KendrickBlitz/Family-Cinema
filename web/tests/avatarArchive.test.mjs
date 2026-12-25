import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
import {limits,detailRanges,cuts,cutOrder,profileAvatar,needsModernProfile} from '../src/utils/avatarPreferences.ts';
const hook=registerHooks({resolve(id,ctx,next){return next(id==='./avatarPreferences'?id+'.ts':id,ctx)}});
const {exportLook,importLook,snapshot,restoreLook,emptySlot,localShelf,shelf,ArchiveConflict,capacity}=await import('../src/utils/avatarArchive.ts');
const {avatarDefaults,portrait,skinTones,irisColors,hairColors}=await import('../src/utils/avatarTones.ts');
const {roomAppearance}=await import('../src/utils/favoriteTeams.ts');
hook.deregister();
const spec=JSON.parse(readFileSync(new URL('../../tests/fixtures/avatar-v1.json',import.meta.url),'utf8'));
const base={jacketColor:'#3b82f6',glowstickColor:'#22d3ee',accessory:'none',hairStyle:0};
const art='1:2114ffaa00303080408970.3002ffffee50407045';
const look={...base,art,doodle:'00abcd',hairStyle:8,eyewear:'square',headwear:'beanie',eyeTilt:0,
  ...Object.fromEntries(Object.entries(detailRanges).map(([key,[,hi]])=>[key,hi]))};
function store(){
  const data=new Map();
  return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};
}
test('wardrobe file round trips optional features without account, badge or team metadata',()=>{
  const value=exportLook({...look,badgeText:'private-badge',teamId:'private-team',signature:'private-signature',
    privacy:{presence:'none'},user:'private-user',token:'private-token'});
  assert.ok(!/private|teamId|badgeText|token/.test(value));
  assert.deepEqual(importLook(value),look);
  const reset={...look,...restoreLook(base)};
  assert.deepEqual(snapshot(reset),base);
  assert.equal(reset.art,undefined);
  assert.equal(reset.doodle,undefined);
  assert.equal(reset.eyewear,undefined);
  assert.equal(reset.hairStyle,0);
});
test('strict imports reject bad envelopes, versions, oversize, markup, prototype fields and malformed values',()=>{
  const file=JSON.parse(exportLook(base));
  for(const patch of [{headForm:5},{eyeTilt:-3},{headwear:'none '},{badgeText:'x'},{art:'<image/>'},
    {doodle:'991200'},{jacketColor:'url(http://invalid.test)'},{glowstickColor:null},{hairStyle:9},{hairStyle:undefined},
    {accessory:[]},{constructor:{}},{eyeCut:1.5}]){
    assert.throws(()=>importLook(JSON.stringify({...file,avatar:{...base,...patch}})));
  }
  for(const s of ['null','[]','{',JSON.stringify({...file,version:2}),JSON.stringify({...file,extra:1}),
    '{"format":"syncstage.avatar","version":1,"avatar":{"__proto__":{},"x":1}}',' '.repeat(12289)]){
    assert.throws(()=>importLook(s));
  }
});
test('guest shelf rejects stale saves, keeps tombstones, and never overwrites a broken store',()=>{
  const storage=store();
  const save={op:'save',avatar:look,label:'造型',slot:1,revision:0};
  const one=localShelf(storage,save);
  assert.deepEqual(shelf({version:1},one),one);
  assert.throws(()=>localShelf(storage,save),ArchiveConflict);
  const deleted=localShelf(storage,{op:'delete',slot:1,revision:1});
  assert.equal(deleted.rows[0].avatar,null);
  assert.throws(()=>localShelf(storage,save),ArchiveConflict);
  for(let i=1;i<=capacity;i++){
    const free=emptySlot(localShelf(storage));
    assert.equal(free.slot,i);
    localShelf(storage,{...save,...free});
  }
  assert.equal(emptySlot(localShelf(storage)),undefined);
  assert.throws(()=>localShelf(storage,{...save,slot:13}));
  assert.throws(()=>shelf({version:2,rows:[one.rows[0],one.rows[0]]}));
  assert.throws(()=>localShelf({getItem:()=>'bad',setItem:()=>assert.fail()},save),SyntaxError);
  assert.throws(()=>localShelf({getItem:()=>null,setItem:()=>{throw Error('quota')}},save),/quota/);
});
test('shared v1 corpus pins stable cut and palette IDs, derived features, transferable look and room patch',()=>{
  assert.deepEqual(limits,spec.ranges);
  assert.deepEqual(cuts,spec.cuts);
  assert.deepEqual([...cutOrder].sort((a,b)=>a-b),cuts.map((_,i)=>i));
  assert.deepEqual([skinTones,hairColors,irisColors],[spec.skin,spec.hair,spec.iris]);
  for(const [id,[faceShape,skinTone,hairColor,eyes,brows]] of spec.defaultsByCut.entries()){
    assert.deepEqual(avatarDefaults(id),{faceShape,skinTone,hairColor,eyes,brows,mouth:0,eyeSpacing:0,eyeHeight:0});
    assert.equal(portrait({hairStyle:id}).upperLash,eyes===2?1:0);
  }
  for(const sample of Object.values(spec.samples)){
    const look={...spec.base,...sample};
    const wire=JSON.stringify({format:spec.format,version:spec.version,avatar:look});
    assert.deepEqual(importLook(wire),look);
    assert.deepEqual(importLook(exportLook(importLook(exportLook(look)))),look);
    assert.deepEqual(portrait(look),portrait(restoreLook(look)));
    const profile=profileAvatar(look),patch=roomAppearance(look);
    for(const key of [...Object.keys(detailRanges),'art','doodle']){
      assert.equal(profile[key],look[key]??null,key);
    }
    for(const key of [...Object.keys(limits),'eyewear','headwear','doodle','art']){
      assert.equal(patch[key],look[key]??null,key);
    }
  }
  for(const [key,[lo,hi]] of Object.entries(limits)){
    const value=n=>JSON.stringify({format:spec.format,version:spec.version,avatar:{...base,[key]:n}});
    for(const n of [lo,hi,0])assert.equal(importLook(value(n))[key],n);
    for(const n of [lo-1,hi+1,null])assert.throws(()=>importLook(value(n)));
  }
  assert.equal(needsModernProfile(base,null),false);
  assert.equal(needsModernProfile({...base,irisColor:0},null),true);
  assert.equal(needsModernProfile(base,'val-lev'),true);
  assert.equal(needsModernProfile({...base,hairStyle:8},null),true);
  const large={...look,art:'1:2014ffffff'+'0000'.repeat(1533),doodle:'00'+'1234'.repeat(255)};
  assert.deepEqual(importLook(exportLook(large)),large);
});
test('guest mixed shelves protect unsupported slots while editing and exporting supported content',()=>{
  const row={slot:1,updated:1,revision:1,label:'A',avatar:look};
  const opaque={...row,slot:12,avatar:{...look,...spec.future}};
  const invalid={...row,slot:2,avatar:{...look,art:'1:00'}};
  const data={version:12,rows:[row,invalid,...Array.from({length:9},(_,i)=>({...row,slot:i+3})),opaque]};
  let raw=JSON.stringify(data);
  const db={getItem:()=>raw,setItem:(_,v)=>{raw=v}};
  const mixed=localShelf(db);
  assert.equal(mixed.rows.filter(r=>r.avatar).length,10);
  assert.equal(mixed.rows[1].locked,'invalid');
  assert.equal(mixed.rows[11].locked,'unsupported');
  assert.equal(mixed.rows[11].avatar,null);
  assert.equal(emptySlot(mixed),undefined);
  assert.deepEqual(importLook(exportLook(mixed.rows[0].avatar)),look);
  for(const op of ['save','delete'])for(const slot of [2,12]){
    assert.throws(()=>localShelf(db,{op,slot,revision:1,label:'B',avatar:base}),ArchiveConflict);
  }
  localShelf(db,{op:'save',slot:1,revision:1,label:'B',avatar:base});
  localShelf(db,{op:'delete',slot:1,revision:2});
  const stored=JSON.parse(raw);
  assert.deepEqual(stored.rows.find(r=>r.slot===12),opaque);
  assert.deepEqual(stored.rows.find(r=>r.slot===2),invalid);
  assert.deepEqual(emptySlot(localShelf(db)),{slot:1,revision:3});
  const prior=shelf({...data,epoch:'a'.repeat(32)});
  assert.throws(()=>shelf({version:12,epoch:'b'.repeat(32)},prior));
  assert.throws(()=>shelf({version:12},prior));
  assert.throws(()=>shelf({...data,rows:[row,row]}));
  assert.throws(()=>localShelf({getItem:()=>JSON.stringify({...data,formatVersion:2}),setItem:()=>assert.fail()}));
});
