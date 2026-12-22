import {test} from 'node:test';
import assert from 'node:assert/strict';
import {filterSources,selectionState} from '../src/utils/captureCatalog.ts';

const game={id:'window:32:p146',name:'Counter-Strike 2',process:'cs2.exe',className:'SDL_app',kind:'window'};
const tool={id:'window:44:p784',name:'计时器',process:'DeskTools.exe',extra:true,kind:'window'};
const display={id:'screen:8:0',name:'显示器 1',kind:'screen'};
const items=[game,tool,display];
test('filter by process, display kind and multiword title without exposing extra tools by default',()=>{
  assert.deepEqual(filterSources(items,'all','',false),[game,display]);
  assert.deepEqual(filterSources(items,'window',' cs2.EXE  Strike ',false),[game]);
  assert.deepEqual(filterSources(items,'window','SDL',false),[game]);
  assert.deepEqual(filterSources(items,'window','计时',false),[tool]);
  assert.deepEqual(filterSources(items,'window','',true),[game,tool]);
  assert.deepEqual(filterSources(items,'screen','',true),[display]);
});
test('keep an exact selection across title change, never transfer it to a replacement process or window',()=>{
  const renamed={...game,name:'CS2'};
  assert.deepEqual(selectionState(game,[renamed]).source,renamed);
  for(const id of ['window:32:p500','window:33:p146']){
    const state=selectionState(game,[{...game,id},display]);
    assert.equal(state.source,null);
    assert.match(state.message,/重新选择/);
  }
  assert.equal(selectionState(game,[]).source,null);
});
test('system selections are independent of enumeration',()=>{
  const picked={id:'picked:42:0',kind:'picked',name:'窗口'};
  assert.equal(selectionState(picked,items).source,picked);
});
