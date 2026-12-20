export const cols = 16, rows = 9;
// The fixed black aperture is taller than a broadcast. The picture is
// fitted inside it, leaving the unused part of the backing exposed.
export const screenFrame={width:10.56,height:6.60,y:3.55,z:-8.8} as const;
export type ScreenFrame=typeof screenFrame;
export const frameRatio=screenFrame.width/screenFrame.height;
export const broadcastHeight=screenFrame.width*9/16;
export const width = 20, height = 12;
export const layers = ['left', 'right', 'back', 'floor', 'ceiling', 'audience', 'border', 'aisle'] as const;
export const roomRows=height*layers.length;
export const seatColumns=7, seatRows=3;
// Six locations in the chair's local frame: foot, cushion, lumbar, crown,
// left and right console. One scanline per column, grouped by seating row.
export const seatSamples=[
  [0,-.27,-.77],[0,0,-.17],[0,.21,.09],[0,.68,.18],[-.55,.225,-.09],[.55,.225,-.09]
] as const;
export const fieldRows=roomRows+seatColumns;
// Ping-pong atlas: direct receivers, their single bounce, then one filtered
// copy of the aperture for soft (leather) reflections. No extra scene pass.
export const reflectionRow=2*fieldRows;
export const atlasRows=reflectionRow+rows;
type Layer = typeof layers[number];

// Unraked cross section in metres. Both the geometry and the diffuse
// transfer bake use this profile, including the rise towards the rear.
export const vault = { base:-.30, half:8.2, spring:3.04, radius:4.86, lean:.13,
  start:-8.37,back:9.15,frontHeight:7.60,rearHeight:10.52,
  frontHalf:6.46,frontLean:.023,frontLift:3.94,flareLength:9.22 };
export const roofPitch=(vault.rearHeight-vault.frontHeight)/(vault.back-vault.start);
export const frameRake=Math.tan(14*Math.PI/180);
// Keep the stage setback and the join to the booth fixed. Two wide
// spans over the seats separate the more closely paired end frames.
export const bearingZ=[-3.75,-1.65,1.5,4.65,7.05] as const;
// A single shallow arc through the doors, clear of both rear bearings.
const rearCurve=.037;
export function rearZ(x:number){
  return vault.back-rearCurve*x*x;
}
export const portal={x:6.37,half:.77,base:.86,top:3.98,radius:.59,depth:.68};
export const port={half:1.81,y:4.78,height:.44,depth:.59};
export function vaultScale(z:number){
  return (vault.frontHeight+roofPitch*(z-vault.start))/(vault.spring+vault.radius-vault.base);
}
// Right half-section at a given depth. Negative t follows the straight
// wall. The first three Bezier controls are collinear with it, so the
// bend starts at zero curvature. The last two share a horizontal tangent.
export function vaultSection(t:number,z:number){
  const u=Math.min(1,Math.max(0,(z-vault.start)/vault.flareLength));
  const flare=u*u*u*(10+u*(6*u-15));
  const lean=vault.frontLean+(vault.lean-vault.frontLean)*flare;
  const half=vault.frontHalf+(vault.half-vault.frontHalf)*flare;
  const height=vault.frontHeight+roofPitch*(z-vault.start);
  const leg=(vault.spring-vault.base+vault.frontLift*(1-flare))*vaultScale(z);
  const a=half-lean*leg;
  if(t<=0){
    const h=leg*(1+t), length=Math.hypot(1,lean);
    return {x:half-lean*h,y:vault.base+h,nx:-1/length,ny:-lean/length};
  }
  const rise=height-leg;
  const h1=rise*(.55-.15*flare),h2=rise*(.976-.18*flare);
  const b=a-lean*h1,c=a-lean*h2,d=a*(.805-.235*flare);
  const s=1-t;
  const x=s**4*a+4*s**3*t*b+6*s*s*t*t*c+4*s*t**3*d;
  const y=vault.base+leg+4*s**3*t*h1+6*s*s*t*t*h2+(4*s+t)*t**3*rise;
  const dx=s**3*(b-a)+3*s*s*t*(c-b)+3*s*t*t*(d-c)-t**3*d;
  const dy=s**3*h1+3*s*s*t*(h2-h1)+3*s*t*t*(rise-h2);
  const length=Math.hypot(dx,dy);
  return {x,y,nx:-dy/length,ny:dx/length};
}
function vaultReceiver(side:number,z:number,t:number){
  const {x,y,nx,ny}=vaultSection(t,z);
  const next=vaultSection(t,z+.001);
  const nz=-(nx*(next.x-x)+ny*(next.y-y))/.001;
  const norm=Math.hypot(1,nz);
  return [side*x,y,z,side*nx/norm,ny/norm,nz/norm];
}

