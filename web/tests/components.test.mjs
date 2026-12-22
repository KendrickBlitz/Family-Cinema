import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EnginePolicy,ReceiverSR,suggestRtx,hasRtxOpportunity,invalidateEngines} from '../src/utils/receiverSR.ts';

const inventory={rtx:null,gaming:null,rtxAdapter:true,rtxPack:{version:'v2',available:true,downloaded:false,installed:false}};
const sample={fps:60,bitsPerPixel:.045};
function run({adapter=true,nvidia=true,load=25,fit=1.5,source=sample,duration=5000}={}){
  const p=new EnginePolicy(),info={...inventory,rtxAdapter:adapter};
  for(let i=0;i<duration*.06;i++)p.choose(i*1000/60,'smart',1,1280,720,fit,source,info,{nvidia,load},i);
  return suggestRtx(info,p.recommend,false,'');
}
test('RTX on the active renderer, stable low bitrate enlarged video only',()=>{
  assert.ok(run());
  for(const config of [
    {adapter:false,nvidia:false}, // AMD / Intel
    {adapter:false,nvidia:true}, // GTX or hybrid with iGPU renderer
    {adapter:null},{load:null},{load:92},{load:50},{fit:1},{duration:1800},
    {source:{fps:0,bitsPerPixel:.04}},{source:{fps:60,bitsPerPixel:.22}}
  ])assert.equal(run(config),false,JSON.stringify(config));
});
test('no unsolicited offer during sharing, after dismissal, without a published asset or with a bundled version',()=>{
  assert.equal(suggestRtx(inventory,true,true,''),false);
  assert.equal(suggestRtx(inventory,true,false,'v2'),false);
  assert.equal(suggestRtx(inventory,true,false,'v1'),true);
  for(const patch of [{available:false},{installed:true},{bundled:true},{damaged:true}])
    assert.equal(suggestRtx({...inventory,rtxPack:{...inventory.rtxPack,...patch}},true,false,''),false);
});
test('installed RTX stays idle when the renderer and worker adapters do not match',()=>{
  const p=new EnginePolicy();
  for(let i=0;i<420;i++){
    const chosen=p.choose(i*1000/60,'smart',1,1280,720,1.5,sample,
      {...inventory,rtxAdapter:false,rtx:{verified:true}},{nvidia:true,load:15},i);
    assert.equal(chosen,undefined);
  }
});
test('fresh inventory after install and uninstall without reopening a room',async()=>{
  let state=inventory,reads=0;
  global.window={syncstageDesktop:{openRtxVideo(){},viewerGpu:async()=>({nvidia:true,load:30}),videoEngines:async()=>{reads++;return state}}};
  try{
    const p=new ReceiverSR();
    let engine;
    for(let i=0;i<1100;i++){
      if(i===360){state={...inventory,rtx:{verified:true}};invalidateEngines()}
      if(i===720){state=inventory;invalidateEngines()}
      const now=i*1000/60;
      engine=p.choose(now,'smart',1,1280,720,1920,1080,sample,i);
      if(i===345)assert.ok(hasRtxOpportunity(now));
      if(i===710)assert.equal(engine,'rtx');
      if(i>=720)assert.equal(engine,undefined);
      await new Promise(resolve=>setImmediate(resolve));
    }
    assert.equal(reads,3);
  }finally{delete global.window}
});
