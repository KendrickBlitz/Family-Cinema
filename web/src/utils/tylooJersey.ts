// CS2 burgundy shirt. Chest centre x=128, spine x=384.
// The separate sleeve strip starts at y=190. No part of the reference photos
// is sampled at runtime.
type Pen=CanvasRenderingContext2D;
const dark='#200f20', black='#101017', red='#f52a54';

export function tylooCloth(c:Pen){
  const dye=c.createLinearGradient(0,0,0,188);
  dye.addColorStop(0,'#8e243e');dye.addColorStop(.5,'#781a30');dye.addColorStop(1,'#531322');
  c.fillStyle=dye;c.fillRect(0,0,512,256);
  function fill(d:string,ink=dark){c.fillStyle=ink;c.fill(new Path2D(d))}
  function line(d:string,ink:string,width:number){
    c.strokeStyle=ink;c.lineWidth=width;c.stroke(new Path2D(d));
  }
  // Profile of a dragon. The eye is the local origin, with the snout to
  // the left. Separate tapered locks follow the brow and whiskers.
  function dragon(x:number,y:number,scale:number,angle:number,reverse=false){
    c.save();c.translate(x,y);c.rotate(angle);c.scale(reverse?-scale:scale,scale);
    fill('M-30 15Q-19 8 -16 10L-13 4L-9 5Q-4 -3 8 -5Q25 -8 32 -26Q32 -13 22 -5Q43 -6 47 -17Q46 -5 31 4C18 8 17 18 7 24Q12 16 9 9Q6 5 -5 5L-16 12L-23 13L-27 20Z');
    fill('M-27 18Q-18 24 -3 15Q11 7 15 24Q5 17 -6 21Q-18 26 -27 18Z');
    fill('M-20 13L-16 12L-18 18Z M-14 10L-11 8L-11 14Z M-6 6L-2 5L-4 10Z M-9 19L-7 14L-5 18Z');
    fill('M-10 2Q-5 -3 1 -3L11 -8L4 -2Q2 2 -10 2Z',red);
    fill('M-16 5Q-12 1 -9 -4C-2 -18 13 -12 17 -30Q18 -19 10 -15Q17 -15 21 -22C16 -8 -3 -17 -16 5Z');
    fill('M18 8Q28 -5 44 4C56 11 45 31 37 19Q43 21 43 17C43 12 32 12 30 22Q26 7 18 8Z');
    fill('M36 23C63 35 63 -12 31 -3Q52 -4 52 12Q52 28 36 23Z');
    for(let i=0;i<5;i++){
      c.save();c.translate(i*1.7,-i*1.4);
      line('M-9 -1C-5 -12 -13 -14 -6 -26Q-3 -31 5 -33',dark,1.5-i*.22);
      line('M6 5C18 14 9 31 31 36Q21 30 22 24',dark,1.45-i*.21);
      c.restore();
    }
    for(let i=0;i<4;i++){
      c.save();c.translate(0,i*1.9);
      line('M-23 14Q-31 12 -32 4C-33 -10 -24 -15 -35 -28',dark,1.15-i*.2);
      line('M-18 24C-5 33 -3 18 10 26Q15 29 21 29',dark,1.25-i*.2);
      c.restore();
    }
    c.restore();
  }
  function spark(x:number,y:number,s:number,r:number){
    c.save();c.translate(x,y);c.rotate(r);c.scale(s,s);
    fill('M0 0C14 -2 15 -5 29 -2L44 -6L31 -1Q22 4 15 1Z',red);
    line('M30 -2C47 -5 49 2 61 -5S88 -11 96 -8','#f82846',1.05);
    line('M20 1C40 -3 48 6 63 -3S84 -9 92 -7','#ff4967',.45);
    c.restore();
  }
  c.save();c.beginPath();c.rect(0,0,512,186);c.clip();
  for(const x of [128,384]){
    c.save();c.translate(x,0);
    dragon(-64,36,.99,-.85);
    dragon(10,19,.83,-.32,true);
    dragon(53,68,1.06,-1.03,true);
    dragon(-12,89,1.12,-.65);
    dragon(-66,117,.94,.54,true);
    dragon(42,151,1.1,.58,true);
    dragon(-23,166,.87,-.41);
    spark(-76,69,.81,-.79);
    spark(-23,94,1.12,-.51);
    spark(1,106,.94,-.74);
    spark(46,147,1.18,-2.48);
    spark(-81,127,.83,.61);
    spark(-48,124,.86,.79);
    spark(21,13,.96,.68);
    c.restore();
  }
  // Double V with a black outer band and a red centre insert.
  fill('M65 0H191L128 47Z',black);
  fill('M84 0H172L128 39Z','#78182b');
  fill('M99 21L128 39L157 21L150 34L128 48L106 34Z','#ed2447');
  line('M337 7Q384 19 431 7',black,9);
  c.restore();

  c.save();c.beginPath();c.rect(0,190,512,66);c.clip();
  c.fillStyle='#781c36';c.fillRect(0,190,512,66);
  c.save();c.scale(2.5,1);
  for(let x=0;x<=205;x+=102.4){
    dragon(x+3,220,.9,-.67);
    spark(x-18,237,.89,-.74);
    dragon(x+59,220,.75,.48,true);
  }
  c.restore();
  line('M0 240H512','#c33252',.8);
  fill('M0 241H512V256H0Z',black);
  c.restore();
}

// A miniature dragon on the lower stroke of the last digit.
export function tylooNumberSeal(c:Pen,seat:number){
  c.save();
  c.translate(seat>9?107:80,129);
  c.scale(.24,.24);
  c.fillStyle=black;
  c.fill(new Path2D('M-23 6L-12 -5L-18 -15L-11 -19L-1 -15L14 -20L12 -12L23 -14L19 -4L25 1L19 17L-5 20L-26 15Z'));
  c.fillStyle='#c82135';
  c.fill(new Path2D('M-15 -15L-7 -12L12 -17L6 -10L18 -12Q9 -2 -2 -4L20 -3L10 3H-18L-6 -3L-13 -6Z'));
  c.fillStyle='#fff';
  c.fill(new Path2D('M-20 5H-12L-13 8H-15L-17 14H-20L-18 8H-21Z M-11 5H-8L-7 8L-5 5H-2L-6 11L-7 14H-10L-9 11Z M-1 5H2L0 11H3L2 14H-4Z M5 5H11L9 14H3Z M13 5H19L17 14H11Z'));
  c.restore();
}

// Cut the white angular lettering as one print, keeping the two O counters open.
export function tylooFront(c:Pen,logo:HTMLImageElement){
  c.save();
  c.beginPath();c.arc(208,53,29,0,Math.PI*2);
  c.fillStyle=black;c.fill();c.lineWidth=2.5;c.strokeStyle='#fff';c.stroke();
  c.drawImage(logo,186,32,44,42);
  c.translate(24,103);c.transform(1,0,-.24,1,8,0);
  c.fillStyle='#fff';
  c.fill(new Path2D('M0 2L48 0L51 12H31V48H14V14H0Z M44 0H61L69 19L78 0H95L76 32V48H60V32Z M94 0H110V35H124L136 48H94Z M129 0H166V48H139L129 36Z M143 12V35H152V12Z M169 0H204V48H169Z M182 12V35H191V12Z'),'evenodd');
  c.restore();
}
