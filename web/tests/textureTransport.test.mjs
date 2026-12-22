import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compatibleTexture,hdrSignal,textureSize} from '../src/utils/textureTransport.ts';
test('only the validated limited range SDR texture can feed the cinema',()=>{
  const spec={matrix:'smpte170m',transfer:'smpte170m',fullRange:false};
  const ok=(changes={},color={})=>compatibleTexture({format:'NV12',displayWidth:1640,displayHeight:922,
    ...changes,colorSpace:{...spec,...color}},1640,922);
  assert.ok(ok());
  for(const f of ['I420P10','RGBA',null])assert.ok(!ok({format:f}));
  for(const c of [{matrix:'bt709'},{fullRange:true},{fullRange:null},{transfer:'smpte2084'},{transfer:'arib-std-b67'}])
    assert.ok(!ok({},c));
  assert.ok(!ok({displayHeight:924}));
});
test('HDR signals and even dimensions are handled explicitly',()=>{
  assert.ok(hdrSignal('pq')&&hdrSignal('hlg'));
  assert.ok(hdrSignal('smpte2084')&&hdrSignal('arib-std-b67'));
  assert.ok(!hdrSignal('bt709')&&!hdrSignal(null));
  assert.deepEqual(textureSize([1641,923],true),[1640,922]);
  assert.deepEqual(textureSize([1641,923],false),[1641,923]);
});
