import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRoomInvite, roomInviteLink, smartEndpoint } from '../src/utils/roomInvite.ts';
import { NetworkSampler, estimateBudget } from '../src/utils/roomNetwork.ts';

test('SEC5 remote smart rooms require secure transport, local test exceptions stay local',()=>{
  for(const [secure,plain,media] of [['https','http',false],['wss','ws',true]]){
    assert(smartEndpoint(secure+'://cinema.example:8443/lab',media));
    assert(smartEndpoint(plain+'://127.0.0.1:3407',media));
    assert(!smartEndpoint(plain+'://localhost:3407',media,false));
    for(const value of [plain+'://cinema.example',plain+'://localhost.invalid',
      secure+'://user@cinema.example',secure+'://cinema.example/?token=x',
      secure+'://cinema.example/#fragment',secure+'://', 'bad address']){
      assert(!smartEndpoint(value,media));
    }
  }
});

test('invite parsing stays local and only accepts exact destinations',()=>{
  const base='https://cinema.example/lab';
  const link=base+'/?room=123456#e2ee=secret%2B1';
  const invite=roomInviteLink(base+'?ignored=1#e2ee=old','123456');
  assert.equal(invite,base+'/?room=123456');
  assert.deepEqual(parseRoomInvite(invite,base),{code:'123456',secret:''});
  assert.deepEqual(parseRoomInvite(link,base),{code:'123456',secret:'secret+1'});
  assert.deepEqual(parseRoomInvite('syncstage://join/123456',base),{code:'123456',secret:''});
  for(const value of ['text','syncstage://join/012345','syncstage://join/123456?bad=true',
    'syncstage://join/123456#e2ee=secret',link.replace('example','example.invalid'),
    link.replace('https://','https://u:p@'),invite+'&room=654321',invite+'#other',invite+'#e2ee=']){
    assert.equal(parseRoomInvite(value,base),undefined);
  }
});

test('stats use selected transports, sum deltas and discard stale links',()=>{
  const sampler=new NetworkSampler();
  const sample=n=>new Map([['direct:one',[
    {type:'transport',selectedCandidatePairId:'live'},
    {type:'candidate-pair',id:'live',currentRoundTripTime:.026,bytesSent:n*125000,
     bytesReceived:n*1000000,availableOutgoingBitrate:25000000},
    {type:'candidate-pair',id:'dead',currentRoundTripTime:.8,bytesReceived:n*70000000},
    {type:'inbound-rtp',packetsLost:n,packetsReceived:n*99},
  ]]]);
  assert.equal(sampler.sample(sample(1),1,1000).down,undefined);
  assert.deepEqual(sampler.sample(sample(2),59,2000),{up:1,down:8,loss:1,rtt:26,bandwidth:25000000,fps:58});
  assert.equal(sampler.sample(new Map(),59,3000).rtt,undefined);
  assert.equal(sampler.sample(sample(4),59,4000).up,undefined);
});

test('assistance grows gradually, reserves capacity and backs off under pressure',()=>{
  assert.equal(estimateBudget(12,{bandwidth:0}),0);
  assert.equal(estimateBudget(12,{bandwidth:1e8}),14);
  assert.equal(estimateBudget(12,{bandwidth:1e6,probe:100}),0);
  assert.equal(estimateBudget(12,{bandwidth:1.9e6}),1);
  assert.equal(estimateBudget(0,{probe:40}),2);
  assert.equal(estimateBudget(12,{probe:NaN}),0);
  assert.equal(estimateBudget(12,{bandwidth:0,probe:40}),0);
  assert.equal(estimateBudget(12,{}),0);
  assert.equal(estimateBudget(24,{bandwidth:1e7}),7);
  assert(estimateBudget(24,{bandwidth:1e8,loss:8})<20);
  assert(estimateBudget(12,{bandwidth:0,rtt:270})<10);
});

test('co-located probes cannot inflate a shared uplink or erase an observed low rate',async()=>{
 const {usableUpload}=await import('../src/utils/roomNetwork.ts');
 const shared={sharedExit:true,probe:500};
 assert.equal(usableUpload(shared),undefined);
 assert.equal(usableUpload({...shared,uplink:30}),21);
 assert.equal(usableUpload({...shared,uplink:30,bandwidth:1e6}),0);
 assert.equal(usableUpload({...shared,uplink:30,bandwidth:0}),0);
 assert.equal(usableUpload({...shared,sharedExit:false,uplink:30}),100);
});

test('only low uplink uses fractional budgets and requires healthy measured paths for extra capacity',async()=>{
 const {usableUpload}=await import('../src/utils/roomNetwork.ts');
 const s={sharedExit:true,uplink:5,probe:1000};
 assert.equal(usableUpload(s),3);
 assert.equal(usableUpload(s,true),3.5);
 assert.equal(usableUpload({...s,rtt:40,loss:0},true),3.9);
 assert.equal(usableUpload({...s,rtt:220,loss:0},true),3);
 assert.equal(usableUpload({...s,rtt:40,loss:8},true),3);
 assert.equal(usableUpload({...s,uplink:undefined},true),undefined);
});
