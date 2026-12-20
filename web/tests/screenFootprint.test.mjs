import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Object3D } from 'three';
import { screenFrame, broadcastHeight } from '../src/utils/screenTransport.ts';
import { ScreenFootprint } from '../src/utils/screenFootprint.ts';

function scene() {
  const camera = new PerspectiveCamera(56,16/9,.1,60);
  const screen = new Object3D();
  const area = new ScreenFootprint(screenFrame);
  const show = (now=0, u=1,v=1,width=1920,height=1080) =>
    area.update(camera,screen,1920,1080,width,height,u,v,now);
  screen.position.set(0,screenFrame.y,screenFrame.z);
  screen.scale.y=broadcastHeight/screenFrame.height;
  camera.position.set(0,1.44,.43);
  camera.lookAt(screen.position);
  return {camera,screen,area,show};
}

test('projection is measured in drawing-buffer pixels at the current seat',()=>{
  const {area,show}=scene();
  assert.equal(show(),true);
  assert.ok(area.projectedWidth>1120 && area.projectedWidth<1170);
  assert.ok(area.projectedHeight>610 && area.projectedHeight<650);
  assert.ok(area.width<1200 && area.height<680);
});

test('crop and letterboxing affect the visible source area, not the room size',()=>{
  const {area,show,screen}=scene();
  show();
  const initial=area.width;
  screen.scale.set(.5,.5*broadcastHeight/screenFrame.height,1);
  show(1);show(400);
  assert.ok(Math.abs(area.width*2-initial)<=60);
  show(410,.5,.5);show(800,.5,.5);
  assert.equal(area.width,initial);
});

test('movement is debounced, repeated slight changes never churn render targets',()=>{
  const {area,camera,screen,show}=scene();
  show();
  const initial=area.width;
  camera.position.set(0,screenFrame.y,-3.25);
  camera.lookAt(screen.position);
  show(2);show(290);
  assert.equal(area.width,initial);
  show(330);
  assert.ok(area.width>1700);
  const focus=area.width;
  for(let i=0;i<100;i++) {
    camera.position.z=-3.25+Math.sin(i)*.06;
    show(340+i*18);
    assert.equal(area.width,focus);
  }
  show(3000,1,1,960,540);
  assert.equal(area.width,960);
  show(3400,1,1,960,540);
  assert.ok(area.width>1600 && area.width<=1920);
});

test('offscreen and behind-camera views skip enhancement and expire; a new view recovers',()=>{
  const {area,camera,screen,show}=scene();
  show();
  camera.lookAt(0,1.44,5);
  assert.equal(show(10),false);
  assert.equal(area.expired(250),false);
  assert.equal(area.expired(670),true);
  camera.lookAt(screen.position);
  assert.ok(show(680));
  assert.equal(area.expired(1000),false);
  camera.position.x=20;
  assert.equal(show(1100),false);
  area.reset();
  assert.equal(area.width,0);
  assert.equal(area.expired(2000),false);
});
