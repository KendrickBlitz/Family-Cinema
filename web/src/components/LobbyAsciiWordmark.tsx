import { useEffect, useRef, type RefObject } from 'react';

const COLUMNS = 74;
const ROWS = 23;
const LETTERS = '0123456789ABCDEFHJKLMNPRSTUVWXYZabcdefghjkmnprstuvwxyz';
const SYMBOLS = '~!?@#$%&*+-=<>[]{}:;/^_';
const CHARACTERS = LETTERS + SYMBOLS;
const TAU = Math.PI * 2;

type Token = { symbol: string; replaceAt: number };

function randomPart(seed: number) {
  const value = Math.sin(seed * 127.1) * 43758.5453;
  return value - Math.floor(value);
}

function symbolFrom(alphabet: string) {
  return alphabet[Math.floor(Math.random() * alphabet.length)];
}

function symbolAt(token: Token, time: number, looseness: number) {
  if (time >= token.replaceAt) {
    const alphabet = Math.random() < .38 + .27 * looseness ? SYMBOLS : LETTERS;
    token.symbol = symbolFrom(alphabet);
    token.replaceAt = time + .085 + Math.random() * (.48 - .29 * looseness);
  }
  return token.symbol;
}

function makeWordmark() {
  const mask = document.createElement('canvas');
  mask.width = COLUMNS;
  mask.height = ROWS;
  const context = mask.getContext('2d');
  if (!context) return [];

  const text = 'SyncStage';
  context.font = '700 32px "Segoe UI", sans-serif';
  const metrics = context.measureText(text);
  const scaleX = (COLUMNS - 2) / metrics.width;
  const scaleY = (ROWS - 2) / (metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent);
  context.setTransform(scaleX, 0, 0, scaleY, 1, 1 + metrics.actualBoundingBoxAscent * scaleY);
  context.fillText(text, 0, 0);

  const { data } = context.getImageData(0, 0, COLUMNS, ROWS);
  const glyphs = [];
  for (let row = 0; row < ROWS; row++) {
    for (let column = 0; column < COLUMNS; column++) {
      const id = row * COLUMNS + column;
      const coverage = data[id * 4 + 3] / 255;
      if (coverage < .29) continue;
      glyphs.push({
        column: column + .5,
        row: row + .5,
        stillSymbol: CHARACTERS[Math.floor(randomPart(id) * CHARACTERS.length)],
        symbol: symbolFrom(CHARACTERS),
        replaceAt: Math.random() * .6,
        opacity: .34 + .64 * coverage,
        phase: randomPart(id + 32) * TAU,
        drift: .42 + randomPart(id + 72) * 1.25,
        lag: randomPart(id + 216),
      });
    }
  }
  return glyphs;
}

function smoothstep(value: number) {
  const clamped = Math.max(0, Math.min(1, value));
  return clamped * clamped * (3 - 2 * clamped);
}

function makeCycle(glyphs: ReturnType<typeof makeWordmark>) {
  const burstAt = 1.55 + Math.random() * 1.35;
  const burstFor = 1.25 + Math.random() * 1.15;
  const gatherAt = burstAt + burstFor + 1.25 + Math.random() * 1.4;
  const gatherFor = 1.85 + Math.random() * 1.35;
  return {
    burstAt, burstFor, gatherAt, gatherFor,
    duration: gatherAt + gatherFor + .85,
    targets: glyphs.map(() => ({ x: Math.random(), y: Math.random() })),
  };
}

function heartbeat(time: number, lag: number) {
  const phase = (time / .87 + .057 * Math.sin(time * .93) - lag + 1) % 1;
  const first = (phase - .15) / .063;
  const second = (phase - .36) / .096;
  return Math.exp(-first * first) + .61 * Math.exp(-second * second);
}

function wrap(value: number) {
  return value - Math.floor(value);
}

