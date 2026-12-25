import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {detailRanges,setHiddenPaint} from '../src/utils/avatarPreferences.ts';
import ts from 'typescript';

const hooks=registerHooks({
  resolve(id,context,next){
    return next(['./avatarPreferences','../utils/avatarPreferences','../utils/facePaint','../utils/avatarTones','../utils/favoriteTeams'].includes(id)?id+'.ts':id,context);
  },
  load(url,context,next){
    if(url.endsWith('.css'))return {shortCircuit:true,format:'module',source:''};
    if(!url.endsWith('.tsx'))return next(url,context);
    const source=ts.transpileModule(readFileSync(new URL(url),'utf8'),{
      compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}
    }).outputText;
    return {shortCircuit:true,format:'module',source};
  }
});
const {Portrait}=await import('../src/components/FriendPortrait.tsx');
hooks.deregister();

function thumbnail(traits={},state={}){
  const person={nickname:'private-name',handle:'private-handle',...state,
    avatar:{hairStyle:0,jacketColor:'#386b6a',glowstickColor:'#fff222',eyes:1,...traits}};
  return renderToStaticMarkup(createElement(Portrait,{person}));
}

test('static portraits follow the appearance, independent of presence and identity',()=>{
  const base=thumbnail();
  assert.match(base,/viewBox="0 0 44 44"/);
  assert.doesNotMatch(base,/private-|<canvas|<image|href=/);
  assert.equal(base,thumbnail({},{nickname:'changed',handle:'different',state:'blocked'}));
  assert.equal(new Set(Array.from({length:9},(_,hairStyle)=>thumbnail({hairStyle}))).size,9);
  for(const [key,value] of Object.entries({irisColor:2,faceShape:3,eyes:2,brows:3,mouth:1,beard:3,skinTone:5,
    eyeSize:2,eyeSpacing:-2,eyeHeight:1,mouthHeight:2,hairColor:5,headwear:'band',eyewear:'sun'})){
    assert.notEqual(thumbnail({[key]:value}),base,key);
  }
  assert.equal(thumbnail({accessory:'glasses'}),thumbnail({eyewear:'round'}));
  assert.notEqual(thumbnail({eyewear:'square'}),thumbnail({eyewear:'square',glassesSize:2}));
  assert.equal(thumbnail({eyes:3,irisColor:4}),thumbnail({eyes:3,irisColor:2}));
  assert.equal(thumbnail({headwear:'none',accessory:'cap'}),base);
});

test('portrait responds to every fine adjustment and ignores malformed values',()=>{
  for(const [key,[lo,hi]] of Object.entries(detailRanges)){
    const preset=key==='lidOffset'?{lid:1}:{};
    const initial=thumbnail(preset);
    assert.notEqual(thumbnail({...preset,[key]:hi}),initial,key);
    for(const bad of [lo-1,hi+1,Infinity,'1',.5]){
      assert.equal(thumbnail({...preset,[key]:bad}),initial,key);
    }
  }
  assert.equal(thumbnail({eyes:3,eyeCut:2}),thumbnail({eyes:3}));
  assert.equal(new Set([0,1,2].map(eyeCut=>thumbnail({eyeCut}))).size,3);
});

test('invalid avatar data cannot introduce a remote fill or invalid coordinates',()=>{
  const html=thumbnail({jacketColor:'url(https://invalid.example)',glowstickColor:'url(bad)',headwear:'band',
    hairStyle:99,faceShape:-1,eyeSize:Infinity,eyeHeight:'bad',irisColor:9});
  assert.doesNotMatch(html,/url\(|NaN|undefined|Infinity/);
});

test('layered portraits clip highlights and suppress custom bangs under hats',()=>{
  const art='1:2114ffaa00303080408970.3002ffffee50407045';
  const image=thumbnail({art});
  assert.match(image,/#ffaa00/);
  assert.match(image,/mask="url\(#/);
  assert.match(image,/#ffffee/);
  assert.doesNotMatch(thumbnail({art,headwear:'cap'}),/#ffaa00/);
  assert.equal(thumbnail({art:'1:<script>'}),thumbnail());
});

test('paint is reconstructed from numeric points below facial features, never as raw markup',()=>{
  const image=thumbnail({doodle:'21ff800000.721234'});
  assert.match(image,/M255 128Q255 128 127.5 64L0 0/);
  assert.match(image,/M18 52l.01 0/);
  assert.ok(image.indexOf('M255 128')<image.indexOf('M22 25'));
  assert.equal(thumbnail({doodle:'<image href="https://example.invalid"/>'}),thumbnail());
});
test('hide other drawings restores the original haircut without modifying shared profiles',()=>{
  const base={hairStyle:8,eyes:1};
  const painted={...base,art:'1:2114ffaa00303080408970',doodle:'21ab43'};
  const visible=thumbnail(painted);
  assert.notEqual(visible,thumbnail(base));
  try{
    setHiddenPaint(true);
    assert.equal(thumbnail(painted),thumbnail(base));
  }finally{setHiddenPaint(false)}
  assert.equal(thumbnail(painted),visible);
});
