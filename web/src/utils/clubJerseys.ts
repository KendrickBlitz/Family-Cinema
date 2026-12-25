// Full circumference atlas: chest x=128, back x=384, sleeves y=190..255.
// These patterns cross the centre line and cannot use the folded half atlas.
type Pen=CanvasRenderingContext2D;
type Ink=string|CanvasGradient;

function brush(c:Pen){
  function path(d:string,ink:Ink,width=0){
    const p=new Path2D(d);
    if(width){c.strokeStyle=ink;c.lineWidth=width;c.stroke(p)}
    else {c.fillStyle=ink;c.fill(p)}
  }
  function pair(x:number,draw:()=>void){
    for(const side of [-1,1]){
      c.save();c.translate(x,0);c.scale(side,1);draw();c.restore();
    }
  }
  function base(ink:Ink){
    c.fillStyle=ink;c.fillRect(0,0,512,256);
  }
  return {path,pair,base};
}

export function lynnCloth(c:Pen){
  const {path,pair,base}=brush(c);
  const black=c.createLinearGradient(0,0,0,176);
  black.addColorStop(0,'#202023');black.addColorStop(.6,'#101013');black.addColorStop(1,'#18181b');
  base(black);
  // Bamboo stalks, joints and tapered paired leaves stop at the side seams.
  function shoot(x:number,y:number,angle:number,scale:number){
    c.save();c.translate(x,y);c.rotate(angle);c.scale(scale,scale);
    const ash='#2b2b2e';
    for(let i=0;i<4;i++){
      path('M0 0Q1 -10 -2 -25L1 -25Q4 -13 2 0Z',ash);
      path('M-3 -26L2 -27L2 -25L-3 -24Z','#36363a');
      c.translate(-1,-26);
      c.save();
      if(i%2===0)c.scale(-1,1);
      path('M0 0Q13 -7 29 -5M15 -5L25 -15',ash,1);
      path('M5 -2Q12 0 17 11Q10 6 5 -2M18 -5Q28 -7 36 1Q24 -1 18 -5M22 -12Q27 -21 36 -23Q30 -16 22 -12M24 -15L23 -30Q28 -23 24 -15',ash);
      c.restore();c.rotate(i%2?.16:-.12);
    }
    c.restore();
  }
  c.save();c.beginPath();c.rect(47,49,162,129);c.clip();
  shoot(78,142,.17,.92);shoot(127,180,-.29,.77);shoot(166,132,.32,.95);
  c.restore();
  const gold=c.createLinearGradient(0,100,0,174);
  gold.addColorStop(0,'#ffebaa');gold.addColorStop(.45,'#92662d');gold.addColorStop(.7,'#dcbd7b');gold.addColorStop(1,'#875f30');
  pair(128,()=>{
    c.translate(3,20);c.scale(1,.88);
    path('M84 100C92 113 69 119 72 108C75 111 81 112 80 105C79 99 68 104 69 112C71 128 96 120 82 137C74 147 75 168 48 176Q81 172 86 146C94 129 112 114 84 100Z',gold);
    path('M73 106Q64 101 69 94Q70 101 73 101L76 92L78 103L85 96Q85 106 73 106Z',gold);
    path('M77 120Q61 148 73 159Q57 149 77 120Z',gold);
  });
  path('M83 7Q128 50 173 7M342 10Q384 15 426 10','#101013',6);
  c.fillStyle='#141417';c.fillRect(0,190,512,66);
  c.strokeStyle='#dcdcdc';c.lineWidth=.85;
  c.textAlign='center';c.font='bold 13px Arial';
  c.save();c.translate(270,238);c.scale(2.55,.9);c.strokeText('LVG',0,0);c.restore();
}

export function lynnFront(c:Pen,logo:HTMLImageElement){
  const {path}=brush(c);
  c.shadowColor='#fff6d7';c.shadowBlur=2;
  c.drawImage(logo,167,9,80,71);
  c.shadowBlur=0;
  c.fillStyle='#eec966';c.textAlign='center';c.font='900 11px Arial';
  c.fillText('LYNN VISION',207,84,73);
  const silver=c.createLinearGradient(0,104,0,176);
  silver.addColorStop(0,'#ffffff');silver.addColorStop(.46,'#bababe');silver.addColorStop(.57,'#ffffff');silver.addColorStop(1,'#d2d2d6');
  // Staggered lettering with the long silver brush flourish from the shirt.
  c.save();c.translate(13,106);c.transform(1,0,-.18,1,0,0);
  path('M0 0H8V25H25V32H0Z M21 0H31L39 12L47 0H56L43 19V32H35V19Z M58 32V0H66L81 20V0H89V32H81L66 12V32Z M94 32V0H102L117 20V0H125V32H117L102 12V32Z',silver);
  c.translate(83,37);
  c.fillStyle=silver;
  c.fill(new Path2D('M0 0H9L17 23L25 0H34L21 32H13Z M38 0H46V32H38Z M51 0H80V7H59V12H79V32H50V25H71V19H51Z M85 0H93V32H85Z M98 0H128V32H98Z M106 7V25H120V7Z M133 32V0H141L155 20V0H163V32H155L141 12V32Z'),'evenodd');
  c.restore();
  path('M144 80Q155 80 144 125C150 129 161 84 165 86C173 89 160 130 172 113Q196 53 183 133Q180 153 184 191Q173 178 181 121C193 45 164 154 161 114L163 99Q149 145 140 134Z',silver);
}

