import assert from 'node:assert/strict';
import test from 'node:test';
import { defaults, parsePreferences, danmakuGeometry, densities } from '../src/utils/danmakuPreferences.ts';
import { availableLanes, takeLane, reflowComments } from '../src/utils/danmakuLayout.ts';

test('display preferences validate each field independently', () => {
  assert.deepEqual(parsePreferences('{'), defaults);
  assert.deepEqual(parsePreferences('{"speed":0,"opacity":10,"area":-4,"size":999,"density":"unknown"}'),
    { ...defaults, speed: 0, opacity: 10 });
});

test('all rows fit the selected height, including large fonts on a 20% strip', () => {
  for (const density of densities) for (const low of [true, false]) {
    for (let size = 50; size <= 175; size += 5) for (let area = 20; area <= 100; area += 20) {
      const g = danmakuGeometry({ ...defaults, area, size, density }, 720, low);
      assert(g.rows >= 1 && g.rows <= 20);
      assert(g.top + (g.rows - 1) * g.step + Math.round(34 * size / 100) + g.stroke / 2 <= g.available);
    }
  }
});

test('overlap requires explicit selection and resizing restores separation', () => {
  const items = [{ row: 6, x: 1020, width: 400 }, { row: 2, x: 1200, width: 220 }];
  const lanes = new Float32Array(20);
  availableLanes(lanes, [items[0]], true);
  assert.equal(takeLane(lanes.subarray(6), 1280, 1, 24), 0);
  availableLanes(lanes, [items[0]]);
  assert.equal(takeLane(lanes.subarray(6), 1280, 1, 24), -1);
  reflowComments(lanes, items, 1, 72, false);
  assert(items.every(item => item.row === 0));
  assert(items[1].x >= items[0].x + items[0].width + 72);
});
