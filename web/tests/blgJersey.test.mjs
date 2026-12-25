import test from 'node:test';
import assert from 'node:assert/strict';
import {blgBack} from '../src/utils/blgJersey.ts';

test('BLG keeps its LPL mark and a single privacy-aware name, without a player or seat baked in',t=>{
  const path=globalThis.Path2D;
  globalThis.Path2D=class {};
  t.after(()=>{if(path)globalThis.Path2D=path;else delete globalThis.Path2D});
  const labels=[];
  const c={save(){},restore(){},translate(){},transform(){},fill(){},fillText(s){labels.push(s)}};
  blgBack(c,'bin');
  blgBack(c,'');
  blgBack(c,'   ');
  blgBack(c,'观众');
  assert.deepEqual(labels,['BIN','BLG','BLG','观众']);
});