export function whiteTylooCloth(c:Pen){
  const {base,pair,path}=brush(c);
  const ink='#16161b';
  base('#fafbfc');
  // Broken diagonal islands of grey cross stitches. Deterministic spacing
  // avoids flicker when switching teams or rebuilding the preview.
  function weave(x:number,y:number,width:number,height:number){
    c.save();c.translate(x,y);c.rotate(-.67);
    c.beginPath();
    for(let j=-height;j<=height;j+=3.4)for(let i=-width;i<=width;i+=3.4){
      const r=(i/width)**2+(j/height)**2;
      const grain=Math.sin(i*67+j*73+x)*.2;
      if(r>.72+.38*Math.sin(i*.32+j*.17)+.21*Math.cos(j*.5)+grain)continue;
      c.moveTo(i-1.3,j-1.3);c.lineTo(i+1.3,j+1.3);
      c.moveTo(i-1.3,j+1.3);c.lineTo(i+1.3,j-1.3);
    }
    c.lineWidth=.54;c.strokeStyle='#afb2b7';c.stroke();c.restore();
  }
  for(const x of [128,384]){
    weave(x-42,43,52,18);weave(x+31,68,57,20);
    weave(x-54,121,41,20);weave(x+31,148,51,20);
    weave(x-70,76,29,12);weave(x+12,37,17,10);weave(x-9,83,22,11);
    pair(x,()=>{
      path('M28 11L78 24L110 55L82 39L77 40L65 29Z',ink);
      path('M88 52Q70 70 65 102Q78 80 111 72L114 57Z',ink);
    });
  }
  pair(128,()=>path('M69 134L25 178H113V157Z',ink));
  pair(384,()=>path('M51 111Q66 135 75 168L106 153L82 123Z',ink));
  path('M84 8Q96 31 128 31Q160 31 172 8Z','#fff');
  path('M84 8Q96 31 128 31Q160 31 172 8',ink,8);
  path('M96 24L103 29','#ec1829',8);
  path('M340 10Q384 16 428 10',ink,6);
  c.fillStyle=ink;c.textAlign='left';c.font='900 6px Arial';
  c.fillText('VCT',382,23);c.fillText('CN',382,28);
  path('M372 20L377 23L381 20L378 25L380 29L376 26L372 28L374 24Z',ink);
  weave(239,230,37,15);weave(282,228,29,12);
  path('M0 238Q195 258 315 235L400 250H512V256H0Z',ink);
}

export function whiteTylooFront(c:Pen,logo:HTMLImageElement){
  for(const x of [48,208]){
    c.beginPath();c.arc(x,53,25,0,Math.PI*2);
    c.fillStyle='#121216';c.fill();
  }
  c.drawImage(logo,189,35,38,36);
}

type Knot=[x:number,y:number,radius:number];
// A curved tube of scales. Draw each row perpendicular to the local tangent
// so the scales get smaller as the tail tapers, even through the S turn.
function scaledBody(c:Pen,knots:Knot[]){
  const rows:Knot[]=[];
  for(let i=0;i<knots.length-1;i++){
    const a=knots[Math.max(0,i-1)],b=knots[i],d=knots[i+1],e=knots[Math.min(i+2,knots.length-1)];
    const n=Math.max(2,Math.round(Math.hypot(d[0]-b[0],d[1]-b[1])/3.7));
    for(let j=0;j<n;j++){
      const t=j/n;
      const at=(k:number)=>b[k]+.5*t*((d[k]-a[k])+t*((2*a[k]-5*b[k]+4*d[k]-e[k])+t*(3*(b[k]-d[k])+e[k]-a[k])));
      rows.push([at(0),at(1),at(2)]);
    }
  }
  rows.push(knots[knots.length-1]);
  c.beginPath();
  // Connect the outer scales along each flank so the silhouette stays
  // legible when the cloth is reduced to a small lobby preview.
  for(const side of [-1,1]){
    rows.forEach(([x,y,r],i)=>{
      const a=rows[Math.max(0,i-1)],b=rows[Math.min(i+1,rows.length-1)];
      const angle=Math.atan2(b[1]-a[1],b[0]-a[0]);
      const u=x-side*r*Math.sin(angle),v=y+side*r*Math.cos(angle);
      if(i)c.lineTo(u,v);else c.moveTo(u,v);
    });
  }
  c.lineWidth=1.04;c.stroke();
  c.beginPath();
  for(let i=0;i<rows.length;i++){
    const [x,y,r]=rows[i],a=rows[Math.max(0,i-1)],b=rows[Math.min(i+1,rows.length-1)];
    c.save();c.translate(x,y);c.rotate(Math.atan2(b[1]-a[1],b[0]-a[0]));
    const w=r/2;
    for(let j=0;j<4;j++){
      const h=(j-2)*w;
      c.moveTo(0,h);c.quadraticCurveTo(4.2,h+w*.5,0,h+w);
      c.moveTo(0,h);c.lineTo(-1.9,h);
    }
    c.restore();
  }
  c.lineWidth=.74;c.stroke();
}

