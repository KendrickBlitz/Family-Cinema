// Run after installing web dependencies. No GPU or SDK required.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const {buildSync}=createRequire(new URL('../web/package.json',import.meta.url))('esbuild');
const path=fileURLToPath(new URL('../web/src/utils/hdrRtx.ts',import.meta.url));
const code=buildSync({entryPoints:[path],bundle:true,write:false,format:'esm'}).outputFiles[0].contents;
const {RtxHdrPass,hasRtxHdr}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));

const width=320, height=180, pixels=width*height;
let opens=0, closes=0, submitted=0, blocked=false;
const source={
  colorSpace:{primaries:'bt709',transfer:'bt709',matrix:'bt709',fullRange:false},
  displayWidth:width,displayHeight:height,visibleRect:{width,height},
  clone(){return {async copyTo(dst){assert.equal(dst.length,pixels*4);dst[1]=123},close(){}}}
};
globalThis.window={};
assert.equal(await hasRtxHdr(),false);
window.syncstageDesktop={
  videoEngines:async()=>({'rtx-hdr':{verified:true}}),
  openRtxVideo(size,engine,texture,peak){
    opens++;
    assert.deepEqual(size.slice(0,2),[width,height]);
    const [,,x,y]=size;
    assert.ok(x===width&&y===height || x===480&&y===270);
    assert.equal(engine,'rtx-hdr');
    assert.equal(texture,false);
    assert.ok(peak===508||peak===2000);
    const buf=new ArrayBuffer(pixels*4+x*y*8);
    return {
      ready:blocked?new Promise(()=>{}):Promise.resolve(buf),
      async frame(level){
        submitted++;
        assert.equal(level,1);
        assert.equal(new Uint8Array(buf)[1],123);
        new Uint16Array(buf,pixels*4)[0]=0x3c00;
      },
      close(){closes++}
    };
  }
};
assert.equal(await hasRtxHdr(),true);
const pass=new RtxHdrPass();
await assert.rejects(pass.process(source,399),/Unsupported/);
await assert.rejects(pass.process({...source,colorSpace:{transfer:'pq'}},500),/Unsupported/);
await assert.rejects(pass.process({...source,colorSpace:{}},500),/Unsupported/);
assert.equal(opens,0);
const frame=await pass.process(source,507.6);
assert.equal(frame[0],0x3c00);
assert.equal(frame.length,pixels*4);
assert.equal(await pass.process(source,508),frame);
assert.equal(opens,1);
assert.equal(submitted,2);
blocked=true;
const pending=pass.process(source,4000);
await assert.rejects(pass.process(source,508),/busy/);
pass.close();
blocked=false;
const retry=pass.process(source,508);
await assert.rejects(pending,/interrupted/);
assert.equal((await retry)[0],0x3c00);
pass.close();
assert.equal(opens,3);
assert.equal(closes,3);
await assert.rejects(pass.process(source,508,[200,100]),/Invalid video target/);
const joint=await pass.process(source,508,[480,270]);
assert.equal(joint.length,480*270*4);
assert.equal(joint[0],0x3c00);
pass.close();
console.log('TrueHDR mock bridge passed');
