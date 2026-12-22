import test from 'node:test';
import assert from 'node:assert/strict';
import {EnhanceBudget,RtxCadence,knownSdr,readEnhancement} from '../src/utils/hdrOutput.ts';

test('SDR enhancement is opt-in, and only for confirmed Rec.709 inputs',()=>{
  assert.equal(readEnhancement(null),'off');
  assert.equal(readEnhancement('ai'),'off');
  for(const value of ['smart','rtx','bt2446a','spline'])assert.equal(readEnhancement(value),value);
  const input={primaries:'bt709',transfer:'bt709',matrix:'bt709',fullRange:false};
  assert.ok(knownSdr(input));
  assert.ok(knownSdr({...input,fullRange:true}));
  assert.ok(!knownSdr({...input,fullRange:null}));
  assert.ok(!knownSdr({...input,fullRange:undefined}));
  assert.ok(knownSdr({...input,transfer:'iec61966-2-1',matrix:'rgb'}));
  for(const change of [{transfer:null},{transfer:'pq'},{transfer:'hlg'},{primaries:'bt2020'},{matrix:null}])
    assert.equal(knownSdr({...input,...change}),false);
});
test('receiver pressure, backoff and slow recovery',()=>{
  const b=new EnhanceBudget();
  for(let i=0;i<4;i++)b.sample(40,0);
  b.sample(2,0);
  assert.equal(b.level,0);
  for(let i=0;i<5;i++)b.sample(40,0);
  assert.equal(b.level,1);
  for(let i=0;i<5;i++)b.sample(40,1);
  assert.equal(b.allowed(30000),false);
  assert.equal(b.allowed(30001),true);
  assert.equal(b.level,1);
  for(let i=0;i<24;i++)b.sample(3,30001+i);
  assert.equal(b.level,0);
});
test('slow source is harmless. Two consecutive RTX presentation deficits trigger fallback',()=>{
  const rate=new RtxCadence();
  for(let i=0;i<180;i++)for(let j=0;j<4;j++)assert.ok(!rate.late(i,i));
  for(let i=180;i<299;i++)assert.ok(!rate.late(i,i>>1));
  assert.ok(rate.late(299,149));
});
