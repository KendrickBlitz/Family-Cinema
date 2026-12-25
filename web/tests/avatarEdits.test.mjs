import {test} from 'node:test';
import assert from 'node:assert/strict';
import {differences,facePresets,moveEdit,recordEdit,startEdits} from '../src/utils/avatarEdits.ts';
import {limits,displayedAvatar} from '../src/utils/avatarPreferences.ts';

const base=Object.freeze({hairStyle:0,jacketColor:'#019370',glowstickColor:'#222222',
  accessory:'glasses',eyewear:'square',teamId:'val-lev',badgeText:'A',faceShape:0,art:'1:2014ffeeff4444',
  doodle:'22ff00',blush:3,irisColor:4,skinTone:2,headForm:2});

test('gesture history keeps explicit zero, clears absent fields and branches only on real edits',()=>{
  const initial=startEdits(base);
  const changed=recordEdit(initial,{eyeSize:0,faceShape:1});
  const restored=moveEdit(changed,-1);
  assert.deepEqual(differences(changed.steps[1],restored.steps[0]),{eyeSize:undefined,faceShape:0});
  assert.equal(moveEdit(restored,-1),restored);
  assert.equal(recordEdit(restored,{faceShape:0}),restored);
  assert.deepEqual(moveEdit(restored,1),changed);
  const branch=recordEdit(restored,{eyeSize:-1});
  assert.equal(moveEdit(branch,1),branch);
  let long=initial;
  for(let i=0;i<127;i++)long=recordEdit(long,{eyeTilt:i%5-2});
  assert.equal(long.index,40);
  assert.equal(long.steps.length,41);
  assert.equal(long.original,base);
  assert.deepEqual(differences(base,{...base,teamId:null,badgeText:'B'}),{});
});

test('each preset is one reversible edit, scoped to face contours or eyes and brows',()=>{
  for(const [group,choices] of Object.entries(facePresets))for(const {patch} of choices){
    for(const [name,value] of Object.entries(patch)){
      assert.match(name,group==='face'?/^(face|chin|cheek)/:/^(eye|brow|upperLash|irisSize)/);
      const [lo,hi]=limits[name];
      assert.ok(value===undefined||Number.isInteger(value)&&value>=lo&&value<=hi);
    }
    const next=recordEdit(startEdits(base),patch);
    assert.equal(next.index,1);
    assert.deepEqual(moveEdit(next,-1).steps[0],base);
    for(const field of ['skinTone','headForm','blush','irisColor','eyewear','teamId','art','doodle','hairStyle']){
      assert.equal(next.steps[1][field],base[field]);
    }
  }
});

test('hiding paint is a presentation choice and never changes member data',()=>{
  const masked=displayedAvatar(base,true);
  assert.equal(masked.art,undefined);
  assert.equal(masked.doodle,undefined);
  assert.equal(masked.hairStyle,0);
  assert.equal(displayedAvatar(masked,true),masked);
  assert.equal(displayedAvatar(base,false),base);
  assert.ok(base.art&&base.doodle);
});
