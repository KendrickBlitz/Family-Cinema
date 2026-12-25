import * as THREE from 'three';
import { tierHalf, tierOffset } from '../types';
import { port, portal, rearZ } from './screenTransport';

type Paint = CanvasRenderingContext2D;

// Local, deterministic light maps. All drawing happens once, outside the render loop.
function paint(width: number, height: number, draw: (ctx: Paint) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d')!);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  // Mipmaps are generated once for the static maps. Oblique surfaces need
  // extra samples along the long axis, especially on aisle markings.
  texture.anisotropy = width >= 1024 ? 8 : 4;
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

// Short, irregular yarns in a repeating 128px swatch. Break up the weave
// direction over a larger scale so grazing surfaces don't look like a grid.
function weave(c:Paint,pitch:number){
  const tile=document.createElement('canvas');
  tile.width=tile.height=128;
  const t=tile.getContext('2d')!,rand=randomSequence();
  const n=Math.round(1280/pitch),step=128/n;
  for(let pass=0;pass<2;pass++){
    t.beginPath();
    t.lineWidth=step*.7;
    t.strokeStyle=pass?'#e4ccaa4a':'#100a096e';
    for(let j=0;j<n;j++)for(let i=0;i<n;i++){
      const x=(i+.5*pass+rand()*.43)*step,y=(j+rand()*.62)*step;
      const a=.74*Math.cos((i+j)*Math.PI*4/n)+.31*Math.sin(j*Math.PI*6/n)+rand()*.52;
      // Repeat boundary-crossing strokes so mipmaps have no dark tile seams.
      const dx=step*Math.cos(a),dy=step*Math.sin(a);
      const yarn=(u:number,v:number)=>{
        t.moveTo(u,v);
        t.lineTo(u+dx,v+dy);
      };
      yarn(x,y);
      if(i>=n-2)yarn(x-128,y);
      if(i===0)yarn(x+128,y);
      if(j>=n-2)yarn(x,y-128);
      if(j<2)yarn(x,y+128);
    }
    t.stroke();
  }
  c.save();
  c.fillStyle=c.createPattern(tile,'repeat')!;
  c.globalCompositeOperation='overlay';
  c.globalAlpha=.58;
  c.fillRect(0,0,c.canvas.width,c.canvas.height);
  c.restore();
}

// Repeating midnight acoustic weave below the timber spring line.
export function wallSurface() {
  const map=paint(512,512,c=>{
    panel(c,0,0,512,512,0,'#172431');
    weave(c,16);
    grain(c,.13);
  });
  map.wrapS=map.wrapT=THREE.RepeatWrapping;
  return map;
}

export const canopyHeight=(x:number)=>6.13-1.25*(x/7.65)**2-.45*(x/7.65)**4;

// Rear-wall atlas. Surfaces share one draw and retain separate recess depths.
export function boothSurface(){
  return paint(2048,1024,c=>{
    c.fillStyle='#100e0f';
    c.fillRect(0,0,2048,1024);
    // One continuous field of midnight felt behind the lens and both
    // entrances. Keep the lighting aligned to the world-space wall atlas.
    const u=(x:number)=>512-x*1015.808/16.8;
    const v=(y:number)=>507.904-(y-.86)*504.832/9.79;
    panel(c,0,0,1024,512,0,ramp(c,0,0,0,512,'#060e17','#142538','#0b202c','#133838','#08151b'));
    for(const edge of [0,1024])glow(c,edge,304,186,354,'#03040cb8');
    // The wall wash follows the curvature of the overhang. Stretch the
    // falloff towards the audience floor and leave room for the door lights.
    const washBase=v(1.09);
    for(let px=0;px<1024;px+=2){
      const x=(512-px-1)*16.8/1015.808;
      const top=v(canopyHeight(x));
      const span=washBase-top;
      const weight=1-THREE.MathUtils.smoothstep(Math.abs(x),3.4,5.8);
      c.globalAlpha=weight;
      panel(c,px,top,2,span,0,ramp(c,0,top,0,span,
        '#608e9200','#6ba1a02c','#588d8c23','#3c797514','#3e736e08','#3e736e00'));
    }
    c.globalAlpha=1;
    for(const side of [-1,1]){
      // The rolled cheeks catch a sliver of the concealed wash, with a
      // narrow shadow on the recessed side. Keep the lens bay subdued.
      glow(c,u(side*2.83),v(4.26),80,154,'#96bcad33');
      const start=u(side*2.26);
      const upper=v(canopyHeight(2.26));
      panel(c,start-26,upper,52,v(1)-upper,0,ramp(c,start-side*26,0,side*52,0,
        '#02091400','#03121b12','#050d163a','#020812b9','#68978f26','#96bbb113','#98c3b400'));
      panel(c,start-1,upper,2,v(1)-upper,0,'#020910ab');
      glow(c,u(side*portal.x),v(portal.top+.13),119,136,'#ffdfad23');
      glow(c,u(side*4.48),v(4.72),96,145,'#07111893');
      // The lip of the veneer casts a shallow shadow onto the felt.
      for(const x of [3.86,portal.x-portal.half-.17]){
        const px=u(side*x);
        panel(c,px-13,v(5.52),26,v(.86)-v(5.52),0,
          ramp(c,px-13,0,26,0,'#040b1200','#03060b26','#010508bb','#03060b26','#040b1200'));
      }
    }
    // Use the same arc as the moulding. A narrow contact and a broader
    // soft shadow anchor the overhang without drawing a painted outline.
    for(let px=0;px<1024;px+=2){
      const x=(512-px)*16.8/1015.808;
      const y=v(canopyHeight(x));
      panel(c,px,y,2,47,0,ramp(c,0,y,0,47,'#010713dd','#01081268','#01081223','#01081200'));
    }
    const slot=v(port.y);
    glow(c,512,slot+8,166,46,'#000614a8');
    // Smoked projection glass, silhouette of the lens assembly and reflections.
    panel(c,0,520,1024,280,0,ramp(c,0,520,0,280,'#050507','#1f2228','#11151c','#06070a'));
    glow(c,512,658,298,175,'#5b738c50');
    c.save();
    c.translate(512,674);
    c.scale(.52,.53);
    c.translate(-512,-670);
    panel(c,347,603,330,210,25,'#090a0c');
    for(let i=0;i<10;i++){
      for(const x of [368,606])panel(c,x,628+i*9,51,3,1,'#27282a');
    }
    for(const [r,tone] of [[89,'#191b1d'],[83,'#060709'],[74,'#414247'],[72,'#0c0e11'],
      [63,'#28313d'],[57,'#0c1119'],[45,'#202838'],[39,'#0d1720']] as const){
      panel(c,512-r,670-r,2*r,2*r,r,tone);
    }
    glow(c,518,661,43,43,'#79a9cdcb');
    glow(c,530,650,14,12,'#eff7ffdf');
    glow(c,490,690,10,9,'#e7ae6b9c');
    c.restore();
    panel(c,0,750,1024,50,0,ramp(c,0,750,0,50,'#06060800','#07080a'));
    for(const x of [0,1024])glow(c,x,609,187,228,'#c1844a47');
    panel(c,0,520,1024,280,0,ramp(c,0,520,0,280,'#020203ed','#05060900','#05060900','#040405d9'));
    for(const x of [73,186,827,940]){
      panel(c,x,540,3,217,1,'#efb87517');
    }
    // Both doors use the same texture, flipped so the lit jamb faces the aisle.
    panel(c,1024,0,512,768,0,ramp(c,1024,0,512,0,'#101522','#334348','#23353b','#1c2e37','#12171c'));
    const rand=randomSequence();
    // Quarter-sawn grain bends slightly around the bookmatched stiles.
    for(let i=0;i<430;i++){
      const x=1028+rand()*501;
      c.beginPath();
      for(let y=0;y<=768;y+=16){
        c.lineTo(x+1.75*Math.sin(y*.009+x*.053)+.45*Math.sin(y*.022+x*.38),y);
      }
      c.lineWidth=.48+rand()*1.62;
      c.strokeStyle=rand()>.51?'#ffd9a00a':'#12080816';
      c.stroke();
    }
    for(const t of [.236,.602]){
      const x=1030+t*500;
      panel(c,x-7,0,14,768,0,ramp(c,x-7,0,14,0,'#130f1200','#110b09de','#1c0f0bcf','#c39b6829'));
    }
    panel(c,1024,0,512,768,0,ramp(c,1024,0,0,768,'#090605e7','#140d0738','#09060527','#060505c4'));
    // The door itself catches a little bounce behind the dark stop.
    glow(c,1252,157,267,375,'#ffe1ae23');
    for(const x of [1100,1460])glow(c,x,377,34,364,'#01071192');
    for(const x of [1040,1515])panel(c,x,0,4,768,0,'#0e0a09ba');
    grain(c,.094);
  });
}

export function velvetSurface(){
  return paint(768,768,c=>{
    panel(c,0,0,768,768,0,ramp(c,0,0,0,768,'#6c575d','#d3c3bf','#c2b3b1','#998588','#655054'));
    for(const x of [124,377,644])glow(c,x,100,172,265,'#f0c7ad24');
    for(let y=0;y<768;y+=2){
      c.fillStyle=y%4?'#e8e1dc12':'#160c0911';
      c.fillRect(0,y,768,1);
    }
    grain(c,.13);
  });
}

// A broad cathedral figure, shared by the albedo and the relief field.
// Periodic in both axes so long strips can follow the vault continuously.
export function walnutPhase(u:number,v:number){
  return v+.085*Math.sin(u+2*v)+.038*Math.sin(3*u+4*v)
    +.24*Math.cos(u-.32)*(.55+.45*Math.cos(v-2.4));
}

// Matched walnut veneer. The broad growth bands wrap around the rib and
// follow the same periodic field as the varnish relief.
export function ashSurface(){
  const map=paint(512,256,c=>{
    const rand=randomSequence();
    const image=c.createImageData(512,256);
    for(let y=0;y<256;y++)for(let x=0;x<512;x++){
      const u=x*Math.PI/256,v=(255-y)*Math.PI/128;
      const ring=walnutPhase(u,v);
      const band=Math.sin(17*ring);
      const grain=10*band-21*Math.max(0,-band)**6+6*Math.sin(47*ring+Math.sin(2*u))+8*Math.sin(4*ring+.28);
      const i=4*(y*512+x);
      image.data[i]=233+grain*.81;
      image.data[i+1]=237+grain*.93;
      image.data[i+2]=231+grain*1.04;
      image.data[i+3]=255;
    }
    c.putImageData(image,0,0);
    for(let i=0;i<520;i++){
      const offset=rand()*256;
      const v=(255-offset)*Math.PI/128;
      c.beginPath();
      for(let x=0;x<=512;x+=4){
        const a=x*Math.PI/256;
        const y=offset+(walnutPhase(a,v)-v)*128/Math.PI;
        c.lineTo(x,y);
      }
      c.lineWidth=.34+rand()*1.45;
      c.strokeStyle=rand()<.1?'#24393633':'#30413913';
      c.stroke();
    }
    grain(c,.17);
  });
  map.wrapS=map.wrapT=THREE.RepeatWrapping;
  return map;
}

export function ceilingSurface(){
  const map=paint(256,256,c=>{
    c.fillStyle='#e2e6ef';
    c.fillRect(0,0,256,256);
    grain(c,.42);
  });
  map.wrapS=map.wrapT=THREE.RepeatWrapping;
  return map;
}

// The apron and rear landing use separate parts of one atlas. The rear
// has no screen-edge shadow. Each row reuses a seat-pitch contact map.
export function carpetSurface(tier:boolean) {
  const height=tier?324:960;
  return paint(1536,height,c=>{
    if(tier){
      panel(c,0,0,1536,height,0,ramp(c,0,0,0,height,'#273042','#202635','#262f40'));
      for(let i=-3;i<=3;i++){
        const x=768+i*1.35*1536/10.2;
        // Wide penumbra behind each chair, then tight contact under
        // the base, rear shell and the two individual armrests.
        glow(c,x,183,166,146,'#050a13d3');
        // A short contact core follows the plinth footprint, fading into
        // the broad penumbra. One carpet UV per seat row tracks the rake.
        for(const spread of [14,9,6,3,1]){
          panel(c,x-66-spread,97-spread,132+2*spread,113+2*spread,spread+2,'#02061136');
        }
        glow(c,x,155,133,126,'#040205fc');
        glow(c,x,218,123,82,'#060305fa');
        glow(c,x,235,94,49,'#040205f4');
        glow(c,x,127,106,95,'#050307d0');
        for(const dx of [-83,83]){
          glow(c,x+dx,158,38,125,'#020710e7');
          glow(c,x+dx,157,24,88,'#02060bf0');
        }
      }
      panel(c,0,0,1536,18,0,ramp(c,0,0,0,18,'#392d29','#362c2900'));
    }else{
      panel(c,0,0,1536,640,0,ramp(c,0,0,0,640,'#111622','#141926','#1d2230','#1b2030'));
      glow(c,768,114,675,233,'#69769442');
      for(const edge of [0,1536]){
        glow(c,edge,448,372,212,'#c79b7022');
        glow(c,edge,174,310,305,'#050507bb');
      }
      panel(c,0,0,1536,90,0,ramp(c,0,26,0,64,'#050408fb','#0807094a','#08070900'));
        // Inset dark borders run straight from the two aisles to the stage.
        // Keep the centre matte, with the brighter nap at the stage end.
        for(const side of [-1,1]){
          const edge=768+side*422;
          panel(c,side<0?0:edge,0,346,640,0,'#080c1666');
          for(const offset of [0,17]){
            panel(c,edge+side*offset-3,0,6,640,0,'#080c14b8');
            panel(c,edge+side*offset-1,0,2,640,0,'#74604d68');
          }
        }
        panel(c,0,0,1536,640,0,ramp(c,0,150,0,460,'#06070900','#070a1366','#06081199'));
      panel(c,0,640,1536,320,0,ramp(c,0,640,0,320,'#262f40','#292f40','#242b39','#101820'));
      for(let i=-3;i<=3;i++)glow(c,768+i*1.35*1536/14.8,615,121,133,'#08040685');
      // Rear landing UV starts at the back edge of the atlas.
      for(const side of [-1,1]){
        const x=768+side*portal.x*1536/16.4;
        const v=640+(rearZ(portal.x)-3.575-tierOffset(tierHalf))*320/(6.425-tierOffset(tierHalf));
        glow(c,x,v-24,121,88,'#f9d3965a');
      }
      // Curved wall-to-carpet contact stops at the two open thresholds
      // and resumes at the recessed leaves. Respect the sloped landing UV.
      for(let px=0;px<1536;px+=2){
        const x=(px-768)*16.4/1536;
        const opening=Math.abs(Math.abs(x)-portal.x)<portal.half;
        const back=opening ? rearZ(portal.x)+portal.depth : rearZ(x);
        const start=3.575+tierOffset(x);
        const edge=640+320*(back-start)/(10-start);
        panel(c,px,edge-29,2,31,0,ramp(c,0,edge-29,0,29,
          '#04081400','#0408141a','#0105104a','#01040bea'));
      }
    }
    for(const x of [0,1536])glow(c,x,height/2,115,height,'#04040aa5');
    // The physical finish supplies the yarn at a constant world scale.
    // Keep the dye free of periodic stitches on mirrored and curved UVs.
    grain(c,.035);
  });
}

// One light pool per tread. Mirror the UVs for the opposite aisle.
export function treadSurface(){
  return paint(384,120,c=>{
    panel(c,0,0,384,120,0,ramp(c,0,0,0,120,'#222c3e','#293449','#333b49'));
    glow(c,306,115,156,114,'#bd642d6a');
    glow(c,306,118,90,55,'#ffad5e88');
    glow(c,306,118,39,20,'#ffe0a2cd');
    // The roll now provides its own occlusion. Keep only a shallow crease
    // where it meets the flat tread, not a second painted shadow.
    panel(c,0,0,384,16,0,ramp(c,0,0,0,16,'#06030431','#06030400'));
    for(const x of [0,384])glow(c,x,60,46,140,'#090709bc');
    grain(c,.035);
  });
}

export function seatSurface(){
  return paint(768,512,c=>{
    panel(c,0,0,512,512,0,ramp(c,0,0,512,0,'#a0a5b0','#dde0e6','#cbced4','#d8dbe1','#a0a5b0'));
    // Seams are modelled in the cover. Only broad dye gradients belong here.
    const rand=randomSequence();
    glow(c,256,89,188,57,'#e5ebff28');
    glow(c,256,137,188,16,'#0a101d37');
    glow(c,256,125,161,9,'#e8edfe1e');
    glow(c,256,188,168,25,'#fff0db21');
    glow(c,256,303,218,14,'#0d15252a');
    // A separate leather swatch occupies the right third, so seams from
    // the fabric can never cross an arm pad or a cup holder.
    panel(c,512,0,256,512,0,ramp(c,512,0,256,0,'#919d9d','#d1dbda','#c6d0cc','#d1dbda','#919d9d'));
    for(let i=0;i<5500;i++){
      c.fillStyle=rand()<.5?'#2932370b':'#f2fbe910';
      c.fillRect(513+rand()*254,rand()*512,.6+rand()*2,.5+rand());
    }
    // A single, recessed line of saddle stitching. It follows the rounded
    // top panel and is mip-filtered with the leather at a distance.
    c.save();
    c.beginPath();
    c.roundRect(552,62,176,388,28);
    c.lineWidth=3.6;
    c.strokeStyle='#271d1a74';
    c.stroke();
    c.setLineDash([4.1,3.1]);
    c.lineCap='round';
    c.lineWidth=1.35;
    c.strokeStyle='#fff0d6c2';
    c.stroke();
    c.restore();
  });
}

export function numberSurface() {
  return paint(7 * 128, 3 * 64, c => {
    for (let i = 0; i < 21; i++) {
      const x = i % 7 * 128, y = Math.floor(i / 7) * 64;
      c.textAlign = 'center';
      c.fillStyle='#172128';
      c.beginPath();c.roundRect(x+9,y+7,110,50,22);c.fill();
      c.strokeStyle='#b49871';c.lineWidth=2;c.stroke();
      c.font = '600 35px Segoe UI, sans-serif';
      c.fillStyle = '#ffe2b8';
      c.fillText(String(i + 1).padStart(2, '0'), x + 64, y + 42);
    }
  });
}

// Independent masks in RGB. The shader illuminates symbols without
// regenerating glyphs or changing the type during a camera movement.
export function receiverSurface(audio:boolean) {
  return paint(1024,576,c=>{
    const glow=c.createRadialGradient(512,350,0,512,350,550);
    glow.addColorStop(0,'#223345');
    glow.addColorStop(.65,'#111a29');
    glow.addColorStop(1,'#090d16');
    c.fillStyle=glow;
    c.fillRect(0,0,1024,576);
    c.lineCap='round';
    c.lineWidth=5;
    c.strokeStyle='#edcead';
    if(audio){
      [8,24,36,18,28,12,8].forEach((h,i)=>{
        const x=512+(i-3)*10;
        c.beginPath();c.moveTo(x,217-h/2);c.lineTo(x,217+h/2);c.stroke();
      });
    }else{
      c.beginPath();c.roundRect(485,199,54,34,7);c.stroke();
      c.beginPath();c.moveTo(500,243);c.lineTo(524,243);c.stroke();
    }
    c.textAlign='center';
    c.font='500 32px "Microsoft YaHei UI", sans-serif';
    c.fillStyle='#eef2f7';
    c.fillText(audio?'仅收听投屏':'已停止观看',512,302);
    c.font='20px "Microsoft YaHei UI", sans-serif';
    c.fillStyle='#afbfce';
    c.fillText('在银幕下方或控制中心恢复观看',512,352);
  });
}

export function idleSurface() {
  const texture=paint(1536,864,c=>{
    const random=randomSequence();
    c.fillStyle='#000';
    c.fillRect(0,0,1536,864);
    c.translate(768,432);
    c.textAlign='center';
    c.textBaseline='middle';
    c.font='500 62px "Segoe UI", sans-serif';
    c.fillStyle='#f00';
    c.fillText('SyncStage',0,-2);
    c.font='11px Consolas, monospace';
    const symbols=' .:+/10';
    for(let row=0;row<16;row++){
      const radius=322+row*15.8;
      const cells=Math.round(2*Math.PI*radius/14);
      for(let i=0;i<cells;i++){
        const angle=i*2*Math.PI/cells+.016*row;
        const density=.35+.3*Math.sin(angle*5+row*.12)+.19*Math.cos(11*angle);
        if(random()>density*(1-row/19))continue;
        c.fillStyle='rgba(0,255,0,'+(.23+.61*random())+')';
        c.fillText(symbols[Math.floor(random()*symbols.length)],Math.cos(angle)*radius,Math.sin(angle)*radius);
      }
    }
    for(let i=0;i<750;i++){
      const x=random()*1536-768,y=random()*864-432;
      if(Math.hypot(x,y)<306)continue;
      c.fillStyle='rgba(0,0,255,'+(.12+.48*random())+')';
      c.fillRect(x,y,1.4,1.4);
    }
    for(const [radius,start,end] of [[303,.08,1.9],[303,2.1,5.55],[311,3.2,4.9],[365,-.65,.67],[365,2.42,3.4],[386,2.87,3.57]]){
      c.strokeStyle='rgba(0,0,255,.11)';
      c.lineWidth=1.3;
      c.beginPath();c.arc(0,0,radius,start,end);c.stroke();
    }
  });
  texture.colorSpace=THREE.NoColorSpace;
  return texture;
}
