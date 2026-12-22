import test from 'node:test';
import assert from 'node:assert/strict';
import {hdrAnswer,hdrPacket,parseHdr,HdrConsensus} from '../src/utils/hdrSession.ts';
import {outputFor,hdrKind} from '../src/utils/hdrOutput.ts';

test('unknown devices, software decode and 8 bit imports cannot approve ten-bit output',()=>{
  assert.equal(hdrAnswer(undefined),false);
  assert.equal(hdrAnswer({web:'none',native:true}),false);
  assert.equal(hdrAnswer({web:'software',precision:true}),false);
  assert.equal(hdrAnswer({web:'web',precision:false}),false);
  assert.equal(hdrAnswer({web:'web',precision:true}),true);
  assert.equal(hdrAnswer({web:'none',independent:true}),true);
});
test('room packets are bounded and stream scoped',()=>{
  const packet=hdrPacket(4294967295,true,3);
  assert.deepEqual(parseHdr(packet,true),{stream:4294967295,mask:3});
  assert.equal(parseHdr(packet,false),undefined);
  assert.equal(parseHdr(packet.slice(1),true),undefined);
  assert.equal(parseHdr(hdrPacket(8,true,4),true),undefined);
});
test('legacy viewer forces immediate fallback and a new SID cannot inherit the permit',()=>{
  const q=new HdrConsensus();
  q.update('a',3,0);
  assert.equal(q.decide(['a'],'av1',0),false);
  assert.equal(q.decide(['a'],'av1',3000),true);
  assert.equal(q.decide(['a','legacy'],'av1',3001),false);
  assert.equal(q.decide(['a'],'av1',3100),false);
  assert.equal(q.decide(['a'],'av1',6101),true);
  assert.equal(q.decide(['new'],'av1',6102),false);
  assert.equal(q.decide(['a'],'av1',6103),false);
});
test('mixed HDR and SDR displays keep the same signal when both can decode',()=>{
  const q=new HdrConsensus();
  q.update('hdr',3,0);q.update('sdr',1,0);
  assert.equal(q.decide(['hdr','sdr'],'av1',0),false);
  assert.equal(q.decide(['hdr','sdr'],'h265',1),false);
  assert.equal(q.decide(['hdr','sdr'],'h265',3001),true);
  assert.equal(q.decide(['hdr','sdr'],'h265',12501),false);
  assert.equal(q.decide([],'h265',12502),false);
});
test('switches between reference whites, explicit SDR and unavailable displays do not retain stale peaks',()=>{
  const a={active:true,white:180,peak:600,bits:10};
  assert.deepEqual(outputFor('auto',a,true),{hdr:true,white:180,peak:600});
  assert.deepEqual(outputFor('auto',{...a,white:260,peak:1200},true),{hdr:true,white:260,peak:1200});
  for(const bad of [null,{...a,active:false},{...a,white:null},{...a,peak:NaN}])assert.equal(outputFor('auto',bad,true).hdr,false);
  assert.equal(outputFor('sdr',a,true).hdr,false);
  assert.equal(hdrKind('arib-std-b67'),'HLG');
  assert.equal(hdrKind('smpte2084'),'PQ');
  assert.equal(hdrKind('bt709'),null);
});
