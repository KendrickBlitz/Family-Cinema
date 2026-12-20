import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera, Vector3 } from 'three';
import { getSeatPosition3D } from '../src/types.ts';
import { cinemaDistances, cinemaHeights, frameCinema, frameSeat, seatEye } from '../src/utils/cinemaView.ts';
import { screenFrame, frameRatio, broadcastHeight } from '../src/utils/screenTransport.ts';

test('all seats keep the taller aperture in frame, including the nearest top corner',()=>{
  assert.ok(Math.abs(frameRatio-1.6)<1e-8);
  assert.ok(Math.abs(broadcastHeight-5.94)<1e-8);
  for(let id=1;id<=21;id++)for(const aspect of [.7,4/3,16/10,16/9,21/9,32/9]){
    const [x,y,z]=getSeatPosition3D(id);
    const eye=new Vector3(x,y+seatEye.height,z+seatEye.depth);
    const {fov,shift}=frameSeat(eye.x,eye.y,eye.z,aspect,screenFrame);
    const camera=new PerspectiveCamera(fov,aspect,.1,60);
    camera.position.copy(eye);
    camera.lookAt(0,eye.y,screenFrame.z);
    camera.setViewOffset(aspect,1,0,-shift,aspect,1);
    camera.updateMatrixWorld();
    for(const side of [-.5,.5])for(const level of [-.5,.5]){
      const p=new Vector3(side*screenFrame.width,screenFrame.y+level*screenFrame.height,screenFrame.z).project(camera);
      assert.ok(Math.abs(p.x)<.94 && Math.abs(p.y)<.94,'seat '+id+' aspect '+aspect);
    }
  }
});

test('immersive framing preserves all four picture edges for every distance and elevation', () => {
  for (const aspect of [0.45, 1, 4/3, 16/9, 2522/1283, 32/9]) {
    for (const source of [9/16, 4/3, 1.43, frameRatio, 16/9, 1.90, 2.39]) {
      const w = Math.min(screenFrame.width, screenFrame.height * source);
      const h = w / source;
      for (const height of cinemaHeights) {
        let previous = 0;
        for (const distance of cinemaDistances) {
          const frame = frameCinema({ height, distance }, w, h, aspect);
          const visible = 2 * frame.distance * Math.tan(frame.fov * Math.PI / 360);
          assert(w < visible * aspect);
          assert(h + 2 * Math.abs(frame.rise) < visible);
          const fraction = Math.max(w / (visible * aspect), h / visible);
          assert(fraction > previous);
          if (distance === '标准') assert(Math.abs(fraction - 0.86) < 1e-6);
          if (height === '居中') assert.equal(frame.rise, 0);
          previous = fraction;
        }
      }
    }
  }
});
