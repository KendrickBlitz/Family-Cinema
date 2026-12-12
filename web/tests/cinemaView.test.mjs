import assert from 'node:assert/strict';
import test from 'node:test';
import { cinemaDistances, cinemaHeights, frameCinema } from '../src/utils/cinemaView.ts';

test('immersive framing preserves all four picture edges for every distance and elevation', () => {
  for (const aspect of [0.45, 1, 4/3, 16/9, 2522/1283, 32/9]) {
    for (const source of [9/16, 4/3, 16/9, 2.39]) {
      const w = Math.min(9.6, 5.4 * source);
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
