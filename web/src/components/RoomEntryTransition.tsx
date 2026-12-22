import { useEffect, useRef, useSyncExternalStore } from 'react';
import { hdrTransition } from '../utils/hdrManager';
import './RoomEntryTransition.css';
import {lobbyFlights} from '../utils/lobbyLight';

export type RoomEntryPhase =
  | 'idle'
  | 'exiting'
  | 'falling'
  | 'blackout'
  | 'waking'
  | 'ui_reveal';

export interface EmblemSnapshot {
  text: string;
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  fontSize: number;
  lineHeight: number;
  rotationRad: number;
  scale: number;
  color: string;
  opacity: number;
}

export interface WordmarkRect {
  left: number;
  top: number;
  width: number;
  height: number;
  themed?: boolean;
  emblems?: EmblemSnapshot[];
}

interface RoomEntryTransitionProps {
  phase: RoomEntryPhase;
  animationEnabled?: boolean;
  wordmarkRect: WordmarkRect | null;
  wakeProgressRef: React.MutableRefObject<number>;
  onPhaseChange: (next: RoomEntryPhase) => void;
  onMountTheater: () => void;
  onAudioGain: (gain: number) => void;
  onComplete: () => void;
}

const COLUMNS = 74;
const ROWS = 23;
const ATLAS_CHARS = '.:+*=#%@0123456789ABCDEFHJKLMNPRSTUVWXYZ~!?$&<>[]{}';
const ATLAS_CELL = 40;
const MAX_GLYPHS = 460;

interface DiveGlyph {
  baseX: number;
  baseY: number;
  scatterX: number;
  scatterY: number;
  x0: number;
  y0: number;
  z: number;
  vz: number;
  vx: number;
  vy: number;
  diveReady: boolean;
  charIdx: number;
  alpha: number;
  size: number;
  swapAt: number;
  prevX: number;
  prevY: number;
  hasPrev: boolean;
}

/**
 * Pre-renders all ASCII glyphs into a single offscreen sprite strip ONCE before the animation starts.
 * Drawing via `drawImage` avoids 100% of per-frame `ctx.font` string parsing and text rasterization.
 */
function createGlyphAtlas(color: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_CHARS.length * ATLAS_CELL;
  canvas.height = ATLAS_CELL;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.font = '700 28px "Cascadia Mono", Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  for (let i = 0; i < ATLAS_CHARS.length; i++) {
    ctx.fillText(ATLAS_CHARS[i], i * ATLAS_CELL + ATLAS_CELL * 0.5, ATLAS_CELL * 0.5);
  }
  return canvas;
}

function charToAtlasIndex(ch: string): number {
  const idx = ATLAS_CHARS.indexOf(ch);
  return idx >= 0 ? idx : Math.floor(Math.random() * ATLAS_CHARS.length);
}