export function levCloth(c:Pen){
  const {path,pair,base}=brush(c);
  const navy='#151b30',cyan='#78c9f5';
  const ocean=c.createLinearGradient(0,55,0,177);
  ocean.addColorStop(0,navy);ocean.addColorStop(.32,'#182b52');ocean.addColorStop(.75,'#115799');ocean.addColorStop(1,'#2e8ec4');
  base(ocean);
  c.lineJoin='round';c.lineCap='round';
  function cloud(x:number,y:number,s:number,angle:number){
    c.save();c.translate(x,y);c.rotate(angle);c.scale(s,s);
    path('M-22 6Q-16 6 -12 1T-5 0C-5 -8 4 -9 6 -3C9 5 0 5 1 1Q2 -1 4 1M6 -3Q12 -4 13 1T25 -3M-22 10C-9 12 -7 1 -2 5Q10 11 15 4M-12 0Q-11 -11 -1 -9',cyan,.85/s);
    c.restore();
  }
  c.strokeStyle=cyan;
  scaledBody(c,[[135,9,17],[157,31,14],[161,48,11],[140,59,9],[111,54,8],[92,62,7],[97,79,6],[119,86,5],[116,97,4],[95,103,2],[87,112,.5]]);
  scaledBody(c,[[206,108,16],[183,99,13],[160,96,11],[143,102,8],[133,112,7]]);
  cloud(111,39,.88,-.21);cloud(145,47,.57,.24);cloud(78,94,.55,-.52);cloud(180,65,.87,-.34);cloud(78,78,.75,-.67);
  cloud(87,122,1.03,-.74);cloud(184,86,.65,-.44);cloud(152,132,.72,-.31);cloud(168,159,.81,-.45);
  // Open jaw, mane, horns, whiskers and eye on the lower half.
  c.save();c.translate(128,116);c.rotate(-.28);c.scale(1.13,1.1);
  const head='M-21 4L-18 0L-11 0L-6 -6L0 -6L11 -12L7 -5L22 -8L12 -1L17 1L8 3L2 7L0 14L-8 16L-10 13L-4 11L-3 6L-14 5L-18 8Z';
  path(head,'#14294d');path(head,cyan,1);
  path('M-12 5L-11 8L-9 5M-7 6L-6 9L-4 6M-7 13L-7 10L-5 12M-8 0L-1 -2L5 -5M-2 -5L5 -14L3 -8L18 -21L15 -14L24 -17M11 2L31 0L19 4L30 9Q10 3 6 8M-19 3C-35 -6 -33 13 -48 4M-18 6C-24 20 -39 8 -44 26',cyan,.88);
  path('M-5 -2L1 -4L-2 -1Z','#c2ecff');c.restore();
  for(const x of [128,384]){
    pair(x,()=>{
      scaledBody(c,[[75,164,6],[58,160,5],[56,148,4],[66,146,3],[65,154,1]]);
      path('M28 13Q90 32 82 75L68 179H127V0H45Z',navy);
      path('M28 13Q90 32 82 75L68 179',cyan,.87);
    });
  }
  pair(384,()=>{
    cloud(54,84,.75,-1);
    scaledBody(c,[[62,87,9],[51,101,9],[50,116,7],[65,125,5],[68,134,3],[61,138,1]]);
    cloud(57,147,.57,.73);
  });
  path('M85 9L128 43L171 9Z','#0e1425');
  path('M85 9L128 43L171 9','#0e1425',10);
  path('M83 7L128 37L173 7','#253251',5);
  path('M340 8H428','#0e1425',9);
  // Miniature circular crest below the back collar.
  c.save();c.translate(384,31);c.scale(.076,.059);c.translate(-128,-128);
  c.fillStyle='#fff';c.fill(new Path2D('M14 77L75 67L32 113L58 159L93 179L62 121L114 77L159 92L69 35L88 34L78 11L107 32L98 6L148 51L147 2L179 59L177 27L214 91L198 133L187 143L188 123L156 112L164 137L190 141L156 174L133 116L108 104L98 124L143 180L107 201L68 181L111 215Q207 228 237 135L243 84C290 221 99 335 14 181Q-12 122 14 77M164 6Q228 19 253 98L230 75L223 87Z'));c.restore();
  c.fillStyle=navy;c.fillRect(0,190,512,66);
  c.fillStyle='#0d1321';c.fillRect(0,242,512,14);
}

export function levFront(c:Pen,logo:HTMLImageElement){
  c.fillStyle='#141b32';c.beginPath();c.arc(128,55,31,0,Math.PI*2);c.fill();
  c.strokeStyle='#81d8fc';c.lineWidth=2;c.stroke();
  c.drawImage(logo,102,29,52,52);
}
