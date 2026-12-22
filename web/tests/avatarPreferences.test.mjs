import test from 'node:test';
import assert from 'node:assert/strict';
import {worn,wearPatch,preferredCut,readCasualAvatar,saveAvatarPatch} from '../src/utils/avatarPreferences.ts';
import {applyFavoriteTeam,favoriteTeams,roomAppearance} from '../src/utils/favoriteTeams.ts';

test('user choices persist while team uniforms override just the visible clothes',()=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const memory=new Map();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)}});
  try{
    const user=readCasualAvatar();
    saveAvatarPatch({hairStyle:0,accessory:'glasses',jacketColor:'#10b981',glowstickColor:'#fb7185'});
    assert.equal(preferredCut('nick2'),0);
    const saved=readCasualAvatar();
    assert.equal(saved.hairStyle,0);
    for(const team of favoriteTeams){
      const a=applyFavoriteTeam(saved,team);
      assert.equal(a.teamId,team.id);
      assert.equal(a.accessory,'glasses');
      assert.equal(a.jacketColor,team.jacketColor);
      assert.equal(a.glowstickColor,team.accentColor);
      assert.equal(a.hairStyle,0);
    }
    assert.deepEqual(readCasualAvatar(),saved);
    for(const key of ['hairStyle','accessory','jacketColor','glowstickColor'])
      memory.set('syncstage_lobby_'+key,'__proto__');
    assert.deepEqual(readCasualAvatar(),user);

    for(const [old,eyewear,headwear] of [['glasses','round','none'],['cap','none','cap'],
      ['headband','none','band'],['none','none','none']]){
      saveAvatarPatch({accessory:old});
      assert.deepEqual(worn(readCasualAvatar()),{eyewear,headwear});
    }
    for(const eyewear of ['none','round','square','sun']){
      for(const headwear of ['none','band','cap','beanie']){
        saveAvatarPatch(wearPatch({eyewear,headwear}));
        assert.deepEqual(worn(readCasualAvatar()),{eyewear,headwear});
      }
    }
    const traits={hairStyle:7,hairColor:5,faceShape:0,eyes:0,mouth:3,brows:0,skinTone:5,eyeHeight:-2,eyeSpacing:2};
    saveAvatarPatch(traits);
    const edited=readCasualAvatar();
    for(const [key,value] of Object.entries(traits))assert.equal(edited[key],value);
    assert.equal(preferredCut('rebuilt'),7);
    saveAvatarPatch({faceShape:undefined,eyeHeight:undefined});
    assert.equal(readCasualAvatar().eyeHeight,undefined);
    assert.equal(memory.has('syncstage_lobby_faceShape'),false);
    saveAvatarPatch({eyeHeight:-3,eyeSpacing:3,hairStyle:8,eyes:'',mouth:1.5,
      hairColor:'5px',brows:NaN,eyewear:'__proto__',headwear:'constructor',accessory:'none',skinTone:6});
    assert.deepEqual(readCasualAvatar(),user);
  }finally{
    if(previous)Object.defineProperty(globalThis,'localStorage',previous);
    else delete globalThis.localStorage;
  }
});

test('room updates clear reset traits and restore the user hat without losing glasses',()=>{
  const custom={hairStyle:7,headwear:'beanie',eyewear:'square',eyes:0,eyeHeight:-2,accessory:'glasses',
    jacketColor:'#ef4444',glowstickColor:'#22d3ee',badgeText:'unchanged'};
  const shirt=roomAppearance(custom,favoriteTeams[0]);
  assert.equal(shirt.teamId,'furia');
  assert.equal(shirt.eyewear,'square');
  assert.equal(shirt.headwear,'cap');
  assert.equal(shirt.eyes,0);
  assert.equal(shirt.hairStyle,7);
  assert.equal(shirt.eyeHeight,-2);
  const reset=JSON.parse(JSON.stringify(roomAppearance({...custom,eyeHeight:undefined})));
  assert.equal(reset.eyeHeight,null);
  assert.equal(reset.headwear,'beanie');
  assert.equal(reset.teamId,null);
  assert.equal(reset.accessory,'glasses');
  assert.equal('badgeText' in reset,false);
});
