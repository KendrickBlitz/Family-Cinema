import * as THREE from 'three';
import type { danmakuGeometry } from './danmakuPreferences';

type Layout = ReturnType<typeof danmakuGeometry>;
type Line = { text: string; color: string; row: number; x: number; width: number };
export const DM_WIDTH = 1280, DM_HEIGHT = 720;
const STRIP = 256, WIDTH = STRIP + 2, HEIGHT = 96, PAD = 16, SLOTS = 64;
const BYTES = WIDTH * HEIGHT * 4;

// One draw call per page, not per comment. The layer index selects a cached
// strip of outlined text. Only newly occupied layers are uploaded.
function createPage(gain:{value:number}) {
  const pixels = new Uint8Array(BYTES * SLOTS);
  const atlas = new THREE.DataArrayTexture(pixels, WIDTH, HEIGHT, SLOTS);
  atlas.magFilter = atlas.minFilter = THREE.LinearFilter;
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false,
    uniforms: { gain, atlas: { value: atlas }, opacity: { value: 1 } },
    vertexShader: `
      attribute vec3 stripUV;
      varying vec3 coords;
      void main() {
        coords = stripUV;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform highp sampler2DArray atlas;
      uniform float gain;
      uniform float opacity;
      varying vec3 coords;
      void main() {
        vec4 ink = texture(atlas, coords);
        gl_FragColor = vec4(ink.rgb * gain, ink.a * opacity);
      }`,
  });
  const geometry = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(new Float32Array(SLOTS * 12), 3).setUsage(THREE.DynamicDrawUsage);
  const uv = new THREE.BufferAttribute(new Float32Array(SLOTS * 12), 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', position);
  geometry.setAttribute('stripUV', uv);
  const indices = [];
  for (let i = 0; i < SLOTS * 4; i += 4) indices.push(i, i+2, i+1, i+2, i+3, i+1);
  geometry.setIndex(indices);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  const free = Array.from({length:SLOTS},(_,i)=>SLOTS-1-i);
  let count = 0;
  function draw(layer: number, x: number, y: number, width: number, bottom: number) {
    const left = Math.max(0,x), right = Math.min(DM_WIDTH,x+width);
    const top = Math.max(0,y), end = Math.min(bottom,y+HEIGHT);
    if (left >= right || top >= end) return;
    const i = count++ * 4;
    const u = (1+left-x)/WIDTH, v = (top-y)/HEIGHT;
    const u2 = (1+right-x)/WIDTH, v2 = (end-y)/HEIGHT;
    // Unit-width canvas. The stage scales the whole group to the active image.
    const x1 = left/DM_WIDTH - .5, x2 = right/DM_WIDTH - .5;
    const y1 = (DM_HEIGHT*.5-top)/DM_WIDTH, y2 = (DM_HEIGHT*.5-end)/DM_WIDTH;
    position.setXYZ(i,x1,y1,0).setXYZ(i+1,x2,y1,0).setXYZ(i+2,x1,y2,0).setXYZ(i+3,x2,y2,0);
    uv.setXYZ(i,u,v,layer).setXYZ(i+1,u2,v,layer).setXYZ(i+2,u,v2,layer).setXYZ(i+3,u2,v2,layer);
  }
  return {
    mesh, free, draw,
    upload(slot: number, data: Uint8ClampedArray) {
      pixels.set(data,slot*BYTES);
      atlas.addLayerUpdate(slot);
      atlas.needsUpdate = true;
    },
    flush(alpha: number) {
      mesh.visible = count > 0;
      if (count) {
        material.uniforms.opacity.value = alpha;
        geometry.setDrawRange(0,count*6);
        position.needsUpdate = uv.needsUpdate = true;
        count = 0;
      }
    },
    dispose() { geometry.dispose(); material.dispose(); atlas.dispose(); },
  };
}

type Page = ReturnType<typeof createPage>;
type Tile = { page: Page; slot: number; used: number };

export function createDanmakuSurface() {
  const group = new THREE.Group();
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const pen = canvas.getContext('2d', {willReadFrequently: true})!;
  pen.textBaseline = 'top';
  pen.lineJoin = 'round';
  pen.strokeStyle = 'rgba(0,0,0,0.88)';
  const gain={value:1};
  const pages: Page[] = [];
  const cache = new Map<Line, Map<number,Tile>>();
  let generation = 0;
  let font = '';
  function sweep(clear: boolean) {
    for (const [line, tiles] of cache) {
      for (const [key,tile] of tiles) {
        if (!clear && tile.used === generation) continue;
        tile.page.free.push(tile.slot);
        tiles.delete(key);
      }
      if (!tiles.size) cache.delete(line);
    }
  }
  function draw(lines: Line[], layout: Layout) {
    if (!lines.length && !cache.size) return;
    generation++;
    if (font !== layout.font) {
      sweep(true);
      pen.font = font = layout.font;
      pen.lineWidth = layout.stroke;
    }
    for (let i=lines.length-1; i>=0; i--) {
      const line = lines[i];
      const start = line.x-PAD, width = line.width+PAD*2;
      if (start >= DM_WIDTH || start+width <= 0) continue;
      let tiles = cache.get(line);
      if (!tiles) cache.set(line, tiles = new Map());
      const y = layout.top + line.row*layout.step-PAD;
      // A long message occupies only the strips currently crossing the screen.
      for (let k = Math.max(0,Math.floor(-start/STRIP)); k*STRIP < width && start+k*STRIP < DM_WIDTH; k++) {
        let tile = tiles.get(k);
        if (!tile) {
          let page = pages.find(p => p.free.length > 0);
          if (!page) {
            page = createPage(gain);
            pages.push(page);
            group.add(page.mesh);
          }
          const slot = page.free.pop()!;
          tile = {page,slot,used:generation};
          tiles.set(k,tile);
          pen.clearRect(0,0,WIDTH,HEIGHT);
          pen.fillStyle = '#ffffff';
          pen.fillStyle = line.color;
          // One-pixel gutters keep linear filtering continuous across seams.
          const origin = PAD+1-k*STRIP;
          pen.strokeText(line.text,origin,PAD);
          pen.fillText(line.text,origin,PAD);
          page.upload(slot,pen.getImageData(0,0,WIDTH,HEIGHT).data);
        }
        tile.used = generation;
        tile.page.draw(tile.slot,start+k*STRIP,y,Math.min(STRIP,width-k*STRIP),layout.available);
      }
    }
    sweep(false);
    for (const page of pages) page.flush(layout.alpha);
  }
  return { group, pen, draw, gain, dispose() {
    cache.clear();
    for (const page of pages) page.dispose();
    group.clear();
  }};
}
