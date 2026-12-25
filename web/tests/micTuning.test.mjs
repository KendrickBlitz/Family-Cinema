import test from 'node:test';
import assert from 'node:assert/strict';
import {dbToGain,formatDb,gainDb,gateThreshold,initialTuning,parseDevices,parseTuning,
  recommendMic,updateVoicePreferences} from '../src/utils/micTuning.ts';
import {createVoicePlayback} from '../src/utils/voicePlayback.ts';

test('preserve linear gain from older clients, separate digital silence from -24 dB',()=>{
  for(const gain of [0,.05,.5,1,1.55,2])assert.equal(parseTuning({gain}).gain,gain);
  assert.deepEqual(parseTuning({gain:NaN,autoGain:1,sensitivity:'off'}),initialTuning);
  assert.equal(dbToGain(0),1);
  assert.equal(dbToGain(-24.5),0);
  assert.ok(dbToGain(-24)>.06);
  assert.equal(gainDb(2),6);
  assert.equal(formatDb(gainDb(0)),'静音');
  assert.equal(formatDb(gainDb(Infinity)),'+18 dB');
  for(let db=-24;db<=18;db+=.5)assert.equal(gainDb(dbToGain(db)),db);
});

test('switching microphones restores a local bounded profile, with explicit reset',()=>{
  const base={input:'',devices:[],...initialTuning,output:'headphones',mode:'ptt'};
  const saved={...base,gain:2,autoGain:false,sensitivity:-38};
  const usb=updateVoicePreferences(saved,{input:'usb'});
  assert.equal(usb.gain,1);
  assert.equal(usb.autoGain,null);
  const next=updateVoicePreferences({...usb,gain:.5},{input:''});
  assert.equal(next.gain,2);
  assert.equal(next.autoGain,false);
  assert.equal(next.sensitivity,-38);
  assert.equal(next.mode,'ptt');
  assert.equal(updateVoicePreferences(next,{input:'usb'}).gain,.5);
  assert.deepEqual(updateVoicePreferences(usb,base),base);
  let prefs=base;
  for(let i=0;i<40;i++)prefs=updateVoicePreferences(prefs,{input:String(i)});
  assert.equal(prefs.devices.length,16);
  assert.deepEqual(parseDevices([null,3,{id:1}]),[]);
  assert.equal(parseDevices([{id:'usb',gain:-15}])[0].gain,0);
});

const samples=(rms,peak=rms+5)=>Array.from({length:20},()=>({rms,peak}));
test('calibration reserves headroom and keeps detection independent of manual gain',()=>{
  const result=recommendMic(samples(-61),samples(-32),samples(-20,-10));
  assert.equal(result.db,6);
  assert.ok(result.sensitivity>-61&&result.sensitivity<-32);
  assert.equal(gateThreshold(-52,result.sensitivity),result.sensitivity);
  assert.equal(gateThreshold(-90,null),-56);
  assert.equal(gateThreshold(-30,null),-25);
  assert.equal(recommendMic(samples(-85),samples(-51),samples(-36)).db,18);
  assert.equal(recommendMic(samples(-61),samples(-16),samples(-9,-1)).db,-4);
});

test('refuse to apply unreliable calibration for lost focus, noise, silence or input clipping',()=>{
  for(const group of [
    [[],samples(-22),samples(-14)],
    [samples(-27),samples(-22),samples(-14)],
    [samples(-90),samples(-90),samples(-90)],
    [samples(-60),samples(-32),samples(-10,0)],
    [samples(-60),samples(-32),samples(-58)],
  ])assert.ok(recommendMic(...group).error);
});

test('switches spatial depth without duplicating the playback path',()=>{
  const output={},connections=new Set();
  const node=()=>({gain:{},positionX:{},positionY:{},positionZ:{},connect(x){connections.add([this,x])},
    disconnect(x){for(const p of connections)if(p[0]===this&&(!x||x===p[1]))connections.delete(p)}});
  let pan;
  const pipe=createVoicePlayback({createGain:node,createPanner(){return pan=node()}},output);
  for(let i=0;i<8;i++){
    pipe.update(2,[1,0,3]);
    assert.equal(pan.rolloffFactor,.75);
    pipe.update(1,[1,0,3],i/8);
    assert.equal(pan.rolloffFactor,i/8);
    assert.equal(connections.size,2);
    assert.equal([...connections].filter(p=>p[1]===output).length,1);
    pipe.update(.8);
    assert.equal(connections.size,1);
  }
  pipe.disconnect();
  assert.equal(connections.size,0);
});
