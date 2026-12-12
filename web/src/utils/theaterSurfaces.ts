import * as THREE from 'three';

type Paint = CanvasRenderingContext2D;

// Local, deterministic light maps. All drawing happens once, outside the render loop.
function paint(width: number, height: number, draw: (ctx: Paint) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d')!);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function ramp(c: Paint, x: number, y: number, dx: number, dy: number, ...colors: string[]) {
  const g = c.createLinearGradient(x, y, x + dx, y + dy);
  colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
  return g;
}

function glow(c: Paint, x: number, y: number, w: number, h: number, color: string) {
  c.save();
  c.translate(x, y);
  c.scale(w, h);
  const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, color);
  g.addColorStop(1, color.slice(0, 7) + '00');
  c.fillStyle = g;
  c.fillRect(-1, -1, 2, 2);
  c.restore();
}

function panel(c: Paint, x: number, y: number, w: number, h: number, r: number, fill: string | CanvasGradient) {
  c.fillStyle = fill;
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fill();
}

function randomSequence() {
  let seed = 71;
  return () => ((seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296);
}

function grain(c: Paint, strength: number) {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 128;
  const ctx = tile.getContext('2d')!;
  const pixels = ctx.createImageData(128, 128);
  const random = randomSequence();
  for (let i = 0; i < pixels.data.length; i += 4) {
    pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = random() * 255;
    pixels.data[i + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  c.save();
  c.fillStyle = c.createPattern(tile, 'repeat')!;
  c.globalCompositeOperation = 'overlay';
  c.globalAlpha = strength;
  c.fillRect(0, 0, c.canvas.width, c.canvas.height);
  c.restore();
}

// The perimeter lighting is continued across adjoining faces, including the rear camera view.
export function wallSurface() {
  return paint(1536, 768, c => {
    c.fillStyle = '#090910';
    c.fillRect(0, 0, 1536, 768);
    for (let bay = 0; bay < 6; bay++) {
      const x = 128 + 256 * bay;
      for (let i = -3; i <= 2; i++) {
        const u = x - 128 + i * 13;
        c.fillStyle = ramp(c, u, 0, 12, 0, '#080912', '#322b32', '#1e1c27', '#10101a');
        c.fillRect(u, 35, 12, 712);
      }
      panel(c, x - 87, 44, 174, 700, 23, ramp(c, x - 87, 0, 174, 0, '#362931', '#17151e', '#181721', '#12121b', '#231e26'));
      panel(c, x - 84, 47, 168, 694, 21, ramp(c, 0, 42, 0, 695, '#2d262e', '#1d1b25', '#171722', '#0e0f19'));
      glow(c, x, 87, 112, 280, '#ce703336');
      glow(c, x, 84, 84, 161, '#ff955a54');
      glow(c, x, 83, 74, 43, '#ffa2609e');
      panel(c, x - 48, 75, 96, 8, 4, '#21131a');
      panel(c, x - 43, 82, 86, 2, 1, '#ffcf97');
    }
    c.fillStyle = ramp(c, 0, 0, 0, 45, '#ffc487', '#924a29', '#362028', '#090911');
    c.fillRect(0, 0, 1536, 45);
    c.fillStyle = ramp(c, 0, 678, 0, 90, '#03040a00', '#07070e');
    c.fillRect(0, 678, 1536, 90);
    grain(c, 0.055);
  });
}

export function hallNumberSurface() {
  return paint(128, 128, c => {
    glow(c, 64, 64, 64, 64, '#ed823231');
    c.textAlign = 'center';
    c.fillStyle = '#ffe7ca';
    c.font = '44px Segoe UI, sans-serif';
    c.fillText('01', 64, 75);
    c.fillRect(45, 91, 38, 2);
  });
}

export function ceilingSurface() {
  return paint(1024, 1024, c => {
    c.fillStyle = '#0c0c14';
    c.fillRect(0, 0, 1024, 1024);
    for (let i = 0; i < 4; i++) {
      c.fillStyle = ramp(c, 0, 0, 0, 88, '#ffda96', '#a45a34aa', '#67332255', '#67332200');
      c.fillRect(0, 0, 1024, 88);
      c.translate(1024, 0);
      c.rotate(Math.PI / 2);
    }
    for (let y = 61; y < 960; y += 230) {
      for (let x = 61; x < 960; x += 306) {
        panel(c, x, y, 286, 211, 18, ramp(c, x, y, 286, 0, '#50352d', '#241a20', '#261c25', '#45302c'));
        panel(c, x + 1, y + 6, 284, 201, 17, ramp(c, x, y, 0, 206, '#211f2b', '#15151e', '#1f1d2a'));
      }
    }
  });
}

export function carpetSurface(tier: boolean) {
  const height = tier ? 224 : 544;
  return paint(1536, height, c => {
    c.fillStyle = ramp(c, 0, 0, 0, height, '#14121b', '#211e29', '#17161f');
    c.fillRect(0, 0, 1536, height);
    if (tier) {
      for (let i = -3; i <= 3; i++) {
        const x = 768 + i * 1.35 * 1536 / 14.8;
        glow(c, x, 114, 99, 111, '#030209fb');
        glow(c, x, 126, 79, 81, '#000005f0');
      }
      for (const x of [220, 1316]) {
        glow(c, x, 109, 96, 211, '#fa853644');
        glow(c, x, 109, 32, 139, '#ff963e86');
        panel(c, x - 2, 27, 4, 167, 2, '#ffcb8c');
      }
      c.fillStyle = ramp(c, 0, 0, 0, 20, '#393543', '#14121b', '#14121b00');
      c.fillRect(0, 0, 1536, 20);
    } else {
      glow(c, 768, 0, 740, 470, '#507ac577');
      c.fillStyle = ramp(c, 0, 0, 0, 123, '#ed8f4cdb', '#ff8c3c42', '#ff8c3c00');
      c.fillRect(0, 0, 1536, 123);
      c.fillStyle = ramp(c, 0, height - 83, 0, 83, '#06060d00', '#06060ddf');
      c.fillRect(0, height - 83, 1536, 83);
    }
    for (const x of [0, 1536]) {
      glow(c, x, height / 2, 210, height, '#04040abd');
    }
    grain(c, 0.29);
  });
}

export function speakerSurface() {
  return paint(128, 224, c => {
    panel(c, 0, 0, 128, 224, 0, '#08090f');
    panel(c, 4, 4, 120, 216, 8, ramp(c, 0, 0, 0, 224, '#27242c', '#13131b'));
    for (const [y, radius] of [[57, 30], [147, 51]]) {
      const g = c.createRadialGradient(64, y, 0, 64, y, radius);
      ['#191622', '#090910', '#373239', '#171721', '#080810', '#342a2b', '#0a090e']
        .forEach((color, i) => g.addColorStop(i / 6, color));
      panel(c, 64 - radius, y - radius, radius * 2, radius * 2, radius, g);
      glow(c, 61, y - 4, 8, 5, '#f8b979a0');
    }
  });
}

export function numberSurface() {
  return paint(7 * 128, 3 * 64, c => {
    for (let i = 0; i < 21; i++) {
      const x = i % 7 * 128, y = Math.floor(i / 7) * 64;
      panel(c, x + 2, y + 3, 124, 61, 14, '#210e0a');
      panel(c, x + 3, y, 122, 58, 13, ramp(c, x, y, 110, 38, '#ecb264', '#8a4e26', '#cb8446'));
      c.textAlign = 'center';
      c.font = 'bold 38px Georgia, serif';
      c.fillStyle = '#321a14';
      c.fillText(String(i + 1).padStart(2, '0'), x + 64, y + 42);
    }
  });
}

export function idleSurface() {
  return paint(1536, 864, c => {
    const random = randomSequence();
    c.fillStyle = '#060a17';
    c.fillRect(0, 0, 1536, 864);
    glow(c, 1000, 372, 610, 583, '#1535647a');
    for (let i = 0; i < 350; i++) {
      c.fillStyle = `rgba(177,212,255,${random() * 0.72})`;
      c.fillRect(random() * 1536, random() * 864, 1.7, 1.7);
    }
    // Project a grid of glyphs onto a tilted sphere. Keep the center quiet for the wordmark.
    c.textAlign = 'center';
    c.font = '10px monospace';
    const glyphs = ' .:;+=*+01';
    for (let j = -66; j <= 66; j++) {
      const lat = j * Math.PI / 134;
      const n = Math.round(153 * Math.cos(lat));
      for (let i = 0; i < n; i++) {
        const lon = (i / n - 0.5) * Math.PI;
        const x = Math.sin(lon) * Math.cos(lat), y = Math.sin(lat);
        const z = Math.cos(lon) * Math.cos(lat);
        const light = 0.26 * x - 0.97 * y - z * 0.9;
        if (light < 0.02) continue;
        const u = 797 + (x * 0.83 - y * 0.558) * 423;
        const v = 446 + (x * 0.558 + y * 0.83) * 423;
        const intensity = Math.min(1, light * (0.55 + random() * 0.9));
        c.fillStyle = `rgba(141,207,255,${intensity})`;
        c.fillText(glyphs[Math.floor(random() * glyphs.length)], u, v);
      }
    }
    c.font = '46px "Segoe UI", sans-serif';
    c.fillStyle = '#e4eeff';
    c.fillText('SyncStage', 768, 449);
  });
}
