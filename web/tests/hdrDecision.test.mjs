import test from 'node:test';
import assert from 'node:assert/strict';
import {hdrBlock,requestFor,OutputWatch} from '../src/utils/hdrDecision.ts';

test('unknown OSD is not a negative answer, and an inactive monitor may follow Windows',()=>{
  for(const panelHdr of [null,false,true]){
    assert.equal(hdrBlock({active:false,windowsHdr:false,panelHdr},false),'');
    const signal={active:true,windowsHdr:true,panelHdr};
    assert.equal(hdrBlock(signal,false),panelHdr===false?'panel':'');
    assert.equal(hdrBlock(signal,true),'gray');
  }
  assert.equal(hdrBlock({hdrSupported:false},false),'unsupported');
});
test('switch only for recognized HDR or explicitly enhanced SDR',()=>{
  for(const mode of ['sdr','auto','system'])
    for(const reason of ['gray','unsupported','panel','output','metadata',''])
      for(const source of ['sdr','native','unknown'])
        for(const enhancement of [false,true])
          assert.equal(requestFor(mode,reason,source,enhancement),
            mode==='auto'&&!reason&&(source==='native'||source==='sdr'&&enhancement));
});
test('a transient compositor change never latches, a stable mismatch suppresses retries',()=>{
  const output=new OutputWatch();
  const on={active:true,windowsHdr:true};
  assert.equal(output.check(0,on,false,false),'');
  assert.equal(output.check(4499,on,false,false),'');
  assert.equal(output.check(4500,on,true,true),'');
  assert.equal(output.check(8000,on,false,false),'');
  assert.equal(output.check(12500,on,false,false),'output');
  assert.equal(output.check(13500,on,true,true),'output');
  output.reset();
  assert.equal(output.check(14000,on,true,false),'');
  assert.equal(output.check(18500,on,true,false),'metadata');
  output.reset();
  assert.equal(output.check(19000,on,true,false),'');
  assert.equal(output.check(24500,{active:false,windowsHdr:false},false,false),'');
  assert.equal(output.check(30000,on,true,false),'');
});
