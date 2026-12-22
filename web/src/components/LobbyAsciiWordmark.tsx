import { useEffect, useRef, type RefObject } from 'react';

import {archDepth,heartbeatAt,teamHeartbeatAt,glyphBeatSpread,resonanceGlyphs,resonanceInk} from '../utils/resonanceMotion';

import {createLobbyLight,teamPeriod} from '../utils/lobbyLight';

const COLUMNS = 74;
const ROWS = 23;
const LETTERS = '0123456789ABCDEFHJKLMNPRSTUVWXYZabcdefghjkmnprstuvwxyz';
const SYMBOLS = '~!?@#$%&*+-=<>[]{}:;/^_';
const CHARACTERS = LETTERS + SYMBOLS + resonanceGlyphs;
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
  const burstAt = 2.65 + Math.random() * 1.15;
  const burstFor = 1.25 + Math.random() * 1.15;
  const gatherAt = burstAt + burstFor + 1.25 + Math.random() * 1.4;
  const gatherFor = 1.85 + Math.random() * 1.35;
  return {
    burstAt, burstFor, gatherAt, gatherFor,
    duration: gatherAt + gatherFor + .85,
    targets: glyphs.map(() => ({ x: Math.random(), y: Math.random() })),
  };
}

// Quiet companion to the cinema sequence. The five ribs share its
// perspective, but only draw around the wordmark, away from the form.
function drawVault(ctx:CanvasRenderingContext2D,x:number,y:number,width:number,height:number,
  t:number,loose:number,accent:string|undefined){
  const rx=Math.min(width*.485,height*.94),ry=rx*.53;
  const lamp=accent||resonanceInk.silver;
  ctx.save();
  ctx.translate(x,y);
  const angle=t*.58+.2*Math.sin(.9*t);
  const pulse=heartbeatAt((t%4.8)-1.26);
  const yaw=rx*.075*Math.sin(t*.67);
  const glow=ctx.createLinearGradient(-rx,0,rx,0);
  glow.addColorStop(0,accent||resonanceInk.ice);
  glow.addColorStop(.5,accent?'#384755':resonanceInk.silver);
  glow.addColorStop(1,accent||resonanceInk.gold);
  ctx.strokeStyle=glow;
  for(let i=4;i>=0;i--){
    const z=archDepth(i,.47+.36*Math.sin(angle));
    const a=angle*2.05+i*.72;
    const strength=Math.pow(.5+.5*Math.cos(a),4);
    ctx.globalAlpha=(.12+.34*loose+.19*strength)*(accent?.9:1);
    ctx.lineWidth=.7+strength*.66;
    ctx.beginPath();
    ctx.ellipse(yaw*(1-z),ry*.66*z,rx*z,ry*1.42*z,0,Math.PI,2*Math.PI);
    ctx.stroke();
  }
  for(const side of [-1,1]){
    const px=side*rx*(.66+.25*Math.cos(angle)),py=ry*(side*.42*Math.sin(angle)+.12*Math.cos(2*angle));
    const hue=accent|| (side<0?resonanceInk.ice:resonanceInk.gold);
    const fog=ctx.createRadialGradient(px,py,0,px,py,rx*.51);
    fog.addColorStop(0,hue);fog.addColorStop(.18,hue+'57');fog.addColorStop(1,hue+'00');
    ctx.fillStyle=fog;ctx.globalAlpha=.19+.09*pulse+.12*loose;
    ctx.fillRect(px-rx*.52,py-rx*.52,rx*1.04,rx*1.04);
    ctx.globalAlpha=.8;
    ctx.fillStyle=accent?lamp:'#fff';
    ctx.beginPath();ctx.arc(px,py,1.35+pulse*.65,0,TAU);ctx.fill();
  }
  ctx.restore();
}

function wrap(value: number) {
  return value - Math.floor(value);
}