export const apron = {start:3,end:8.6,rise:.415};
export function apronProfile(z:number){
  const length=apron.end-apron.start;
  const t=Math.min(1,Math.max(0,(-z-apron.start)/length));
  const slope=apron.rise*6*t*(1-t)/length;
  return {y:vault.base+apron.rise*t*t*(3-2*t),slope};
}

// Fixed auditorium, in the same world coordinates as theaterInterior. A probe
// integrates the projected solid angle of every patch of the full aperture.
// No view dependence: the room stays lit even when looking away from the movie.
function probe(layer: Layer, u: number, v: number) {
  const x = (u - .5) * 16.4, y = v * vault.frontHeight + vault.base, z = u * 18.35 - 9.2;
  switch (layer) {
    case 'left':
    case 'right': {
      return vaultReceiver(layer==='left'?-1:1,z,v-1);
    }
    case 'back': {
      const slope=-2*rearCurve*x;
      const norm=Math.hypot(slope,1);
      return [x,v*vault.rearHeight+vault.base,rearZ(x),slope/norm,0,-1/norm];
    }
    case 'floor': {
      const depth=v*18.35-9.2;
      const {y,slope}=apronProfile(depth);
      const norm=Math.hypot(1,slope);
      return [x,y,depth,0,1/norm,slope/norm];
    }
    case 'ceiling': {
      const depth=v*18.35-9.2;
      const px=Math.abs(u-.5)*2*vaultSection(0,depth).x;
      let lo=0,hi=1;
      for(let i=0;i<15;i++){
        const mid=(lo+hi)/2;
        if(vaultSection(mid,depth).x>px)lo=mid;
        else hi=mid;
      }
      return vaultReceiver(Math.sign(x),depth,(lo+hi)/2);
    }
    // Reference irradiance at head height, modulated by each mesh's normal.
    case 'audience': return [x, .65 + v * 1.5, v * 7 - 3, 0, 0, -1];
    case 'aisle': return [x, -.3 + Math.floor(v*2.999)*.58, v*6.45-2.875, 0, 1, 0];
    // A virtual receiver in front of the screen approximates scattered edge light.
    case 'border': return [x, y, -7.3, 0, 0, -1];
  }
}

// Project a ray from the carpet through the rows of seat backs. Each screen
// patch sees a different silhouette, giving soft, directional occlusion.
type RowOffset=(x:number)=>number;
function visibility(x: number, y: number, z: number, dx: number, dy: number, dz: number, offset:RowOffset) {
  for (let row=0; row<3; row++) {
    const plane=row*2.15 - 1.444 - z;
    const t = (plane + offset(x + dx*plane/dz)) / dz;
    if (t <= 0 || y + t*dy > row*.58 + .816) continue;
    const hit = x + t*dx;
    const seat = Math.round(hit/1.35);
    if (Math.abs(seat) <= 3 && Math.abs(hit - seat*1.35) < .49) return .08;
  }
  return 1;
}

export function bakeScreenTransfer(offset:RowOffset=()=>0) {
  const pitchX=screenFrame.width/cols,pitchY=screenFrame.height/rows;
  const data = new Uint8Array(width * height * layers.length * cols * rows);
  let index = 0;
  for (const layer of layers) {
    for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
      const [x,y,depth,nx,ny,nz] = probe(layer, i / (width - 1), j / (height - 1));
      const z=layer==='aisle' ? depth+offset(x) : depth;
      const dz = screenFrame.z - z;
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const dx=(c+.5-cols/2)*pitchX-x, dy=(r+.5-rows/2)*pitchY+screenFrame.y-y;
        const d2 = dx * dx + dy * dy + dz * dz;
        const cosine = Math.max(0, nx * dx + ny * dy + nz * dz);
        const visible = layer === 'aisle' ? visibility(x,y,z,dx,dy,dz,offset) : 1;
        const weight = visible * Math.max(0, -dz) * cosine * pitchX*pitchY / (Math.PI * d2 * d2);
        // Square-root encoding preserves faint contributions on ordinary R8 textures.
        data[index++] = Math.round(255 * Math.sqrt(Math.min(1, weight * 16)));
      }
    }
  }
  return data;
}

