import {test} from 'node:test';
import assert from 'node:assert/strict';
import {panelPosition} from '../src/utils/panelPosition.ts';

const desktop={width:360,height:660,viewportWidth:1200,viewportHeight:810};
test('expanding to the left keeps the conversation list anchored when there is space',()=>{
  const position=panelPosition(desktop);
  assert.deepEqual(position,{right:24,top:74});
  assert.deepEqual(panelPosition({...desktop,width:872},position),position);
  const moved={right:120,top:86};
  assert.deepEqual(panelPosition({...desktop,width:872},moved),moved);
});

test('release snaps near edges, drag and keyboard moves retain fine positioning',()=>{
  const near={right:28,top:122};
  assert.deepEqual(panelPosition(desktop,near),near);
  assert.deepEqual(panelPosition(desktop,near,true),{right:12,top:138});
  assert.deepEqual(panelPosition(desktop,{right:820,top:24},true),{right:828,top:12});
  const middle={right:184,top:60};
  assert.deepEqual(panelPosition(desktop,middle,true),middle);
});

test('resize, zoom, short windows and pointer jumps keep the handle and close action reachable',()=>{
  for(const [viewportWidth,viewportHeight] of [[320,420],[375,510],[820,550],[930,680],[1600,900]]){
    for(const width of [Math.min(360,viewportWidth-24),Math.min(872,viewportWidth-24)]){
      const height=Math.min(660,viewportHeight-24);
      const bounds={width,height,viewportWidth,viewportHeight};
      for(const preferred of [undefined,{right:9000,top:5000},{right:-50,top:-80}]){
        const {top,right}=panelPosition(bounds,preferred);
        assert.ok(top>=12&&top+height<=viewportHeight-12);
        assert.ok(right>=12&&right+width<=viewportWidth-12);
      }
    }
  }
});
