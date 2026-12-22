import test from 'node:test';
import assert from 'node:assert/strict';
import {desktopHdrHint,displayCalibration,outputFor,roomExposureFor} from '../src/utils/hdrOutput.ts';
import {calibrationFor,sdrLevels} from '../src/utils/hdrSdrCurve.ts';

// Recorded capabilities only. The display was never photometrically measured.
const edid=Object.freeze({peak:507.62,sustained:455.52,minimum:0,pq:true,hlg:false,displayId:true});
const icc=Object.freeze({peak:500,sustained:500,minimum:0});
const panel=Object.freeze({active:true,white:480,bits:10,peak:500,sustained:500,
  windowsHdr:true,hdrSupported:true,panelHdr:null,edid,icc,
  ddc:{supported:true,mccs:'2.1'},signal:{format:'RGB',range:'full',bits:10}});
const fallback={hdr:false,white:203,peak:203};
const output=d=>outputFor('auto',d,true);

test('the measured inactive WCG desktop stays SDR even after delayed signal data arrives',()=>{
  const inactive={...panel,active:false,windowsHdr:false,white:80,peak:507.636,sustained:455.523};
  const initial={...inactive,ddc:null,signal:null};
  assert.deepEqual(output(initial),fallback);
  assert.deepEqual(output(inactive),fallback);
  assert.deepEqual(displayCalibration(inactive),displayCalibration(initial));
  assert.equal(displayCalibration(inactive).autoWhite,100);
  assert.equal(roomExposureFor(inactive),1);
});

test('ANT272ZQE calibration limits field brightness separately and retains the compositor reference',()=>{
  const info=displayCalibration(panel);
  assert.deepEqual(info,{source:'icc',peak:500,sustained:455.52,suspect:false,autoWhite:100});
  assert.deepEqual(output(panel),{hdr:true,white:480,peak:500,sustained:455.52});
  assert.equal(roomExposureFor(panel),1/6);
  const target=calibrationFor(output(panel),panel.sustained,info.autoWhite);
  assert.equal(target.white,100);
  assert.equal(target.peak,500);
  assert.ok(Math.abs(target.full-115)<1e-6);
  assert.match(desktopHdrHint(panel),/480 nit/);
});

test('matching Windows and ICC PQ ceilings are not independent evidence of 10,000 nit hardware',()=>{
  for (const peak of [10000,2000,220]){
    const d={...panel,peak,sustained:peak,icc:{peak,sustained:peak,minimum:0}};
    const info=displayCalibration(d);
    assert.equal(info.suspect,true);
    assert.equal(info.source,'edid');
    assert.equal(info.peak,edid.peak);
    assert.equal(output(d).peak,edid.peak);
    assert.equal(output(d).sustained,edid.sustained);
    assert.match(desktopHdrHint(d),/508 nit/);
    if(peak===10000){
      const unknown={...d,edid:null};
      assert.deepEqual(output(unknown),fallback);
      assert.match(desktopHdrHint(unknown),/SDR/);
    }
  }
});

test('explicit negative evidence disables expansion, unknown DDC status never confirms or blocks output',()=>{
  assert.equal(output(panel).hdr,true);
  for (const flag of ['active','windowsHdr','hdrSupported','panelHdr']){
    assert.deepEqual(output({...panel,[flag]:false}),fallback);
  }
  assert.deepEqual(outputFor('auto',{...panel,panelHdr:true},false),fallback);
  assert.deepEqual(outputFor('sdr',{...panel,panelHdr:true},true),fallback);
  assert.equal(roomExposureFor({...panel,panelHdr:false}),1/6);
  assert.equal(roomExposureFor({...panel,windowsHdr:false}),1);
  assert.equal(output({...panel,white:null}).hdr,false);
});

test('the automatic target moves smoothly with validated capacity and does not override manual choices',()=>{
  for (const [peak,sustained,expected] of [[400,320,100],[520,400,100],[760,380,110],
      [1000,220,110],[1000,330,120],[2000,140,100],[4000,600,120],[4000,undefined,100]]){
    const d={active:true,white:480,peak,sustained,bits:10};
    assert.equal(displayCalibration(d).autoWhite,expected);
    for(const target of [expected,100,140,203]){
      const actual=sdrLevels(output(d),{curve:'smart',calibrate:true,paperWhite:target});
      assert.equal(actual.white,Math.min(target,(sustained??peak)*.85,peak*.55));
      assert.ok(actual.white+actual.headroom<=peak+.001);
      assert.ok(actual.white+actual.full<=(sustained??peak)+.001);
    }
  }
});

test('corrected limits survive a stale raw full-field reading in both CPU and shader parameters',()=>{
  const d={...panel,white:80,edid:{...edid,sustained:90}};
  const info=displayCalibration(d);
  assert.equal(info.suspect,true);
  assert.equal(info.sustained,90);
  const profile=output(d);
  assert.equal(calibrationFor(profile,500,203).white,76.5);
  for(const calibrate of [false,true]){
    const levels=sdrLevels(profile,{curve:'smart',calibrate,sustained:500,paperWhite:203});
    assert.ok(levels.white+levels.full<=90);
  }
});

test('invalid or missing telemetry does not invent a panel brightness',()=>{
  assert.equal(displayCalibration(null).source,'none');
  assert.equal(displayCalibration({...panel,edid:null,peak:0}).source,'icc');
  assert.equal(displayCalibration({...panel,edid:null,icc:null}).source,'dxgi');
  for(const peak of [undefined,null,NaN,Infinity,-Infinity,'400',0,100,10000]){
    const broken={peak,sustained:peak,minimum:null};
    const d={...panel,...broken,edid:broken,icc:broken};
    assert.deepEqual(output(d),fallback);
    assert.equal(displayCalibration(d).autoWhite,100);
  }
});