function buildEmblemGlyphs(emblems: EmblemSnapshot[], vw: number, vh: number): { glyphs: DiveGlyph[]; color: string } {
  const raw: Array<{ px: number; py: number; cx: number; cy: number; ch: string; opacity: number; size: number }> = [];
  let primaryColor = '#22212a';

  for (const em of emblems) {
    primaryColor = em.color || primaryColor;
    const lines = em.text.split('\n');
    const rowCount = lines.length;
    const colCount = Math.max(1, ...lines.map((l) => l.length));
    const charW = em.fontSize * 0.6;
    const totalW = colCount * charW;
    const totalH = rowCount * em.lineHeight;
    const cos = Math.cos(em.rotationRad);
    const sin = Math.sin(em.rotationRad);

    for (let r = 0; r < rowCount; r++) {
      const line = lines[r];
      for (let c = 0; c < line.length; c++) {
        const ch = line[c];
        if (ch === ' ' || ch === '\r') continue;
        const lx = ((c + 0.5) * charW - totalW * 0.5) * em.scale;
        const ly = ((r + 0.5) * em.lineHeight - totalH * 0.5) * em.scale;
        const px = em.centerX + lx * cos - ly * sin;
        const py = em.centerY + lx * sin + ly * cos;
        if (px < -100 || px > vw + 100 || py < -100 || py > vh + 100) continue;
        raw.push({
          px,
          py,
          cx: em.centerX,
          cy: em.centerY,
          ch,
          opacity: em.opacity,
          size: Math.max(9, em.fontSize * em.scale),
        });
      }
    }
  }

  // Uniformly cap glyph count to keep every frame locked at 60–120 FPS while preserving the full silhouette.
  const step = raw.length > MAX_GLYPHS ? raw.length / MAX_GLYPHS : 1;
  const glyphs: DiveGlyph[] = [];
  for (let i = 0; i < raw.length; i += step) {
    const item = raw[Math.floor(i)];
    const angle = Math.atan2(item.py - item.cy, item.px - item.cx) + (Math.random() - 0.5) * 1.4;
    const dist = 36 + Math.random() * 140;
    glyphs.push({
      baseX: item.px,
      baseY: item.py,
      scatterX: Math.cos(angle) * dist,
      scatterY: Math.sin(angle) * dist,
      x0: 0,
      y0: 0,
      z: 0.82 + Math.random() * 0.48,
      vz: 0.8 + Math.random() * 0.62,
      vx: (Math.random() - 0.5) * 48,
      vy: -(95 + Math.random() * 155),
      diveReady: false,
      charIdx: charToAtlasIndex(item.ch),
      alpha: item.opacity,
      size: item.size,
      swapAt: 0.08 + Math.random() * 0.18,
      prevX: item.px,
      prevY: item.py,
      hasPrev: false,
    });
  }
  return { glyphs, color: primaryColor };
}

function buildWordmarkGlyphs(rect: WordmarkRect | null, vw: number, vh: number): { glyphs: DiveGlyph[]; color: string } {
  const mask = document.createElement('canvas');
  mask.width = COLUMNS;
  mask.height = ROWS;
  const ctx = mask.getContext('2d');
  if (!ctx) return { glyphs: [], color: '#f2f4f8' };

  const text = 'SyncStage';
  ctx.font = '700 32px "Segoe UI", sans-serif';
  const metrics = ctx.measureText(text);
  const scaleX = (COLUMNS - 2) / metrics.width;
  const scaleY = (ROWS - 2) / (metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent);
  ctx.setTransform(scaleX, 0, 0, scaleY, 1, 1 + metrics.actualBoundingBoxAscent * scaleY);
  ctx.fillText(text, 0, 0);

  const box = rect && rect.width > 40 && rect.height > 20
    ? rect
    : { left: vw * 0.24, top: vh * 0.34, width: vw * 0.52, height: vh * 0.24 };
  const cx = box.left + box.width * 0.5;
  const cy = box.top + box.height * 0.5;
  const { data } = ctx.getImageData(0, 0, COLUMNS, ROWS);
  const raw: Array<{ px: number; py: number; cov: number }> = [];

  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLUMNS; col++) {
      const idx = row * COLUMNS + col;
      const cov = data[idx * 4 + 3] / 255;
      if (cov < 0.29) continue;
      raw.push({
        px: box.left + ((col + 0.5) / COLUMNS) * box.width,
        py: box.top + ((row + 0.5) / ROWS) * box.height,
        cov,
      });
    }
  }

  const step = raw.length > MAX_GLYPHS ? raw.length / MAX_GLYPHS : 1;
  const glyphs: DiveGlyph[] = [];
  for (let i = 0; i < raw.length; i += step) {
    const item = raw[Math.floor(i)];
    const angle = Math.atan2(item.py - cy, item.px - cx) + (Math.random() - 0.5) * 1.5;
    const dist = 32 + Math.random() * 125;
    glyphs.push({
      baseX: item.px,
      baseY: item.py,
      scatterX: Math.cos(angle) * dist,
      scatterY: Math.sin(angle) * dist,
      x0: 0,
      y0: 0,
      z: 0.85 + Math.random() * 0.45,
      vz: 0.78 + Math.random() * 0.58,
      vx: (Math.random() - 0.5) * 44,
      vy: -(90 + Math.random() * 145),
      diveReady: false,
      charIdx: Math.floor(Math.random() * ATLAS_CHARS.length),
      alpha: 0.42 + 0.56 * item.cov,
      size: Math.max(10, Math.min(18, (box.width / COLUMNS) * 1.45)),
      swapAt: 0.08 + Math.random() * 0.16,
      prevX: item.px,
      prevY: item.py,
      hasPrev: false,
    });
  }
  return { glyphs, color: '#f2f4f8' };
}

