import {test} from 'node:test';
import assert from 'node:assert/strict';
import {calibrationFor,highlightLut,inverse2446,sdrLevels} from '../src/utils/hdrSdrCurve.ts';

test('highlight curves preserve middle gray and increase monotonically',()=>{
  for(const curve of ['bt2446a','spline','smart']){
    const data=highlightLut(curve);
    assert.equal(data.length,1024);
    assert.equal(data[0],0);
    assert.equal(data[184],0);
    assert.equal(data.at(-1),1);
    assert.ok(data.every((v,i)=>!i||data[i-1]<=v));
  }
  assert.equal(inverse2446(0),0);
  assert.ok(Math.abs(inverse2446(.5)-.277806602)<1e-7);
  assert.ok(highlightLut('off').every(v=>!v));
  assert.ok(highlightLut('smart').slice(0,512).every(v=>!v));
  assert.ok(highlightLut('smart')[900]>0);
});

test('uncalibrated output retains the desktop reference white and respects peak headroom',()=>{
  const profile={hdr:true,white:480,peak:507.6};
  const options={curve:'smart',sustained:455.5};
  const result=sdrLevels(profile,options);
  assert.equal(result.white,480);
  assert.equal(result.full,0);
  assert.ok(Math.abs(result.headroom-27.6)<1e-5);
  assert.equal(sdrLevels(profile,{...options,referenceWhite:203}).full,252.5);
  assert.equal(sdrLevels(profile,{...options,strength:0}).headroom,0);
  assert.equal(sdrLevels(profile,{...options,curve:'off'}).headroom,0);
  assert.equal(sdrLevels(profile,{...options,aiGain:NaN}).ai,1);
  assert.equal(sdrLevels({...profile,peak:400},options).headroom,0);
});

test('film calibration preserves black and grey relative to film white, while reserving peaks',()=>{
  const profile=Object.freeze({hdr:true,white:480,peak:507.6});
  const opts={curve:'smart',sustained:455.5,calibrate:true};
  const target=calibrationFor(profile,opts.sustained);
  const lvl=sdrLevels(profile,opts);
  assert.equal(target.white,100);
  assert.equal(target.peak,507.6);
  assert.equal(lvl.white+lvl.headroom,target.peak);
  assert.equal(lvl.white+lvl.full,target.full);
  const linear=x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4;
  assert.equal(lvl.white*linear(0),0);
  assert.ok(Math.abs(lvl.white*linear(24/255)-.913)<.01);
  assert.ok(Math.abs(lvl.white*linear(128/255)-21.586)<.01);
  assert.equal(sdrLevels(profile,{...opts,strength:.5}).white,290);
  for(const off of [{strength:0},{curve:'off'}]){
    const bypass=sdrLevels(profile,{...opts,...off});
    assert.equal(bypass.white,480);
    assert.ok(Math.abs(bypass.white*linear(128/255)-103.61)<.01);
    assert.equal(bypass.headroom,0);
  }
  assert.equal(calibrationFor({...profile,white:203},455.5).white,100);
  assert.equal(sdrLevels({...profile,hdr:false},opts).headroom,0);
});

test('desktop white never brightens a calibrated film and low output limits are respected',()=>{
  for(const paperWhite of [100,140,203]){
    for(const white of [80,100,160,203,240,480,600]){
      const profile={hdr:true,white,peak:507.6};
      const expected=Math.min(white,paperWhite);
      const target=calibrationFor(profile,455.5,paperWhite);
      assert.equal(target.white,expected);
      assert.equal(target.peak,Math.min(507.6,expected*5.2));
      for(const curve of ['smart','bt2446a','spline']){
        const lvl=sdrLevels(profile,{curve,calibrate:true,sustained:455.5,paperWhite});
        assert.equal(lvl.white,expected);
        assert.equal(lvl.white+lvl.full,expected*1.15);
      }
    }
  }
  const profile={hdr:true,white:480,peak:507.6};
  for(const invalid of [-1,0,NaN,Infinity,4096])
    assert.equal(calibrationFor(profile,400,invalid).white,100);
  assert.equal(calibrationFor(profile,100,203).white,85);
  assert.equal(calibrationFor({...profile,peak:220},220,203).white,220*.55);
  assert.equal(calibrationFor({...profile,hdr:false},100,100).white,480);
});

test('calibrated ramps remain monotone and within panel limits for protected and boosted pixels',()=>{
  for(const [white,peak,sustained] of [[80,1400,600],[480,507.6,455.5],[600,220,65],
      [203,400,NaN],[240,600,0],[320,320,180],[203,4000,5000]]){
    const profile={hdr:true,white,peak};
    for(const curve of ['smart','bt2446a','spline']){
      const lv=sdrLevels(profile,{curve,sustained,calibrate:true});
      const lut=highlightLut(curve);
      assert.ok(lv.full<=lv.headroom);
      // Upper envelope for each mask case: subtitle, full field, small highlight.
      for(const extra of [0,lv.full,lv.headroom]){
        const ramp=i=>lv.white*i/1023+extra*lut[i];
        assert.equal(ramp(0),0);
        for(let i=1;i<1024;i++)assert.ok(ramp(i)>ramp(i-1));
        assert.ok(ramp(1023)<=peak+.001);
        if(sustained>0&&extra<=lv.full)assert.ok(ramp(1023)<=sustained+.001);
      }
    }
  }
});