export function LobbyAsciiWordmark({ anchor, animated, accent,logoUrl,hue }: { anchor: RefObject<HTMLDivElement>; animated:boolean;accent?:string;logoUrl?:string;hue?:string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const target = anchor.current;
    const viewport = canvas?.parentElement;
    if(!canvas || !target || !viewport)return;
    const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,depth:false,stencil:false});
    if(gl){
      const light=createLobbyLight(canvas,gl,accent,logoUrl,hue);
      let visible=true,clock=0,handle=0,previous=0,due=0;
      function animate(now:number){
        if(now+.35>=due){
          const dt=Math.min(.075,Math.max(0,(now-previous)/1000));
          previous=now;
          const period=1000/120;
          due=(now-due>period?now:due)+period;
          clock=(clock+dt)%(logoUrl?teamPeriod:14);
          light.draw(clock,false);
        }
        handle=requestAnimationFrame(animate);
      }
      const measure=()=>{
        light.measure(target.getBoundingClientRect());
        if(!animated||!visible)light.draw(clock,!animated);
      };
      const resume=()=>{
        cancelAnimationFrame(handle);
        if(!visible||document.hidden)return;
        if(animated){
          previous=due=performance.now();
          handle=requestAnimationFrame(animate);
        }else light.draw(0,true);
      };
      const resize=new ResizeObserver(measure);
      resize.observe(canvas);resize.observe(target);
      const observer=new IntersectionObserver(([entry])=>{
        visible=entry.isIntersecting;resume();
      },{root:viewport});
      observer.observe(target);
      viewport.addEventListener('scroll',measure,{passive:true});
      document.addEventListener('visibilitychange',resume);
      canvas.addEventListener('webglcontextrestored',resume);
      measure();resume();
      return ()=>{
        cancelAnimationFrame(handle);resize.disconnect();observer.disconnect();
        viewport.removeEventListener('scroll',measure);
        document.removeEventListener('visibilitychange',resume);
        canvas.removeEventListener('webglcontextrestored',resume);
        light.dispose();
      };
    }
    // Canvas fallback for WebView2 installations without WebGL2.
    const context = canvas.getContext('2d');
    if (!context) return;
    const glyphs = makeWordmark();
    const dust = Array.from({ length: 146 }, () => ({
      x: Math.random(), y: Math.random(),
      phase: Math.random() * TAU,
      drift: .29 + Math.random() * .78,
      opacity: .055 + Math.random() * .18,
      symbol: symbolFrom(CHARACTERS), replaceAt: Math.random(),
    }));
    let width = 0;
    let height = 0;
    let bounds = target.getBoundingClientRect();
    let visible = true;
    let time = 0;
    let cycleTime = 0;
    let cycle = makeCycle(glyphs);
    let previousFrame = 0;
    let frame = 0;
    let due = 0;

    function paint() {
      if (!context || !width || !height || !bounds.width) return;
      const still = !animated;
      const cell = Math.min(bounds.width * .91 / COLUMNS, bounds.height * .79 / ROWS, 10);
      const centerX = bounds.left + bounds.width / 2;
      const centerY = bounds.top + bounds.height / 2;
      const driftRange = Math.min(width, height) * .077;
      const scatterFloor = height * .96;
      const scatterTop = height * .08;
      const fontSize = Math.max(5, cell * 1.35);
      const loose = smoothstep((cycleTime - cycle.burstAt) / cycle.burstFor)
        * (1 - smoothstep((cycleTime - cycle.gatherAt) / cycle.gatherFor));

      context.clearRect(0, 0, width, height);
      if(!still)drawVault(context,centerX,centerY,bounds.width,bounds.height,time,loose,accent);
      context.fillStyle = accent?'#1d2630':'#fafafa';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      if (!still) {
        const pulse = heartbeatAt((time%4.8)-1.26);
        context.font = '500 ' + Math.max(5, fontSize * .83) + 'px Consolas, monospace';
        for (const token of dust) {
          const x = wrap(token.x + Math.sin(time * .29 + token.phase) * .045 + time * token.drift * .009);
          const y = wrap(token.y + Math.cos(time * .4 * token.drift + token.phase) * .088 + pulse * .008);
          context.globalAlpha = (accent?.48:1)*token.opacity * (.62 + loose * .47 + pulse * .36);
          context.fillText(symbolAt(token, time, loose), x * width, y * height);
        }
      }

      context.font = '600 ' + fontSize + 'px Consolas, monospace';
      const teamBeat = logoUrl && !still ? teamHeartbeatAt(time) : 0;
      const early = logoUrl && !still ? teamHeartbeatAt(time+glyphBeatSpread) : 0;
      const late = logoUrl && !still ? teamHeartbeatAt(time-glyphBeatSpread) : 0;
      for (const [index, glyph] of glyphs.entries()) {
        const scatter = still ? 0 : smoothstep((cycleTime - cycle.burstAt - (glyph.lag - .48) * 1.1) / cycle.burstFor)
          * (1 - smoothstep((cycleTime - cycle.gatherAt - (.72 - glyph.lag) * 1.08) / cycle.gatherFor));
        const lag = 2*glyph.lag-1;
        const beat = still ? 0 : logoUrl ? teamBeat + ((lag<0?early:late)-teamBeat)*Math.abs(lag)
          : heartbeatAt((time%4.8)-1.19-glyph.lag*.14);
        const dx = (glyph.column - COLUMNS / 2) * cell;
        const dy = (glyph.row - ROWS / 2) * cell;
        const t = time * glyph.drift + glyph.phase;
        const target = cycle.targets[index];
        const swirl = Math.sin(Math.PI * scatter);
        const pathX = Math.sin(t * .88) * driftRange + Math.cos(t * .44 + target.y * TAU) * driftRange * .59;
        const pathY = Math.cos(t * .64 + target.x * TAU) * driftRange + Math.sin(t * 1.24) * driftRange * .42;
        const jitter = still ? 0 : logoUrl ? cell*(.075+.26*beat) : .42 + beat * .83;
        const homeX = centerX + dx * (1 + (logoUrl ? teamBeat*.014 : beat*.047)) + Math.sin(t * 1.4) * jitter;
        const homeY = centerY + dy * (1 + (logoUrl ? teamBeat*.028 : beat*.065)) + Math.cos(t * 1.17) * jitter;
        const awayX = (.032 + target.x * .938) * width + pathX * (.65 + swirl) + Math.sin(t) * beat * 12;
        const awayY = scatterTop + target.y * (scatterFloor - scatterTop) + pathY * (.65 + swirl) + Math.cos(t) * beat * 10;
        // During dispersal let a portion of the glyphs trace the vault.
        const z=archDepth(index%5,.47+.36*Math.sin(time*.58+.2*Math.sin(.9*time)));
        const u=Math.PI*target.x;
        const radius=Math.min(bounds.width*.485,bounds.height*.94);
        const track=scatter*smoothstep((glyph.lag-.29)/.32);
        const arcX=centerX+radius*(.075*Math.sin(time*.67)*(1-z)-z*Math.cos(u));
        const arcY=centerY+radius*.53*z*(.66-1.42*Math.sin(u));
        const x = homeX + (awayX - homeX) * scatter + (arcX-awayX)*track;
        const y = homeY + (awayY - homeY) * scatter + (arcY-awayY)*track;
        context.globalAlpha = glyph.opacity * (1 - .39 * scatter) * (.88 + beat * .12)
          * (1-.68*smoothstep((centerX-.5*bounds.width-x)/130)*scatter);
        context.fillText(still ? glyph.stillSymbol : symbolAt(glyph, time, scatter), x, y);
      }
      context.globalAlpha = 1;
    }

    function measure() {
      if (!canvas || !target || !context) return;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const density = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(3200000 / Math.max(1,width*height)));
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
      if (now+.5 >= due) {
        due = (now-due>1000/60?now:due)+1000/60;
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
      if (!animated) {
        time = 0;
        cycleTime = 0;
        for (const token of [...dust, ...glyphs]) token.replaceAt = 0;
        paint();
      } else if (visible && !document.hidden) {
        previousFrame = due = performance.now();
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
    measure();
    updatePlayback();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      intersection.disconnect();
      viewport.removeEventListener('scroll', measure);
      document.removeEventListener('visibilitychange', updatePlayback);
    };
  }, [anchor, animated, accent,logoUrl,hue]);

  return <canvas ref={canvasRef} className="lobby-ascii-wordmark" aria-hidden="true" />;
}