// Visibility from a fixed receiver to the screen. Project a triangle once
// and test its covered rays in aperture space. Depth sorting is unnecessary:
// every earlier row lies strictly between this receiver and the screen.
// Two samples per axis keep narrow gaps from flickering as a light moves.
const sx=cols*2,sy=rows*2;
function cover(mask:Uint8Array,points:Float32Array,indices:ArrayLike<number>){
  for(let i=0;i<indices.length;i+=3){
    const a=2*indices[i],b=2*indices[i+1],c=2*indices[i+2];
    const x=points[a],y=points[a+1],bx=points[b],by=points[b+1],cx=points[c],cy=points[c+1];
    const lo=Math.max(0,Math.ceil(Math.min(x,bx,cx))),hi=Math.min(sx-1,Math.floor(Math.max(x,bx,cx)));
    if(lo>hi)continue;
    const bottom=Math.max(0,Math.ceil(Math.min(y,by,cy))),top=Math.min(sy-1,Math.floor(Math.max(y,by,cy)));
    const det=(bx-x)*(cy-y)-(by-y)*(cx-x);
    if(Math.abs(det)<1e-8)continue;
    for(let j=bottom;j<=top;j++)for(let k=lo;k<=hi;k++){
      if(mask[j*sx+k])continue;
      const u=((k-x)*(cy-y)-(j-y)*(cx-x))/det;
      const v=((j-y)*(bx-x)-(k-x)*(by-y))/det;
      if(u>=0&&v>=0&&u+v<=1)mask[j*sx+k]=1;
    }
  }
}

export function seatTransfer(vertices:ArrayLike<number>,indices:ArrayLike<number>,matrices:ArrayLike<number>[]){
  if(matrices.length!==seatRows*seatColumns)throw Error('Unexpected seating layout');
  const output=new Uint8Array(width*seatColumns*cols*rows);
  const mask=new Uint8Array(sx*sy),points=new Float32Array(vertices.length/3*2);
  const world=matrices.map(m=>{
    const v=new Float32Array(vertices.length);
    for(let i=0;i<v.length;i+=3){
      v[i]=m[0]*vertices[i]+m[8]*vertices[i+2]+m[12];
      v[i+1]=vertices[i+1]+m[13];
      v[i+2]=m[2]*vertices[i]+m[10]*vertices[i+2]+m[14];
    }
    return v;
  });
  const pitchX=screenFrame.width/cols,pitchY=screenFrame.height/rows;
  matrices.forEach((m,id)=>{
    const row=Math.floor(id/seatColumns),col=id%seatColumns;
    seatSamples.forEach(([px,py,pz],zone)=>{
      const x=m[0]*px+m[8]*pz+m[12],y=py+m[13],z=m[2]*px+m[10]*pz+m[14];
      const depth=z-screenFrame.z;
      mask.fill(0);
      for(let k=0;k<row*seatColumns;k++){
        const v=world[k];
        for(let i=0,j=0;i<v.length;i+=3){
          const scale=depth/(z-v[i+2]);
          points[j++]=(x+(v[i]-x)*scale)*2/pitchX+cols-.5;
          points[j++]=(y+(v[i+1]-y)*scale-screenFrame.y)*2/pitchY+rows-.5;
        }
        cover(mask,points,indices);
      }
      let out=(col*width+row*seatSamples.length+zone)*cols*rows;
      for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
        const p=2*(j*sx+i),blocked=mask[p]+mask[p+1]+mask[p+sx]+mask[p+sx+1];
        const dx=(i+.5-cols/2)*pitchX-x,dy=(j+.5-rows/2)*pitchY+screenFrame.y-y;
        const d2=dx*dx+dy*dy+depth*depth;
        // Frontal reference, as for audience. The material supplies the
        // actual cosine. Retain a small diffuse fill in the penumbra.
        const w=(1-.24*blocked)*depth*depth*pitchX*pitchY/(Math.PI*d2*d2);
        output[out++]=Math.round(255*Math.sqrt(Math.min(1,w*16)));
      }
    });
  });
  return output;
}
