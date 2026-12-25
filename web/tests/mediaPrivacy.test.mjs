import test from 'node:test';
import assert from 'node:assert/strict';
import {applyScreenSound,localEncryptionReady,mediaPolicy,captureRisk,isStopShareKey} from '../src/utils/mediaPrivacy.ts';

test('display and whole-system audio require confirmation independently; shortcut is exact',()=>{
  assert(!captureRisk('window','window'));
  assert(captureRisk('screen','none').includes('显示器'));
  assert(captureRisk('window','system_no_self').includes('通话'));
  assert(captureRisk('picked','none'));
  const key={code:'F9',ctrlKey:true,shiftKey:true};
  assert(isStopShareKey(key));
  for(const patch of [{code:'F8'},{ctrlKey:false},{shiftKey:false},{altKey:true},{metaKey:true}]){
    assert(!isStopShareKey({...key,...patch}));
  }
});

test('only an optional room without a key can use transport encryption alone',()=>{
  for(const supported of [true,false]){
    assert.equal(mediaPolicy(false,'',supported),'transport');
    assert.equal(mediaPolicy(true,'',supported),'missing');
    for(const required of [false,true]){
      assert.equal(mediaPolicy(required,'fixture',supported),supported?'encrypted':'unsupported');
    }
  }
});

test('recovery requires local encryption, worker acknowledgement and all publications',()=>{
  const tracks=new Map();
  const localParticipant={isE2EEEnabled:true,trackPublications:tracks};
  const room={isE2EEEnabled:false,localParticipant};
  assert(!localEncryptionReady(room));
  room.isE2EEEnabled=true;
  assert(localEncryptionReady(room));
  for(const id of ['mic','video','audio'])tracks.set(id,{isEncrypted:true});
  assert(localEncryptionReady(room));
  for(const track of tracks.values()){
    track.isEncrypted=false;
    assert(!localEncryptionReady(room));
    track.isEncrypted=true;
  }
  localParticipant.isE2EEEnabled=false;
  assert(!localEncryptionReady(room));
});

test('mute cancels pending gain ramps immediately and survives volume changes and reconnect',()=>{
  const calls=[];
  const gain={cancelScheduledValues:t=>calls.push(['cancel',t]),setValueAtTime:v=>calls.push(['cut',v]),
    setTargetAtTime:v=>calls.push(['ramp',v])};
  const track={enabled:true};
  for(const [volume,muted,ready] of [[1,true,true],[1.5,true,true],[1,false,false],[1,true,true],[0,false,true]]){
    calls.length=0;
    applyScreenSound(track,gain,4,volume,muted,ready);
    assert(!track.enabled);
    assert.deepEqual(calls,[['cancel',4],['cut',0]]);
  }
  applyScreenSound(track,gain,5,.8,false,true);
  assert(track.enabled);
  assert.deepEqual(calls.at(-1),['ramp',.8]);
});
