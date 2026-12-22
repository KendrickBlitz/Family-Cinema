import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {hdrSamples} from '../src/utils/hdrSamples.ts';
import {samples} from '../src/utils/decoderSamples.ts';
import {offerExtension,profile,routeFor,sequenceDepth} from '../src/utils/videoProfiles.ts';
const resolver=registerHooks({resolve(name,context,next){
  return next(['./hdrSamples','./videoProfiles'].includes(name)?name+'.ts':name,context);
}});
const {checkEquipment,refreshDisplay,cinemaBusy,readEquipment}=await import('../src/utils/hdrCapabilities.ts');
resolver.deregister();

test('AV1 and HEVC profile detection distinguishes Main 10, SDR and short packets',()=>{
  for(const [codec,i] of [['av1',2],['h265',1]]){
    const data=Buffer.from(hdrSamples[codec],'base64');
    assert.equal(sequenceDepth(codec,data),10);
    assert.equal(sequenceDepth(codec,data.subarray(0,6)),0);
    for(const j of [i,i+3])assert.equal(sequenceDepth(codec,Buffer.from(samples[j],'base64')),8);
    assert.equal(sequenceDepth(codec,new Uint8Array(8192)),0);
    assert.notEqual(profile(codec,1280,720,true),profile(codec,1280,720,false));
  }
});
test('only offer a missing extension when both playback probes fail',()=>{
  assert.equal(offerExtension({registered:false,native:false,web:'none',independent:true}),false);
  for(const registered of [true,false,null])for(const native of [true,false])
    for(const web of ['none','web','software'])
      assert.equal(offerExtension({registered,native,web}),registered===false&&!native&&web==='none');
});
test('extension changes invalidate the cache, software AV1 stays available and playback defers probes',async()=>{
  const store=new Map();
  let attempts=0,registered=false,device='A';
  globalThis.localStorage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)};
  globalThis.document={hidden:false};
  globalThis.window={setTimeout,dispatchEvent(){},syncstageDesktop:{
    videoIdle:()=>true,viewerDisplay:async()=>({gpu:'A',device,active:false,bits:10,white:80}),
    videoExtensions:async()=>({h265:registered,av1:false}),
    probeHardwareCodecs:async()=>{attempts++;return {...hdrSamples,gpu:'A'}}
  }};
  globalThis.VideoDecoder=class {
    static async isConfigSupported(c){return {supported:c.codec.startsWith('av01')&&c.hardwareAcceleration==='prefer-software'}}
    constructor({output}){this.output=output}
    configure(){} decode(){} close(){}
    async flush(){this.output({displayWidth:1280,displayHeight:720,colorSpace:{transfer:'pq',primaries:'bt2020'},close(){}})}
  };
  globalThis.EncodedVideoChunk=class {};
  await checkEquipment();
  assert.equal(attempts,1);
  assert.equal(routeFor('av1').web,'software');
  assert.equal(offerExtension(routeFor('h265')),true);
  await checkEquipment();
  assert.equal(attempts,1);
  registered=true;
  await checkEquipment();
  assert.equal(attempts,2);
  assert.equal(offerExtension(routeFor('h265')),false);
  cinemaBusy(true);
  await checkEquipment(true);
  assert.equal(readEquipment().phase,'pending');
  assert.equal(attempts,2);
  device='B';
  await refreshDisplay();
  assert.equal(routeFor('av1'),undefined);
  cinemaBusy(false);
  await checkEquipment();
  assert.equal(attempts,3);
  assert.equal(readEquipment().phase,'ready');
});
