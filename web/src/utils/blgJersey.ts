// BLG LoL white / gold shirt. Coordinates use the existing torso, sleeve,
// chest and back UVs, so changing kits does not add a mesh or material.
type Pen=CanvasRenderingContext2D;
const blue='#098dbb';

export function blgCloth(c:Pen){
  c.fillStyle='#fcfcfd';
  c.fillRect(0,0,256,256);

  // Each half runs from the sternum (0) around the side to the spine (256).
  // The coloured insert stops at the side seam. Keep the back white.
  const insert=c.createLinearGradient(0,72,0,178);
  insert.addColorStop(0,'#008ab1');
  insert.addColorStop(.32,'#347ba8');
  insert.addColorStop(.65,'#75649b');
  insert.addColorStop(1,'#ac71a4');
  c.fillStyle=insert;
  c.fill(new Path2D('M90 69Q113 89 117 114L110 186H73L74 132Q73 106 90 69Z'));

  const gold=c.createLinearGradient(30,0,112,112);
  gold.addColorStop(0,'#b59554');
  gold.addColorStop(.47,'#d3ba7e');
  gold.addColorStop(1,'#ad8b44');
  c.strokeStyle=gold;
  c.lineJoin='miter';
  c.lineWidth=2.35;
  c.stroke(new Path2D('M28 12L62 32 89 25 81 41 90 65Q73 86 66 111L73 125M90 65L115 89'));

  // Sleeve U increases from the inner arm towards the outside on both arms.
  const sleeve=c.createLinearGradient(0,207,0,242);
  sleeve.addColorStop(0,'#6a68a6');
  sleeve.addColorStop(1,'#e186b0');
  c.fillStyle=sleeve;
  c.fill(new Path2D('M45 207L216 242 47 221Z'));
}

// Outlined two-line athletic lettering. The two rows share the same
// horizontal colour ramp and span the same width regardless of local fonts.
const letters:Record<string,readonly [number,string]>={
  B:[38,'M0 0H38V19L33 23 38 27V46H4V5ZM16 11V17H26V11ZM16 28V35H26V28Z'],
  I:[16,'M0 0H16V46H4V5Z'],
  L:[31,'M0 0H16V34H31V46H4V5Z'],
  G:[38,'M0 0H38V15H26V11H16V35H26V29H21V19H38V46H4V5Z'],
  A:[40,'M0 0H31L42 46H28L26 38H15L13 46H0L8 6ZM17 27H24L20 12Z'],
  M:[48,'M0 0H20L26 13 32 0H48V46H36V21L26 40 16 21V46H4V5Z'],
  N:[40,'M0 0H17L28 21V0H40V46H27L16 25V46H4V5Z'],
};
function word(c:Pen,text:string,y:number){
  const row=Array.from(text,key=>letters[key]);
  const width=row.reduce((w,[advance])=>w+advance+3,-3);
  c.save();
  c.translate(22,y);
  c.scale(212/width,.93);
  const ink=c.createLinearGradient(0,0,width,0);
  ink.addColorStop(0,'#00869c');
  ink.addColorStop(.36,'#387fa2');
  ink.addColorStop(.7,'#9781aa');
  ink.addColorStop(1,'#ca82ab');
  const line=new Path2D();
  let x=0;
  for(const [advance,d] of row){
    line.addPath(new Path2D(d),new DOMMatrix().translate(x,0));
    x+=advance+3;
  }
  c.strokeStyle=ink;c.lineWidth=4;c.stroke(line);
  c.fillStyle=ink;c.fill(line,'evenodd');
  c.strokeStyle='#ffffff';c.lineWidth=1.9;c.stroke(line);
  c.restore();
}

export function blgChest(c:Pen,logo:HTMLImageElement){
  // Front view: wearer's left is the viewer's right.
  c.drawImage(logo,175,4,70,70);
  c.save();
  c.translate(46,39);
  c.fillStyle='#0d5774';
  c.beginPath();c.arc(0,0,17,0,Math.PI*2);c.fill();
  c.strokeStyle='#be9c52';c.lineWidth=2.4;c.stroke();
  c.fillStyle='#e4b458';
  c.fill(new Path2D('M-14 -23H1L-3 -19V12H10L16 6L12 21H-14L-10 17V-19Z'));
  c.restore();
  word(c,'BILIBILI',83);
  word(c,'GAMING',133);
}

// Shared LPL mark and name placement. BLG keeps its reference colour.
export function blgBack(c:Pen,name:string,ink=blue,tag='BLG'){
  c.save();
  c.fillStyle=ink;
  c.translate(80,12);
  c.transform(1,0,-.27,1,0,0);
  c.fill(new Path2D('M-30 -5H-14V2L-27 -4 -14 5H-18L-30 -3ZM-30 -1L-21 5H-30Z'));
  c.fill(new Path2D('M-8 -5H-3V2H4V5H-8ZM6 -5H19V2H11V5H6ZM11 -2V-1H15V-2ZM21 -5H26V2H32V5H21Z'),'evenodd');
  c.restore();
  c.fillStyle=ink;
  c.textAlign='center';
  c.font='bold 31px Arial, "Microsoft YaHei"';
  c.fillText(Array.from(name.trim()).slice(0,10).join('').toUpperCase()||tag,80,78,138);
}
