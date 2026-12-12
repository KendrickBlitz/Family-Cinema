// All comments travel at the same speed. Check actual geometry instead of
// wall time so a slow frame or a suspended window cannot cause collisions.
type Comment = { row: number; x: number; width: number };

// In overlap mode long messages can share a lane but never start in the
// same spot in a burst. Short comments still stay legible.
const occupied = (item: Comment, overlap: boolean) => item.x + (overlap ? Math.min(item.width, 110) : item.width);

export function availableLanes(tails: Float32Array, active: Comment[], overlap = false) {
  tails.fill(0);
  for (const item of active) tails[item.row] = Math.max(tails[item.row], occupied(item, overlap));
  return tails;
}

export function takeLane(tails: Float32Array, width: number, rows: number, gap = 72) {
  for (let row = 0; row < rows; row++) {
    if (tails[row] <= width - gap) {
      tails[row] = Infinity;
      return row;
    }
  }
  return -1;
}

// Reflow only on geometry changes. Keep moving comments on screen if space
// permits and queue overflow behind the shortest lane without losing text.
export function reflowComments(tails: Float32Array, active: Comment[], rows: number, gap: number, overlap: boolean) {
  tails.fill(-Infinity);
  active.sort((a, b) => a.x - b.x);
  for (const item of active) {
    let row = Math.min(rows - 1, item.row);
    if (tails[row] + gap > item.x) {
      for (let i = 0; i < rows; i++) if (tails[i] < tails[row]) row = i;
    }
    item.row = row;
    item.x = Math.max(item.x, tails[row] + gap);
    tails[row] = occupied(item, overlap);
  }
}