export function LobbyAsciiWordmark({ anchor }: { anchor: RefObject<HTMLDivElement> }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const target = anchor.current;
    const viewport = canvas?.parentElement;
    const context = canvas?.getContext('2d');
    if (!canvas || !target || !viewport || !context) return;
    const glyphs = makeWordmark();
    const dust = Array.from({ length: 146 }, () => ({
      x: Math.random(), y: Math.random(),
      phase: Math.random() * TAU,
      drift: .29 + Math.random() * .78,
      opacity: .055 + Math.random() * .18,
      symbol: symbolFrom(CHARACTERS), replaceAt: Math.random(),
    }));
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let width = 0;
    let height = 0;
    let bounds = target.getBoundingClientRect();
    let visible = true;
    let time = 0;
    let cycleTime = 0;
    let cycle = makeCycle(glyphs);
    let previousFrame = 0;
    let frame = 0;

    function paint() {
      if (!context || !width || !height || !bounds.width) return;
      const still = motion.matches;
      const cell = Math.min(bounds.width * .98 / COLUMNS, 10);
      const centerX = bounds.left + bounds.width / 2;
      const centerY = bounds.top + bounds.height / 2;
      const driftRange = Math.min(width, height) * .077;
      const scatterFloor = height * .96;
      const scatterTop = height * .08;
      const fontSize = Math.max(5, cell * 1.35);
      const loose = smoothstep((cycleTime - cycle.burstAt) / cycle.burstFor)
        * (1 - smoothstep((cycleTime - cycle.gatherAt) / cycle.gatherFor));

      context.clearRect(0, 0, width, height);
      context.fillStyle = '#fafafa';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      if (!still) {
        const pulse = heartbeat(time, .08);
        context.font = '500 ' + Math.max(5, fontSize * .83) + 'px Consolas, monospace';
        for (const token of dust) {
          const x = wrap(token.x + Math.sin(time * .29 + token.phase) * .045 + time * token.drift * .009);
          const y = wrap(token.y + Math.cos(time * .4 * token.drift + token.phase) * .088 + pulse * .008);
          context.globalAlpha = token.opacity * (.62 + loose * .47 + pulse * .36);
          context.fillText(symbolAt(token, time, loose), x * width, y * height);
        }
      }

      context.font = '600 ' + fontSize + 'px Consolas, monospace';
      for (const [index, glyph] of glyphs.entries()) {
        const scatter = still ? 0 : smoothstep((cycleTime - cycle.burstAt - (glyph.lag - .48) * 1.1) / cycle.burstFor)
          * (1 - smoothstep((cycleTime - cycle.gatherAt - (.72 - glyph.lag) * 1.08) / cycle.gatherFor));
        const beat = still ? 0 : heartbeat(time, .055 + glyph.lag * .13);
        const dx = (glyph.column - COLUMNS / 2) * cell;
        const dy = (glyph.row - ROWS / 2) * cell;
        const t = time * glyph.drift + glyph.phase;
        const target = cycle.targets[index];
        const swirl = Math.sin(Math.PI * scatter);
        const pathX = Math.sin(t * .88) * driftRange + Math.cos(t * .44 + target.y * TAU) * driftRange * .59;
        const pathY = Math.cos(t * .64 + target.x * TAU) * driftRange + Math.sin(t * 1.24) * driftRange * .42;
        const jitter = still ? 0 : .65 + beat * 1.28;
        const homeX = centerX + dx * (1 + beat * .073) + Math.sin(t * 1.4) * jitter;
        const homeY = centerY + dy * (1 + beat * .13) + Math.cos(t * 1.17) * jitter;
        const awayX = (.032 + target.x * .938) * width + pathX * (.65 + swirl) + Math.sin(t) * beat * 12;
        const awayY = scatterTop + target.y * (scatterFloor - scatterTop) + pathY * (.65 + swirl) + Math.cos(t) * beat * 10;
        const x = homeX + (awayX - homeX) * scatter;
        const y = homeY + (awayY - homeY) * scatter;
        context.globalAlpha = glyph.opacity * (1 - .39 * scatter) * (.76 + beat * .24);
        context.fillText(still ? glyph.stillSymbol : symbolAt(glyph, time, scatter), x, y);
      }
      context.globalAlpha = 1;
    }

    function measure() {
      if (!canvas || !target || !context) return;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const density = Math.min(window.devicePixelRatio || 1, 1.5);
      const backingWidth = Math.round(width * density);
      const backingHeight = Math.round(height * density);
      if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
        canvas.width = backingWidth;
        canvas.height = backingHeight;
        context.setTransform(density, 0, 0, density, 0, 0);
      }
      bounds = target.getBoundingClientRect();
      paint();
    }

    function animate(now: number) {
      const elapsed = now - previousFrame;
      if (elapsed >= 1000 / 30 - 1) {
        previousFrame = now;
        const step = Math.min(elapsed / 1000, .1);
        time += step;
        cycleTime += step;
        if (cycleTime >= cycle.duration) {
          cycleTime -= cycle.duration;
          cycle = makeCycle(glyphs);
        }
        paint();
      }
      frame = requestAnimationFrame(animate);
    }

    function updatePlayback() {
      cancelAnimationFrame(frame);
      if (motion.matches) {
        time = 0;
        cycleTime = 0;
        for (const token of [...dust, ...glyphs]) token.replaceAt = 0;
        paint();
      } else if (visible && !document.hidden) {
        previousFrame = performance.now();
        frame = requestAnimationFrame(animate);
      }
    }

    const resize = new ResizeObserver(measure);
    resize.observe(canvas);
    resize.observe(target);
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      updatePlayback();
    }, { root: viewport });
    intersection.observe(target);
    viewport.addEventListener('scroll', measure, { passive: true });
    document.addEventListener('visibilitychange', updatePlayback);
    motion.addEventListener('change', updatePlayback);
    measure();
    updatePlayback();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      intersection.disconnect();
      viewport.removeEventListener('scroll', measure);
      document.removeEventListener('visibilitychange', updatePlayback);
      motion.removeEventListener('change', updatePlayback);
    };
  }, [anchor]);

  return <canvas ref={canvasRef} className="lobby-ascii-wordmark" aria-hidden="true" />;
}
