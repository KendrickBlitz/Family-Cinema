import test from 'node:test';
import assert from 'node:assert/strict';
import {validArt,detailRanges,detailKeys,validDoodle,worn,wearPatch,preferredCut,readCasualAvatar,saveAvatarPatch} from '../src/utils/avatarPreferences.ts';
import {applyFavoriteTeam,favoriteTeams,roomAppearance} from '../src/utils/favoriteTeams.ts';

test('user choices persist while team uniforms override just the visible clothes',()=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const memory=new Map();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)}});
  try{
    const user=readCasualAvatar();
    const patch=pick=>Object.fromEntries(detailKeys.map(key=>[key,pick(detailRanges[key])]));
    assert.equal(detailKeys.length,29);
    for(const i of [0,1]){
      const values=patch(range=>range[i]);
      saveAvatarPatch(values);
      const restored=readCasualAvatar();
      const wire=roomAppearance(restored,favoriteTeams[0]);
      for(const key of detailKeys){
        assert.equal(restored[key],values[key],key);
        assert.equal(wire[key],values[key],key);
      }
      saveAvatarPatch(patch(range=>i?range[1]+1:undefined));
      assert.deepEqual(readCasualAvatar(),user);
      const reset=roomAppearance(readCasualAvatar());
      for(const key of detailKeys)assert.equal(reset[key],null,key);
    }
    const art='1:2114ffaa00303080408970.3002ffffee50407045';
    saveAvatarPatch({art});
    for(const team of favoriteTeams)assert.equal(roomAppearance(readCasualAvatar(),team).art,art);
    saveAvatarPatch({art:undefined});
    assert.equal(roomAppearance(readCasualAvatar()).art,null);
    const doodle='00abcdef01.2200ff';
    saveAvatarPatch({doodle});
    for(const team of favoriteTeams)assert.equal(roomAppearance(readCasualAvatar(),team).doodle,doodle);
    saveAvatarPatch({doodle:undefined});
    assert.equal(roomAppearance(readCasualAvatar()).doodle,null);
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
    const traits={irisColor:4,beard:3,eyeSize:0,glassesSize:2,mouthHeight:-2,hairStyle:8,hairColor:5,faceShape:0,eyes:0,mouth:3,brows:0,skinTone:5,eyeHeight:-2,eyeSpacing:2};
    saveAvatarPatch(traits);
    const edited=readCasualAvatar();
    for(const [key,value] of Object.entries(traits))assert.equal(edited[key],value);
    assert.equal(preferredCut('rebuilt'),8);
    saveAvatarPatch({faceShape:undefined,eyeHeight:undefined});
    assert.equal(readCasualAvatar().eyeHeight,undefined);
    assert.equal(memory.has('syncstage_lobby_faceShape'),false);
    saveAvatarPatch({irisColor:6,beard:4,eyeSize:-3,glassesSize:3,mouthHeight:-2.5,eyeHeight:-3,eyeSpacing:3,hairStyle:9,eyes:'',mouth:1.5,
      hairColor:'5px',brows:NaN,eyewear:'__proto__',headwear:'constructor',accessory:'none',skinTone:6});
    assert.deepEqual(readCasualAvatar(),user);
  }finally{
    if(previous)Object.defineProperty(globalThis,'localStorage',previous);
    else delete globalThis.localStorage;
  }
});

test('layered art is versioned, bounded and does not accept external content',()=>{
  const art='0014ff77aa0022';
  const pack=n=>'1:'+Array(n).fill(art).join('.');
  assert.ok(validArt(pack(64)));
  assert.ok(validArt('1:4144ffffff001122334455'));
  for(const bad of [pack(65),'1:','1:'+art+'.','1:0114ff22ee0011','2:'+art,'1:0010ff00001122',
    '1:5014ff00000000','1:0014ff00330000\n','1:0014ff0000'+'ffff'.repeat(1600),{},[],null,'url(x)']){
    assert.ok(!validArt(bad));
  }
});

test('room updates clear reset traits and keep the selected hat without losing glasses',()=>{
  const custom={hairStyle:7,headwear:'beanie',eyewear:'square',eyes:0,eyeHeight:-2,accessory:'glasses',
    jacketColor:'#ef4444',glowstickColor:'#22d3ee',badgeText:'unchanged'};
  const shirt=roomAppearance(custom,favoriteTeams[0]);
  assert.equal(shirt.teamId,'furia');
  assert.equal(shirt.eyewear,'square');
  assert.equal(shirt.headwear,'beanie');
  for(const team of favoriteTeams){
    const without=roomAppearance({...custom,headwear:'none'},team);
    assert.equal(without.headwear,'none');
    assert.equal(without.accessory,'glasses');
    assert.equal(roomAppearance({...custom,headwear:'cap'},team).headwear,'cap');
  }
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

test('paint accepts only bounded numeric strokes',()=>{
  for(const value of [null,{},'','010001.','001122\n','830001','01ffff.000','<svg/>','00'+'abcd'.repeat(256),Array(25).fill('001234').join('.')])
    assert.equal(validDoodle(value),false);
  for(const value of ['00'+'fe10'.repeat(255),Array(24).fill('72ff00').join('.')])assert.equal(validDoodle(value),true);
});