function playTransitionAudio() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return () => {};
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});

    const now = ctx.currentTime;
    const dur = 2.6;
    const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
    const ch = buf.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < ch.length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.950 * b2 + white * 0.048;
      ch[i] = (b0 + b1 + b2 + white * 0.015) * 0.45;
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buf;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 1.4;
    filter.frequency.setValueAtTime(520, now + 0.34);
    filter.frequency.exponentialRampToValueAtTime(160, now + 1.42);
    filter.frequency.setValueAtTime(220, now + 1.65);
    filter.frequency.exponentialRampToValueAtTime(2600, now + 2.48);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.075, now + 0.72);
    gain.gain.exponentialRampToValueAtTime(0.004, now + 1.48);
    gain.gain.linearRampToValueAtTime(0.035, now + 2.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 2.55);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    noise.start(now);
    noise.stop(now + dur);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(92, now + 0.55);
    osc.frequency.exponentialRampToValueAtTime(42, now + 1.48);
    const oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(0.0001, now + 0.55);
    oscGain.gain.linearRampToValueAtTime(0.055, now + 0.85);
    oscGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.58);
    osc.connect(oscGain);
    oscGain.connect(ctx.destination);
    osc.start(now + 0.55);
    osc.stop(now + 1.6);

    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      void ctx.close().catch(() => {});
    };
  } catch {
    return () => {};
  }
}

function easeInCubic(t: number) {
  return t * t * t;
}

function easeOutCubic(t: number) {
  return 1 - (1 - t) ** 3;
}

function smoothstep(t: number) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

