import test from 'node:test';
import assert from 'node:assert/strict';
import {TurnScreenRecovery} from '../src/utils/turnScreenRecovery.ts';

function scenario(max=6_000_000) {
  const changes=[];
  let encoding={maxBitrate:max,scaleResolutionDownBy:1,active:true,maxFramerate:60};
  const sender={
    track:{enabled:true,readyState:'live'},
    getParameters:()=>({encodings:[{...encoding}],degradationPreference:'maintain-resolution'}),
    setParameters:async p=>{
      assert.equal(p.encodings[0].maxBitrate,max);
      assert.equal(p.encodings[0].maxFramerate,60);
      assert.equal(p.degradationPreference,'maintain-resolution');
      changes.push(p.encodings[0].scaleResolutionDownBy);
      encoding=p.encodings[0];
    }
  };
  const observer=new TurnScreenRecovery(max);
  let input=0,encoded=0,time=0;
  function tick({source=58,fps=3,target=300000,reason='bandwidth',local={},ssrc=1,seconds=2,
                 state='succeeded',active=true,srcReport={},skip=false,video={},bwe=6_000_000}={}){
    time+=seconds*1000;
    input+=seconds*source;
    encoded+=seconds*fps;
    encoding.active=active;
    const reports=new Map([
      ['transport',{selectedCandidatePairId:skip?'missing':'pair'}],
      ['pair',{state,availableOutgoingBitrate:bwe,localCandidateId:'local'}],
      ['local',{candidateType:'relay',protocol:'udp',relayProtocol:'tls',url:'turns:media.example:443?transport=tcp',...local}],
      ['source',{frames:input,framesPerSecond:source,...srcReport}]
    ]);
    return observer.observe(sender,reports,{transportId:'transport',mediaSourceId:'source',ssrc,
      timestamp:time,framesEncoded:encoded,targetBitrate:target,qualityLimitationReason:reason,...video});
  }
  return {changes,tick,sender,observer};
}

test('interval packet delay, not cumulative delay or RTT, drives sustained pressure only',async()=>{
  const {tick,changes,observer}=scenario();
  const press={fps:30,target:1_800_000};
  const video=n=>({totalPacketSendDelay:15*n,packetsSent:100*n,bytesSent:250000*n});
  await tick({...press,video:video(1)});
  await tick({...press,video:video(2)});
  assert.deepEqual(changes,[]);
  assert.deepEqual(observer.telemetry,{bweBps:6_000_000,sendDelayMs:150,targetBps:1_800_000,encodedBps:1_000_000});
  await tick({...press,video:video(3)});
  assert.deepEqual(changes,[2]);
  await tick({...good,video:video(4)});
  await tick({...good,video:video(5)});
  assert.deepEqual(changes,[2]);
  await tick({...good,video:{...video(6),totalPacketSendDelay:75.1}});
  await tick({...good,video:{...video(7),totalPacketSendDelay:75.2}});
  assert.deepEqual(changes,[2,1]);
});

test('no divide by zero, stale data or queue action after a reset or a switch to UDP',async()=>{
  const {tick,observer,changes}=scenario();
  const video={packetsSent:10,bytesSent:500,totalPacketSendDelay:10};
  await tick({...good,video});
  await tick({...good,video});
  assert.equal(observer.telemetry.sendDelayMs,undefined);
  await tick({...good,video:{packetsSent:2,bytesSent:2,totalPacketSendDelay:1}});
  assert.equal(observer.telemetry.encodedBps,undefined);
  assert.equal(observer.telemetry.sendDelayMs,undefined);
  await tick({...good,local:{relayProtocol:'udp'}});
  assert.equal(observer.telemetry,undefined);
  assert.deepEqual(changes,[]);
});

test('cold start can react within one second, without scaling up during an overload',async()=>{
  const {tick,changes}=scenario();
  await tick({seconds:1,source:35});
  assert.deepEqual(changes,[3]);
  await tick({seconds:1,source:58,fps:0,reason:'cpu'});
  assert.deepEqual(changes,[3]);
});

const good={target:5_000_000,fps:57,reason:'none'};
test('recover from a severely starved first report and require two healthy samples to restore',async()=>{
  const {tick,changes}=scenario();
  await tick();
  await tick(good);
  await tick();
  await tick(good);
  assert.deepEqual(changes,[3]);
  await tick(good);
  await tick(good);
  assert.deepEqual(changes,[3,1]);
});

test('source advances but encoder freezes, recover in stages while respecting lower configured ceiling',async()=>{
  const {tick,changes}=scenario(1_500_000);
  await tick(good);
  await tick({fps:0,target:0,reason:'none'});
  await tick({...good,target:1_000_000});
  await tick({...good,target:1_000_000});
  await tick({...good,target:1_300_000});
  await tick({...good,target:1_300_000});
  assert.deepEqual(changes,[3,2,1]);
});

test('use the last step only after continued severe starvation, then restore in stages',async()=>{
  const {tick,changes}=scenario();
  await tick({target:190000});
  await tick({target:190000,fps:14});
  assert.deepEqual(changes,[3]);
  await tick({target:190000,fps:5});
  await tick({target:190000,fps:6});
  for(const target of [510000,1000000,5000000]){
    await tick({...good,target});await tick({...good,target});
  }
  assert.deepEqual(changes,[3,4,3,2,1]);
});

test('no change on unselected or non-TLS paths, slow or still input, CPU limits, paused tracks or healthy video',async()=>{
  for(const sample of [good,{local:{candidateType:'host'}},{local:{relayProtocol:'udp'}},
    {local:{url:'turns:media.example:5349'}},{local:{url:undefined}},
    {state:'failed'},{skip:true},{reason:'cpu',fps:0},{source:0,fps:0},{source:5},
    {target:5_000_000,fps:0},{active:false},{srcReport:{frames:undefined}}]){
    const {tick,changes}=scenario();
    await tick(sample);await tick(sample);await tick(sample);
    assert.deepEqual(changes,[]);
  }
  const {tick,changes,sender}=scenario();
  sender.track.enabled=false;
  await tick();await tick();
  assert.deepEqual(changes,[]);
});

test('moderate congestion, return to UDP and external settings ownership',async()=>{
  const {tick,changes,sender}=scenario();
  await tick(good);await tick({target:800000,fps:11});
  await tick({local:{relayProtocol:'udp'}});
  assert.deepEqual(changes,[2,1]);
  sender.getParameters=()=>({encodings:[{scaleResolutionDownBy:1.5}]});
  await tick();await tick();
  assert.deepEqual(changes,[2,1]);
});

test('reset on counter discontinuity, avoid simulcast writes and tolerate a retired sender',async()=>{
  const {tick,changes,sender}=scenario();
  await tick(good);await tick({seconds:10});await tick({ssrc:2});
  assert.deepEqual(changes,[]);
  const read=sender.getParameters;
  sender.getParameters=()=>({encodings:[{},{}]});
  await tick({ssrc:2});
  assert.deepEqual(changes,[]);
  sender.getParameters=read;
  let attempts=0;
  sender.setParameters=async()=>{attempts++;throw Error('no longer active')};
  await tick({ssrc:2});await tick({ssrc:2});
  assert.equal(attempts,1);
});
