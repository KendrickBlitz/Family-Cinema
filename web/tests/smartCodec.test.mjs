import test from 'node:test';
import assert from 'node:assert/strict';
import {CodecHandover,chooseSmart,encodeTimes,validTimings,validWatch,UploadWindow} from '../src/utils/smartCodec.ts';

const fast={available:true,decodeMs:1};
const viewers={h264:fast,h265:{...fast,decodeMs:1.4},av1:{...fast,decodeMs:1.8}};
const encoders={h264:1.4,h265:1.9,av1:2.1};
const input={fps:60,height:1080,limit:12e6,motion:true,local:false,preferQuality:false,
  viewers,encoders,budget:4e6,estimate:()=>({copies:1,viaServer:false})};
const pick=changes=>chooseSmart({...input,...changes})?.codec;

test('measured common ability beats encoder names and codec ordering',()=>{
  assert.deepEqual(encodeTimes({h264:'hw',hevc:'chip',encodeMs:{av1:3,hevc:NaN}}),{});
  assert.deepEqual(encodeTimes({hevc:'chip',encodeMs:{hevc:2}}),{h265:2});
  assert.equal(pick({}),'av1');
  assert.equal(pick({encoders:{h264:1.4,h265:1.9}}),'h265');
  assert.equal(pick({encoders:{h264:1.4}}),'h264');
  assert.equal(pick({encoders:{}}),undefined);
  assert.equal(pick({viewers:{...viewers,av1:{available:false}}}),'h265');
});
test('slow encoder, decoder, or repeated hardware overload removes the AV1 preference',()=>{
  assert.equal(pick({encoders:{...encoders,av1:14}}),'h265');
  assert.equal(pick({viewers:{...viewers,av1:{...fast,decodeMs:15}}}),'h265');
  assert.equal(pick({viewers:{...viewers,av1:{...fast,overloaded:true}}}),'h265');
  assert.equal(pick({viewers:{...viewers,av1:{...fast,decodeMs:-1,available:false}}}),'h265');
});
test('fast LAN, low bandwidth, routing copies and loss influence the same automatic choice',()=>{
  assert.equal(pick({local:true}),'h264');
  assert.equal(pick({budget:18e6}),'h264');
  assert.equal(pick({budget:18e6,estimate:()=>({copies:4,viaServer:true})}),'av1');
  assert.equal(pick({budget:18e6,preferQuality:true}),'av1');
  assert.equal(pick({budget:18e6,loss:6}),'av1');
  assert.equal(pick({budget:18e6,rtt:240}),'av1');
});
test('upload estimate drops immediately, grows cautiously and expires on path change or missing samples',()=>{
  const w=new UploadWindow();
  assert.equal(w.sample(0,16,'A'),16);
  assert.equal(w.sample(2000,3,'A'),3);
  assert.equal(w.sample(4000,21,'A'),4);
  assert.equal(w.sample(6000,NaN,'A'),4);
  assert.equal(w.sample(11000,undefined,'A'),undefined);
  assert.equal(w.sample(13000,16,'A'),16);
  assert.equal(w.sample(13500,undefined,'B'),undefined);
});
test('capability and watch packets reject invalid timing and frame data',()=>{
  assert.equal(validTimings([1,2,-1,0,1,4]),true);
  for(const t of [[1],[-2,1,1,1,1,1],[1,0,2,Infinity,1,1]])assert.equal(validTimings(t),false);
  const stats={received:60,decoded:60,screen:58,decodeMs:1.2,queue:1};
  assert.ok(validWatch(stats));
  for(const v of [null,'59',NaN,Infinity,-2,2000])assert.equal(validWatch({...stats,screen:v}),false);
});

test('live policy filters one-off changes and enforces a dwell after the IDR',()=>{
 const h=new CodecHandover();
 const tight=chooseSmart(input,'h264'),fast=chooseSmart({...input,local:true},'av1');
 assert.equal(tight.codec,'av1');
 assert.equal(fast.codec,'h264');
 assert.equal(h.consider(1000,'h264',tight),undefined);
 assert.equal(h.consider(2000,'h264',tight,true),undefined);
 for(const t of [3000,4000])assert.equal(h.consider(t,'h264',tight),undefined);
 assert.equal(h.consider(5000,'h264',tight),'av1');
 assert.equal(h.consider(6000,'h264',tight),undefined);
 h.committed(6100);
 for(let t=7000;t<17000;t+=1000)assert.equal(h.consider(t,'av1',fast),undefined);
 assert.equal(h.consider(17000,'av1',fast),'h264');
});
test('a rejected switch stays on the old configuration without repeated warmups',()=>{
 const h=new CodecHandover(),p=chooseSmart(input,'h264');
 const requests=[];
 for(let t=1000;t<40000;t+=1000)if(h.consider(t,'h264',p))requests.push(t);
 assert.deepEqual(requests,[3000,39000]);
});
test('no switching on close scores, missing feedback or intermittent samples',()=>{
 const h=new CodecHandover(),p=chooseSmart(input,'h264');
 for(let i=1;i<=30;i++)assert.equal(h.consider(1000*i,'h264',i%3?{...p,gain:.1}:p),undefined);
 for(let i=1;i<=5;i++)assert.equal(h.consider(30000+3000*i,'h264',p),undefined);
});
