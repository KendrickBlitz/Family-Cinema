import test from 'node:test';
import assert from 'node:assert/strict';
import {screenStartAnswer,withTurnScreenStart} from '../src/utils/turnScreenRecovery.ts';

function m(id,dir,offer){
  return ['m=video 9 UDP/TLS/RTP/SAVPF '+(offer?'102 ':'')+'108 109 110','a=mid:'+id,'a='+dir,
    ...(offer?['a=rtpmap:102 H264/90000','a=fmtp:102 packetization-mode=1;x-google-start-bitrate=5400']:[]),
    'a=rtpmap:108 H264/90000','a=fmtp:108 packetization-mode=1;profile-level-id=42e01f',
    'a=rtpmap:109 rtx/90000','a=fmtp:109 apt=108','a=rtpmap:110 VP9/90000','a=fmtp:110 profile-id=0',''
  ].join('\r\n');
}
const audio='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fmtp:111 stereo=1\r\n';
const offer=audio+m(1,'recvonly',true)+m(2,'sendonly',true);
const sdp=audio+m(1,'sendonly',false)+m(2,'recvonly',false);
const answer={type:'answer',sdp};
const cap=6_000_000;

test('seed the H264 profile actually negotiated across BUNDLE without editing any other bytes',()=>{
  const modified=screenStartAnswer(offer,sdp,cap);
  assert.equal(modified.replaceAll(';x-google-start-bitrate=1500',''),sdp);
  assert.equal(modified.match(/a=fmtp:108 .+start-bitrate=1500/g).length,2);
  assert.equal(screenStartAnswer(offer,modified,cap),undefined);
  assert.equal(screenStartAnswer(offer,sdp,2e6),undefined);
  assert.equal(screenStartAnswer(offer.replaceAll('5400','900'),sdp,cap).includes('bitrate=900'),true);
  for (const invalid of [audio,sdp.replace('a=mid:2','a=mid:9'),sdp.replace('a=recvonly','a=inactive'),
    sdp.replaceAll('SAVPF 108','SAVPF 110'),sdp.replaceAll('H264','VP9')])
    assert.equal(screenStartAnswer(offer,invalid,cap),undefined);
  assert.equal(screenStartAnswer(offer.replaceAll('sendonly','recvonly'),sdp,cap),undefined);
});

function fixture({local={},pair={},voice=true,video=false,loss=0,reject=false}={}){
  const stats=new Map([
    ['transport',{selectedCandidatePairId:'pair'}],
    ['pair',{state:'succeeded',localCandidateId:'local',availableOutgoingBitrate:300000,currentRoundTripTime:.015,...pair}],
    ['local',{candidateType:'relay',relayProtocol:'tls',url:'turns:media.local:443?transport=tcp',...local}],
    ['remote',{fractionLost:loss}],
    ['audio',{type:'outbound-rtp',kind:'audio',packetsSent:voice?35:0,transportId:'transport',remoteId:'remote'}],
    ['video',{type:'outbound-rtp',kind:'video',packetsSent:video?50:0}],
  ]);
  const track={},seen=[];
  const manager={publisher:{getStats:async()=>stats,getSenders:()=>[{track}],latestOfferId:4,
    getSignallingState:()=>'have-local-offer',getLocalDescription:()=>({sdp:offer})},
    async setPublisherAnswer(sd,n){
      assert.equal(this,manager);
      seen.push(sd);
      if(reject && sd.sdp!==sdp)throw Error('unsupported');
      return true;
    }};
  const original=manager.setPublisherAnswer;
  const run=(work=()=>manager.setPublisherAnswer(answer,4))=>withTurnScreenStart(manager,track,cap,async()=>{
    await Promise.resolve();return work();
  });
  return {seen,manager,original,run};
}
test('scope to one answer of the current sender, and restore SDK on error or rejection',async()=>{
  const {manager,original,seen,run}=fixture();
  await run(async()=>{
    await manager.setPublisherAnswer(answer,3);
    await manager.setPublisherAnswer(answer,4);
    await manager.setPublisherAnswer(answer,4);
  });
  assert.deepEqual(seen.map(s=>s.sdp!==sdp),[false,true,false]);
  assert.equal(manager.setPublisherAnswer,original);
  const fallback=fixture({reject:true});
  assert.equal(await fallback.run(),true);
  assert.deepEqual(fallback.seen.map(s=>s.sdp!==sdp),[true,false]);
  await assert.rejects(run(async()=>{throw Error('capture stopped')}));
  assert.equal(manager.setPublisherAnswer,original);
});
test('unavailable or late stats and a different track do not delay or alter the answer',async()=>{
  for(const override of [
    {getStats:()=>{throw Error('retired')}},
    {getStats:()=>Promise.reject(Error('closed'))},
    {getStats:()=>new Promise(()=>{})},
    {getSenders:()=>[{track:{}}]},
    {getLocalDescription:()=>undefined},
  ]){
    const f=fixture();
    Object.assign(f.manager.publisher,override);
    assert.equal(await f.run(),true);
    assert.deepEqual(f.seen,[answer]);
    assert.equal(f.manager.setPublisherAnswer,f.original);
  }
});

test('do not retry an already accepted or superseded answer after a later SDK error',async()=>{
  const f=fixture({reject:true});
  f.manager.publisher.getSignallingState=()=>'stable';
  await assert.rejects(f.run(),/unsupported/);
  assert.equal(f.seen.length,1);
  assert.equal(f.manager.setPublisherAnswer,f.original);
});

test('preserve normal paths, no active mic, high RTT or loss, existing video and healthy estimates',async()=>{
  for(const config of [{local:{candidateType:'host'}},{local:{relayProtocol:'udp'}},
    {local:{url:'turns:media.local:5349'}},{pair:{state:'failed'}},{pair:{currentRoundTripTime:.3}},
    {pair:{availableOutgoingBitrate:4e6}},{voice:false},{loss:.1},{video:true}]){
    const f=fixture(config);
    await f.run();
    assert.deepEqual(f.seen,[answer]);
  }
});
