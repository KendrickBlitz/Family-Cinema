import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyPair,roomMode,routeSummary,NetworkSampler} from '../src/utils/roomNetwork.ts';

const host=address=>({address,protocol:'udp',candidateType:'host'});
const a=host('192.168.1.7'),b=host('192.168.1.8');
test('selected transport and room mode are independent',()=>{
  assert.equal(roomMode(false,'home',true),'家庭公网');
  assert.equal(roomMode(false,'home',false),'局域网');
  assert.equal(roomMode(false,'cloud',true),'云服务器');
  assert.equal(roomMode(true,'cloud',true),'智能房');
  assert.equal(classifyPair(a,b).kind,'lan');
  assert.equal(classifyPair(a,a).kind,'local');
  assert.equal(classifyPair(host('::1'),host('::1')).kind,'local');
  assert.equal(classifyPair(host('fdab::10'),host('fdab::11')).kind,'lan');
  assert.equal(classifyPair(host('240e::1'),host('240f::2')).kind,'public');
  assert.equal(classifyPair(host('240e::1'),host('240e::1')).kind,'local');
  assert.equal(classifyPair(host('1.2.3.4'),host('1.2.3.4')).kind,'local');
  assert.equal(classifyPair(host('1.2.3.4'),host('5.6.7.8')).kind,'public');
  for(const hidden of ['masked.local','','100.64.0.3','198.18.0.5','0.0.0.0']){
    assert.equal(classifyPair(host(hidden),b).kind,'direct');
  }
  for(const candidateType of ['srflx','prflx']){
    const peer={...b,candidateType};
    assert.equal(classifyPair(a,peer).kind,'nat');
    assert.equal(classifyPair({...a,candidateType:'relay'},peer).kind,'relay');
  }
  assert.equal(routeSummary(['lan','nat']),'mixed');
  assert.equal(routeSummary(['direct','checking']),'checking');
  assert.equal(routeSummary([]),'waiting');
});

test('report selected TURN transport without leaking the server URL or guessing a port',()=>{
  const relay={...a,candidateType:'relay'};
  const url='turns:media.example.org:443?transport=tcp';
  for(const [extra,label] of [
    [{relayProtocol:'tls',url},'TURN/TLS 443'],[{url},'TURN/TLS 443'],
    [{relayProtocol:'tls'},'TURN/TLS'],[{url:'turns:media.example.org:5349'},'TURN/TLS'],
    [{relayProtocol:'udp'},'TURN/UDP'],[{relayProtocol:'tcp'},'TURN/TCP'],[{},'TURN']
  ]){
    const result=classifyPair({...relay,...extra},b);
    assert.equal(result.kind,'relay');
    assert.equal(result.protocol,label);
    assert.doesNotMatch(JSON.stringify(result),/example|192\.168/);
  }
  assert.equal(classifyPair(a,{...relay,url}).protocol,'UDP');
});

test('renomination replaces paths and counters without exposing addresses',()=>{
  const s=new NetworkSampler();
  const sample=(id,t)=>{
    const report=new Map([
      ['transport',{type:'transport',selectedCandidatePairId:id}],
      ['l',a],['r',b],['public',{...b,candidateType:'srflx'}],
      ...['a','b'].map(key=>[key,{type:'candidate-pair',id:key,state:'succeeded',nominated:true,
        localCandidateId:'l',remoteCandidateId:key==='a'?'r':'public',bytesReceived:t*1000,currentRoundTripTime:.012}])
    ]);
    s.sample(new Map([['direct:guest',report]]),0,t);
  };
  sample('a',1000);sample('a',2000);
  assert.equal(s.links.guest.kind,'lan');
  assert.equal(s.links.guest.down,8);
  assert.equal(s.links.guest.rtt,12);
  sample('b',3000);
  assert.equal(s.links.guest.kind,'nat');
  assert.equal(s.links.guest.down,undefined);
  assert.ok(!JSON.stringify(s.links).includes('192.168'));
  s.sample(new Map(),0,4000);
  assert.deepEqual(s.links,{});
});

test('loss uses fresh per-peer RTP deltas and ignores tiny samples',()=>{
  const sampler=new NetworkSampler();
  const report=(packetsReceived,packetsLost)=>new Map([
    ['pair',{id:'pair',type:'candidate-pair',state:'succeeded',nominated:true}],
    ['mic',{type:'inbound-rtp',packetsReceived,packetsLost}]
  ]);
  const send=(n,t)=>sampler.sample(new Map([['direct:a',report(80*n,20*n)],['direct:b',report(100*n,0)]]),0,t);
  send(1,100);send(2,2100);
  assert.equal(sampler.links.a.loss,20);
  assert.equal(sampler.links.b.loss,0);
  send(2,4100);
  assert.equal(sampler.links.a.loss,undefined);
});

test('shared exit uses the selected SFU transport, handles hairpin NAT and discards IPs',()=>{
  const s=new NetworkSampler();
  const sample=(local,remote,mapping='11.22.33.44')=>{
    const report=new Map([
      ['l',local],['r',remote],['p',{type:'candidate-pair',id:'p',state:'succeeded',nominated:true,
        localCandidateId:'l',remoteCandidateId:'r'}],
    ]);
    const stats=s.sample(new Map([['publish',report],['direct:test',new Map([
      ['c',{type:'local-candidate',candidateType:'srflx',address:mapping}]
    ])]]),0);
    assert(!JSON.stringify([stats,s.server,s.links]).includes(mapping));
    return stats.sharedExit;
  };
  assert.equal(sample(a,b),true);
  assert.equal(sample(a,host('11.22.33.44')),true);
  assert.equal(sample(a,host('11.22.33.44'),'11.22.33.45'),false);
  assert.equal(sample({...a,candidateType:'relay'},host('11.22.33.44')),undefined);
  assert.equal(s.sample(new Map(),0).sharedExit,undefined);
});

test('IPv6 common prefixes match only the same /64 and never expose candidate values',()=>{
 const sampler=new NetworkSampler();
 function sample(remote){
   const report=new Map([
     ['l',{...host('2408:abcd:3::a'),type:'local-candidate'}],
     ['r',host(remote)],['p',{type:'candidate-pair',id:'p',state:'succeeded',nominated:true,
       localCandidateId:'l',remoteCandidateId:'r'}]]);
   return sampler.sample(new Map([['publish',report]]),0);
 }
 assert.equal(sample('2408:abcd:3:0000::b').sharedExit,true);
 assert.equal(sample('2408:abcd:3:1::b').sharedExit,false);
 assert(!JSON.stringify(sampler.server).includes('abcd'));
});
