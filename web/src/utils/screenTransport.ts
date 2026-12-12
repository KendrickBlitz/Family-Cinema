export const cols = 16, rows = 9;
export const width = 20, height = 12;
export const layers = ['left', 'right', 'back', 'floor', 'ceiling', 'audience', 'border', 'aisle'] as const;
type Layer = typeof layers[number];

// Fixed auditorium, in the same world coordinates as theaterInterior. A probe
// integrates the projected solid angle of every patch of the 9.6 x 5.4 screen.
// No view dependence: the room stays lit even when looking away from the movie.
function probe(layer: Layer, u: number, v: number) {
  const x = (u - .5) * 14.8, y = v * 6.84 - .3, z = u * 15.7 - 9.2;
  switch (layer) {
    case 'left': return [-7.4, y, z, 1, 0, 0];
    case 'right': return [7.4, y, z, -1, 0, 0];
    case 'back': return [x, y, 6.5, 0, 0, -1];
    case 'floor': return [x, -.3, v * 15.7 - 9.2, 0, 1, 0];
    case 'ceiling': return [x, 6.54, v * 15.7 - 9.2, 0, -1, 0];
    // Reference irradiance at head height, modulated by each mesh's normal.
    case 'audience': return [x, .65 + v * 1.5, v * 7 - 3, 0, 0, -1];
    case 'aisle': return [x, -.3 + Math.floor(v*2.999)*.58, v*6.45-2.875, 0, 1, 0];
    // A virtual receiver in front of the screen approximates scattered edge light.
    case 'border': return [x, y, -7.3, 0, 0, -1];
  }
}

// Project a ray from the carpet through the rows of seat backs. Each screen
// patch sees a different silhouette, giving soft, directional occlusion.
function visibility(x: number, y: number, z: number, dx: number, dy: number, dz: number) {
  for (let row=0; row<3; row++) {
    const t = (row*2.15 - 1.444 - z) / dz;
    if (t <= 0 || y + t*dy > row*.58 + .72) continue;
    const hit = x + t*dx;
    const seat = Math.round(hit/1.35);
    if (Math.abs(seat) <= 3 && Math.abs(hit - seat*1.35) < .49) return .08;
  }
  return 1;
}

export function bakeScreenTransfer() {
  const data = new Uint8Array(width * height * layers.length * cols * rows);
  let index = 0;
  for (const layer of layers) {
    for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
      const [x,y,z,nx,ny,nz] = probe(layer, i / (width - 1), j / (height - 1));
      const dz = -8.8 - z;
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const dx = (c + .5) * .6 - 4.8 - x, dy = (r + .5) * .6 + .35 - y;
        const d2 = dx * dx + dy * dy + dz * dz;
        const cosine = Math.max(0, nx * dx + ny * dy + nz * dz);
        const visible = layer === 'aisle' ? visibility(x,y,z,dx,dy,dz) : 1;
        const weight = visible * Math.max(0, -dz) * cosine * .36 / (Math.PI * d2 * d2);
        // Square-root encoding preserves faint contributions on ordinary R8 textures.
        data[index++] = Math.round(255 * Math.sqrt(Math.min(1, weight * 16)));
      }
    }
  }
  return data;
}
