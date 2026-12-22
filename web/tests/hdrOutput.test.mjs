import test from 'node:test';
import assert from 'node:assert/strict';
import {HdrTrace} from '../src/utils/hdrTrace.ts';
import {desktopHdrHint,readPaperWhite,readHdrMode,hdrKind,outputFor} from '../src/utils/hdrOutput.ts';

const panel={active:true,white:480,peak:507.6,bits:10};
test('HDR needs both desktop and compositor confirmation',()=>{
  assert.equal(outputFor('auto',panel,true).hdr,true);
  assert.equal(outputFor('auto',panel,false).hdr,false);
  for(const patch of [{active:false},{white:null},{white:0},{peak:0},{peak:Infinity},{white:NaN}]){
    assert.equal(outputFor('auto',{...panel,...patch},true).hdr,false);
  }
  assert.equal(outputFor('auto',null,true).hdr,false);
});
test('viewer preference cannot change the other output or the source',()=>{
  const hdr=outputFor('auto',panel,true);
  assert.deepEqual(outputFor('sdr',panel,true),{hdr:false,white:203,peak:203});
  assert.equal(outputFor('system',panel,true).hdr,false);
  assert.deepEqual(hdr,{hdr:true,white:480,peak:507.6});
  assert.equal(readHdrMode('force'),'auto');
});
test('10-bit or wide gamut alone is not HDR',()=>{
  for(const name of ['pq','smpte2084'])assert.equal(hdrKind(name),'PQ');
  for(const name of ['hlg','arib-std-b67'])assert.equal(hdrKind(name),'HLG');
  for(const name of [undefined,null,'bt709','bt2020','srgb'])assert.equal(hdrKind(name),null);
});

test('paper white cannot inherit a desktop value or an invalid preference',()=>{
  for(const v of [100,140,203])assert.equal(readPaperWhite(v),v);
  for(const v of [null,undefined,'203',0,480,Infinity,NaN])assert.equal(readPaperWhite(v),100);
});
test('viewer diagnostics expose color tags, never source or display identifiers',()=>{
  const trace=new HdrTrace();
  trace.input='video';
  trace.frame({format:'NV12',colorSpace:{fullRange:false,primaries:'bt709',matrix:'bt709',transfer:'private-path'}});
  trace.film=100;
  assert.match(trace.report(),/NV12 · 有限范围/);
  assert.match(trace.report(),/bt709 \/ 未知 \/ bt709/);
  assert.match(trace.report(),/影片白 100 nit/);
  assert.doesNotMatch(trace.report(),/private-path/);
  trace.clear();
  assert.equal(trace.report(),'');
});

test('film brightness is scoped to the selected display and survives a restart',async()=>{
  const {fileURLToPath}=await import('node:url');
  const {build}=await import('esbuild');
  const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL('../src/hooks/useHdr.ts',import.meta.url))],
    bundle:true,format:'esm',write:false,define:{'process.env.NODE_ENV':'"production"'}});
  const url='data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64');
  const store=new Map();
  const original=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>store.get(key)??null,setItem:(key,v)=>store.set(key,v),removeItem:key=>store.delete(key)}});
  try{
    const a=await import(url+'#first');
    a.selectDisplay('A');a.savePaperWhite(140);
    a.selectDisplay('B');assert.equal(a.getPaperWhite(),100);
    a.savePaperWhite(203);a.selectDisplay('A');assert.equal(a.getPaperWhite(),140);
    const b=await import(url+'#second');
    b.selectDisplay('B');assert.equal(b.getPaperWhite(),203);
    b.selectDisplay('A');assert.equal(b.getPaperWhite(),140);
    b.saveEnhancement('smart');
    b.selectDisplay('stable','A',120);
    assert.equal(b.getPaperWhite(),140);
    assert.equal(b.getEnhancement(),'smart');
    b.savePaperWhite(0);
    assert.equal(b.getPaperWhite(),120);
    b.adjustPicture(-1);
    b.confirmPicture('gray');
    b.selectDisplay('other');
    assert.equal(b.visualCheck(),'pending');
    assert.equal(b.getEnhancement(),'off');
    assert.equal(b.pictureTrim(),0);
    const c=await import(url+'#third');
    c.selectDisplay('stable','B',110);
    assert.equal(c.getPaperWhite(),110);
    assert.equal(c.pictureTrim(),-1);
    assert.equal(c.visualCheck(),'gray');
    c.confirmPicture('pending');
    c.adjustPicture(1);
    assert.equal(c.visualCheck(),'good');
    assert.equal(c.pictureTrim(),1);
  }finally{
    if(original)Object.defineProperty(globalThis,'localStorage',original);
    else delete globalThis.localStorage;
  }
});

test('distinguish a suspect Windows profile from high SDR white without altering output',()=>{
  assert.match(desktopHdrHint(panel),/480 nit/);
  const profile=Object.freeze({...panel,white:184,peak:10000,sustained:10000});
  assert.match(desktopHdrHint(profile),/10,000/);
  assert.equal(desktopHdrHint({...profile,active:false}),'');
  assert.equal(desktopHdrHint({...panel,white:184}),'');
  assert.equal(desktopHdrHint(null),'');
});
