import test from 'node:test';
import assert from 'node:assert/strict';
import {readShareDefaults,shareDefaults} from '../src/utils/shareDefaults.ts';

function environment(t,storage,windows=true){
  for(const [key,value] of Object.entries({
    window:{syncstageDesktop:{windowsDisplayCapture:windows}},localStorage:storage,
  })){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else delete globalThis[key]});
  }
}

test('only ordinary picture choices can be saved, even with untrusted storage',t=>{
  environment(t,null);
  assert.deepEqual(shareDefaults(),{
    resolution:'1080p',fps:60,maxBitrateKbps:8000,contentHint:'motion',videoCodec:'auto',
  });
  for(const codec of ['low-uplink','avc-relay','constructor','toString','__proto__',['av1']]){
    assert.deepEqual(readShareDefaults({
      resolution:'4k',fps:'30',maxBitrateKbps:500000,contentHint:'invalid',videoCodec:codec,
      sourceId:'window:1',audioMode:'system',lowUplink:true,h264Relay:true,transform:{},
    },codec),shareDefaults());
  }
  for(const codec of ['auto','h264','h265','av1','vp9']){
    assert.equal(readShareDefaults(null,codec).videoCodec,codec);
  }
  assert.equal(readShareDefaults({videoCodec:'av1'},'h264').videoCodec,'av1');
});

test('legacy codec survives damaged settings, changes persist and never mutate a current capture',async t=>{
  const entries=new Map([['syncstage_share_codec','av1'],['syncstage_share_defaults_v1','{bad']]);
  environment(t,{getItem:k=>entries.get(k),setItem:(k,v)=>entries.set(k,v)});
  const store=await import('../src/utils/shareDefaults.ts?first-open');
  const active=store.getShareDefaults();
  assert.equal(active.videoCodec,'av1');
  let calls=0;
  const off=store.subscribeShareDefaults(()=>calls++);
  store.saveShareDefaults({fps:30,resolution:'1440p',contentHint:'detail'});
  store.saveShareDefaults({maxBitrateKbps:12000,videoCodec:'h265',h264Relay:true,sourceId:'picked:1'});
  off();
  assert.equal(calls,2);
  assert.deepEqual(active,{...shareDefaults(),videoCodec:'av1'});
  const next=await import('../src/utils/shareDefaults.ts?room-open');
  assert.deepEqual(next.getShareDefaults(),{
    resolution:'1440p',fps:30,maxBitrateKbps:12000,contentHint:'detail',videoCodec:'h265',
  });
  next.saveShareDefaults(shareDefaults());
  assert.deepEqual((await import('../src/utils/shareDefaults.ts?after-reset')).getShareDefaults(),shareDefaults());
});

test('browser default remains H.264 and blocked storage does not break session settings',async t=>{
  environment(t,{getItem(){throw Error('blocked')},setItem(){throw Error('blocked')}},false);
  const store=await import('../src/utils/shareDefaults.ts?no-storage');
  assert.equal(store.getShareDefaults().videoCodec,'h264');
  store.saveShareDefaults({resolution:'720p',fps:15});
  assert.deepEqual(store.getShareDefaults(),{...shareDefaults(),resolution:'720p',fps:15});
});