export function RoomEntryTransition({
  phase,
  animationEnabled = true,
  wordmarkRect,
  wakeProgressRef,
  onPhaseChange,
  onMountTheater,
  onAudioGain,
  onComplete,
}: RoomEntryTransitionProps) {
  const displayStep = useSyncExternalStore(hdrTransition.subscribe, hdrTransition.snapshot);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const darknessRef = useRef<HTMLDivElement | null>(null);
  const wakeVeilRef = useRef<HTMLDivElement | null>(null);
  const lidTopRef = useRef<HTMLDivElement | null>(null);
  const lidBottomRef = useRef<HTMLDivElement | null>(null);

  const callbacksRef = useRef({ onPhaseChange, onMountTheater, onAudioGain, onComplete });
  callbacksRef.current = { onPhaseChange, onMountTheater, onAudioGain, onComplete };

  useEffect(() => {
    if (phase === 'idle') return;
    const stopAudio = playTransitionAudio();
    const vw0 = window.innerWidth;
    const vh0 = window.innerHeight;

    // Keep the exact particles, camera and light positions on the GPU.
    // The old atlas remains available for installations without WebGL2.
    const canvas=document.querySelector<HTMLCanvasElement>('.lobby-ascii-wordmark');
    const flight=canvas && lobbyFlights.get(canvas);
    const backdrop=canvas?.parentElement?.querySelector<HTMLElement>('.lobby-team-theme');
    if(flight && canvas)canvas.dataset.flight='true';
    // Pre-build glyphs & GPU sprite atlases upfront during 'exiting' so 'falling' has ZERO first-frame spike!
    const emblem = !flight && wordmarkRect?.emblems?.length
      ? buildEmblemGlyphs(wordmarkRect.emblems, vw0, vh0)
      : undefined;
    const built = flight ? {glyphs:[],color:""} : emblem?.glyphs.length ? emblem : buildWordmarkGlyphs(wordmarkRect, vw0, vh0);
    const glyphs = built.glyphs;
    const tintedAtlas = flight ? null : createGlyphAtlas(built.color);
    const brightAtlas = flight ? null : createGlyphAtlas('#f2f4f8');

    const t0 = performance.now();
    let lastFrame = t0;
    let rafId = 0;
    let currentPhase: RoomEntryPhase = 'exiting';
    let mountedTheater = false;
    let blackoutSettleFrames = 0;
    let wakeRamp: ((progress: number) => number) | undefined;
    let phaseElapsed = 0;
    let visualStarted = false;
    let lastAudioStep = -1;

    const EXIT_DURATION = 340;
    const SHATTER_DURATION = 340;
    const DIVE_DURATION = 740;
    const WAKE_DURATION = 860;
    const UI_REVEAL_DURATION = 480;

    const skip = () => {
      cancelAnimationFrame(rafId);
      stopAudio();
      wakeProgressRef.current = 1;
      if (!mountedTheater) {
        mountedTheater = true;
        callbacksRef.current.onMountTheater();
      }
      callbacksRef.current.onAudioGain(1);
      callbacksRef.current.onComplete();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') skip();
    };
    window.addEventListener('keydown', onKeyDown);

    const tick = (now: number) => {
      const delta = Math.max(0, now - lastFrame);
      lastFrame = now;
      const motion = currentPhase === 'falling' || currentPhase === 'waking';
      const visual = currentPhase === 'falling' ? canvasRef.current : wakeVeilRef.current;
      // Render the first frame before advancing. Limit subsequent steps so a slow frame
      // cannot consume the entire effect before WebView2 paints it.
      const step = motion ? (visual && visualStarted ? Math.min(delta, 64) : 0) : delta;
      if (motion && visual) visualStarted = true;
      phaseElapsed += step;
      const dt = step / 1000;

      let nextPhase: RoomEntryPhase = currentPhase;
      if (currentPhase === 'exiting' && phaseElapsed >= EXIT_DURATION) {
        nextPhase = 'falling';
      } else if (currentPhase === 'falling' && phaseElapsed >= SHATTER_DURATION + DIVE_DURATION) {
        nextPhase = 'blackout';
      } else if (currentPhase === 'blackout') {
        if (!mountedTheater) {
          // Mount 3D theater cleanly under 100% pure black so cold-start WebGL shader compile is invisible!
          mountedTheater = true;
          wakeProgressRef.current = 0;
          callbacksRef.current.onMountTheater();
          callbacksRef.current.onAudioGain(0);
          blackoutSettleFrames = 0;
        } else {
          blackoutSettleFrames++;
          if (hdrTransition.canWake(blackoutSettleFrames, phaseElapsed)) {
            wakeRamp = hdrTransition.wakeRamp();
            nextPhase = 'waking';
          }
        }
      } else if (currentPhase === 'waking' && phaseElapsed >= WAKE_DURATION) {
        nextPhase = 'ui_reveal';
      } else if (currentPhase === 'ui_reveal' && phaseElapsed >= UI_REVEAL_DURATION) {
        window.removeEventListener('keydown', onKeyDown);
        stopAudio();
        wakeProgressRef.current = 1;
        callbacksRef.current.onAudioGain(1);
        callbacksRef.current.onComplete();
        return;
      }

      if (nextPhase !== currentPhase) {
        currentPhase = nextPhase;
        phaseElapsed = 0;
        visualStarted = false;
        callbacksRef.current.onPhaseChange(nextPhase);
      }

      // Direct DOM/Canvas updates (ZERO React setState inside rAF!)
      if (currentPhase === 'falling') {
        const canvas = canvasRef.current;
        const isShattering = phaseElapsed < SHATTER_DURATION;
        const shatterP = Math.min(1, phaseElapsed / SHATTER_DURATION);
        const diveP = Math.max(0, Math.min(1, (phaseElapsed - SHATTER_DURATION) / DIVE_DURATION));

        if(flight){
          const travel=Math.min(1,phaseElapsed/(SHATTER_DURATION+DIVE_DURATION));
          flight(travel);
          if(backdrop)backdrop.style.opacity=String(1-smoothstep(travel/.43));
          if(darknessRef.current)darknessRef.current.style.opacity=String(smoothstep((travel-.82)/.18));
        }else if (darknessRef.current) {
          const dark = isShattering ? 0 : easeInCubic(diveP) * 0.85;
          darknessRef.current.style.opacity = dark.toFixed(3);
        }

        if (!flight && canvas && tintedAtlas && brightAtlas) {
          const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const cw = Math.round(vw * dpr);
          const ch = Math.round(vh * dpr);
          if (canvas.width !== cw || canvas.height !== ch) {
            canvas.width = cw;
            canvas.height = ch;
          }
          const ctx = canvas.getContext('2d', { alpha: true });
          if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, vw, vh);

            const vpX = vw * 0.5;
            const vpY = vh * 0.34;
            const scatterEase = easeOutCubic(shatterP);
            const accel = 0.45 + easeInCubic(diveP) * 3.4;
            const fadeOut = diveP > 0.72 ? 1 - (diveP - 0.72) / 0.28 : 1;
            const atlas = diveP > 0.42 ? brightAtlas : tintedAtlas;

            // Batch all motion streaks into ONE single stroke() call!
            const drawStreaks = !isShattering && diveP > 0.08;
            if (drawStreaks) {
              ctx.beginPath();
              ctx.strokeStyle = diveP > 0.42 ? 'rgba(242, 244, 248, 0.16)' : 'rgba(255, 255, 255, 0.14)';
              ctx.lineWidth = 1.25;
            }

            for (let i = 0; i < glyphs.length; i++) {
              const g = glyphs[i];
              let sx: number;
              let sy: number;
              let size: number;
              let alpha: number;

              if (isShattering) {
                sx = g.baseX + g.scatterX * scatterEase;
                sy = g.baseY + g.scatterY * scatterEase;
                size = g.size * (1 + scatterEase * 0.12);
                alpha = g.alpha;
                if (shatterP > 0.35) {
                  g.swapAt -= dt;
                  if (g.swapAt <= 0) {
                    g.charIdx = Math.floor(Math.random() * ATLAS_CHARS.length);
                    g.swapAt = 0.08 + Math.random() * 0.12;
                  }
                }
                g.prevX = sx;
                g.prevY = sy;
                g.hasPrev = true;
              } else {
                if (!g.diveReady) {
                  const startX = g.baseX + g.scatterX;
                  const startY = g.baseY + g.scatterY;
                  g.x0 = (startX - vpX) * g.z;
                  g.y0 = (startY - vpY) * g.z;
                  g.prevX = startX;
                  g.prevY = startY;
                  g.hasPrev = true;
                  g.diveReady = true;
                }
                g.z -= g.vz * accel * dt;
                g.y0 += g.vy * (0.45 + diveP * 2.1) * dt;
                g.x0 += g.vx * diveP * dt;
                if (g.z <= 0.04) continue;

                const invZ = 1 / g.z;
                sx = vpX + g.x0 * invZ;
                sy = vpY + g.y0 * invZ;
                if (sx < -80 || sx > vw + 80 || sy < -80 || sy > vh + 80) continue;

                g.swapAt -= dt;
                if (g.swapAt <= 0) {
                  g.charIdx = Math.floor(Math.random() * ATLAS_CHARS.length);
                  g.swapAt = 0.045 + Math.random() * 0.09;
                }

                size = Math.min(54, g.size * Math.pow(invZ, 0.85));
                const depthAlpha = g.z < 0.25 ? g.z * 4 : 1;
                alpha = g.alpha * depthAlpha * fadeOut;
                if (alpha <= 0.015) continue;

                if (drawStreaks && g.hasPrev) {
                  ctx.moveTo(g.prevX, g.prevY);
                  ctx.lineTo(sx, sy);
                }
                g.prevX = sx;
                g.prevY = sy;
              }

              ctx.globalAlpha = alpha;
              const drawSize = size * 1.4;
              ctx.drawImage(
                atlas,
                g.charIdx * ATLAS_CELL,
                0,
                ATLAS_CELL,
                ATLAS_CELL,
                sx - drawSize * 0.5,
                sy - drawSize * 0.5,
                drawSize,
                drawSize
              );
            }

            if (drawStreaks) {
              ctx.globalAlpha = 1;
              ctx.stroke();
            }
          }
        }
      } else if (currentPhase === 'blackout') {
        if (darknessRef.current) darknessRef.current.style.opacity = '1';
        if (wakeVeilRef.current) wakeVeilRef.current.style.opacity = '1';
        if (lidTopRef.current) {
          lidTopRef.current.style.transform = 'translate3d(0, 0%, 0)';
          lidTopRef.current.style.opacity = '1';
        }
        if (lidBottomRef.current) {
          lidBottomRef.current.style.transform = 'translate3d(0, 0%, 0)';
          lidBottomRef.current.style.opacity = '1';
        }
        wakeProgressRef.current = 0;
      } else if (currentPhase === 'waking') {
        const progress = Math.min(1, phaseElapsed / WAKE_DURATION);
        const wakeP = wakeRamp ? wakeRamp(progress) : progress;
        // Keep camera motion monotonic, including on a delayed HDR wake.
        const visualWake = smoothstep(wakeP);
        const lidOpen = smoothstep(Math.min(1,wakeP*1.12));
        const veilAlpha = Math.max(0, 1 - smoothstep(wakeP * 1.2));

        // Update Three.js camera wake ref directly (zero React re-renders!)
        wakeProgressRef.current = visualWake;

        // Direct compositor-only transform + opacity updates (ZERO backdrop-filter blur thrash!)
        if (darknessRef.current) darknessRef.current.style.opacity = '0';
        if (wakeVeilRef.current) wakeVeilRef.current.style.opacity = veilAlpha.toFixed(3);
        if (lidTopRef.current) {
          lidTopRef.current.style.transform = `translate3d(0, ${(-lidOpen * 108).toFixed(1)}%, 0)`;
          lidTopRef.current.style.opacity = Math.max(0, 1 - lidOpen * 1.1).toFixed(3);
        }
        if (lidBottomRef.current) {
          lidBottomRef.current.style.transform = `translate3d(0, ${(lidOpen * 108).toFixed(1)}%, 0)`;
          lidBottomRef.current.style.opacity = Math.max(0, 1 - lidOpen * 1.1).toFixed(3);
        }

        // Quantize audio gain updates to ~10 steps so we don't spam React state.
        const audioGain = smoothstep(Math.max(0, (wakeP - 0.05) / 0.92));
        const step = Math.round(audioGain * 10);
        if (step !== lastAudioStep) {
          lastAudioStep = step;
          callbacksRef.current.onAudioGain(step / 10);
        }
      } else if (currentPhase === 'ui_reveal') {
        wakeProgressRef.current = 1;
        if (lastAudioStep !== 10) {
          lastAudioStep = 10;
          callbacksRef.current.onAudioGain(1);
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if(canvas)delete canvas.dataset.flight;
      if(backdrop)backdrop.style.removeProperty('opacity');
      cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', onKeyDown);
      stopAudio();
    };
  }, [phase === 'idle', wordmarkRect, wakeProgressRef]);

  const displayHint = displayStep === 'switching' ? '正在开启 HDR…'
    : displayStep === 'settling' ? '正在同步 HDR 画面…'
    : displayStep === 'restoring' ? '正在恢复显示设置…' : '';
  if (phase === 'idle' || phase === 'ui_reveal') {
    return animationEnabled && displayHint
      ? <span className="room-display-status" role="status">{displayHint}</span>
      : null;
  }

  const isWaking = phase === 'waking';
  const isBlackout = phase === 'blackout';
  const isFalling = phase === 'falling';

  return (
    <div
      className={`room-entry-veil${isWaking ? ' room-entry-veil--passthrough' : ''}`}
      onDoubleClick={() => {
        wakeProgressRef.current = 1;
        callbacksRef.current.onMountTheater();
        callbacksRef.current.onAudioGain(1);
        callbacksRef.current.onComplete();
      }}
      aria-hidden="true"
    >
      {(isFalling || isBlackout) && (
        <div ref={darknessRef} className="room-entry-veil__darkness" style={{ opacity: isBlackout ? 1 : 0 }} />
      )}

      {isFalling && <canvas ref={canvasRef} className="room-entry-veil__canvas" />}

      {(isBlackout || isWaking) && (
        <div ref={wakeVeilRef} className="room-entry-veil__wake" style={{ opacity: 1 }}>
          <div ref={lidTopRef} className="room-entry-veil__eyelid-top" />
          <div ref={lidBottomRef} className="room-entry-veil__eyelid-bottom" />
        </div>
      )}
      {isBlackout && <span className="room-entry-veil__status">{displayHint || '正在进入影院…'}</span>}

      {!isWaking && <span className="room-entry-veil__skip">Esc / 双击跳过</span>}
    </div>
  );
}
