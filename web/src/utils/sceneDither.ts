// A small toroidal void-and-cluster tile. Rank each pixel once, in a stable
// order, so the pattern remains stationary even while the camera moves.
export const noiseSide=32;
const area=noiseSide*noiseSide;
let tile:Uint8Array<ArrayBuffer>|undefined;

export function roomThresholds(){
  if(tile)return tile;
  const occupied=new Uint8Array(area), field=new Float64Array(area);
  const ranks=new Uint8Array(area);
  const mask=noiseSide-1;
  // Truncate a sigma=1.45 Gaussian at four standard deviations.
  const kernel:number[]=[];
  for(let dy=-6;dy<=6;dy++)for(let dx=-6;dx<=6;dx++)
    kernel.push(Math.exp(-(dx*dx+dy*dy)/(2*1.45**2)));
  function change(i:number,value:number){
    const x=i&mask,y=Math.floor(i/noiseSide);
    const delta=value-occupied[i];
    occupied[i]=value;
    let k=0;
    for(let dy=-6;dy<=6;dy++){
      const row=((y+dy)&mask)*noiseSide;
      for(let dx=-6;dx<=6;dx++)field[row+((x+dx)&mask)]+=delta*kernel[k++];
    }
  }
  function choose(cluster:boolean){
    let best=-1,score=cluster?-Infinity:Infinity;
    for(let i=0;i<area;i++){
      if(occupied[i]!==Number(cluster))continue;
      if(cluster?field[i]>score:field[i]<score){best=i;score=field[i]}
    }
    return best;
  }
  // Relax an initial half-filled tile. Then rank both halves independently.
  let seed=0x543812;
  for(let i=0;i<area/2;){
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    const j=Math.floor(seed*area/4294967296);
    if(!occupied[j]){change(j,1);i++}
  }
  for(let i=0;i<area;i++){
    const dense=choose(true);
    change(dense,0);
    const empty=choose(false);
    change(empty,1);
    if(empty===dense)break;
  }
  const start=occupied.slice(),energy=field.slice();
  for(let i=area/2-1;i>=0;i--){
    const j=choose(true);
    ranks[j]=Math.floor(i*256/area);
    change(j,0);
  }
  occupied.set(start);
  field.set(energy);
  for(let i=area/2;i<area;i++){
    const j=choose(false);
    ranks[j]=Math.floor(i*256/area);
    change(j,1);
  }
  tile=ranks;
  return ranks;
}
