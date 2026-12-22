// Low-frequency reciprocal transport. The fine polar shadow test remains
// separate. Two spectral bands share transmittance and the same ray graph.
// See scripts/standby-rhrc.py for the square-grid reference implementation.
const n=32, area=n*n, stride=n+1, leaves=n*stride*3;
export const fieldSize=n;
function topology(){
  const edges:number[]=[],weights:number[]=[];
  const bases=[0];
  let size=leaves;
  for(let s=2;s<=n;s*=2){
    bases.push(size);
    size+=(n/s)*(2*s+1)*stride;
  }
  let cone=Array.from({length:n*2+1},(_,i)=>
    Math.atan(Math.min(1,(i-n+.5)/n))-Math.atan(Math.max(-1,(i-n-.5)/n)));
  for(let s=n;s>1;s/=2){
    const parent=bases.pop()!,child=bases[bases.length-1],next=Array(s+1).fill(0);
    for(let i=-s;i<=s;i++){
      const count=i%2?2:1;
      for(let j=0;j<count;j++){
        const l=Math.floor(i/2)+j,r=i-l;
        next[l+s/2]+=cone[i+s]/count;
        for(let x=0;x<n/s;x++)for(let y=0;y<stride;y++){
          const mid=(y+l+stride)%stride;
          edges.push(parent+(x*(2*s+1)+i+s)*stride+y,
            child+(2*x*(s+1)+l+s/2)*stride+y,
            child+((2*x+1)*(s+1)+r+s/2)*stride+mid);
          weights.push(1/count,cone[i+s]/count);
        }
      }
    }
    cone=next;
  }
  return {edges:new Uint16Array(edges),weights:new Float32Array(weights),cone,size};
}
let graph:ReturnType<typeof topology>|undefined;
export class ReciprocalField {
  private graph=graph??=topology();
  // T, F_c, F_w, R_c, R_w, dF_c, dF_w, dR_c, dR_w
  private values=new Float32Array(this.graph.size*9);
  depth=new Float32Array(area);
  light=new Float32Array(area*2);
  result=new Float32Array(area*2);
  // Preserve rays terminating on the black guard row, but never return light from it.
  private trans=new Float32Array(area+1);
  solve(){
    for(let i=0;i<area;i++)this.trans[i]=Math.exp(-.5*this.depth[i]);
    this.result.fill(0);
    this.sweep(1,n);
    this.sweep(n,1);
    return this.result;
  }
  private sweep(dx:number,dy:number){
    const {edges,weights,cone}=this.graph,a=this.values,t=this.trans,e=this.light;
    a.fill(0);
    for(let x=0;x<n;x++)for(let d=-1;d<=1;d++)for(let y=0;y<stride;y++){
      const end=(y+d+stride)%stride;
      const u=y===n?area:x*dx+y*dy,v=end===n?area:x*dx+end*dy;
      const i=((3*x+d+1)*stride+y)*9;
      a[i]=t[u]*t[v];
      for(let c=0;c<2;c++){
        const f=u===area?0:t[u]*e[2*u+c],r=v===area?0:t[v]*e[2*v+c];
        a[i+1+c]=.5*(f*t[v]+r);
        a[i+3+c]=.5*(r*t[u]+f);
      }
    }
    // Assemble long rays from contiguous half rays. Odd slopes average
    // both possible joins so edges do not jump between adjacent rows.
    for(let j=edges.length-3,k=weights.length-2;j>=0;j-=3,k-=2){
      const p=edges[j]*9,l=edges[j+1]*9,r=edges[j+2]*9,w=weights[k];
      a[p]+=w*a[l]*a[r];
      for(let c=1;c<=2;c++){
        a[p+c]+=w*(a[r+c]+a[l+c]*a[r]);
        a[p+c+2]+=w*(a[l+c+2]+a[r+c+2]*a[l]);
      }
    }
    // Adjoint traversal: send energy back along exactly the same joins.
    for(let j=0,k=0;j<edges.length;j+=3,k+=2){
      const p=edges[j]*9,l=edges[j+1]*9,r=edges[j+2]*9,w=weights[k],omega=weights[k+1];
      for(let c=1;c<=2;c++){
        const df=w*a[p+c+4],dr=w*a[p+c+6];
        a[l+c+4]+=df*a[r]+omega*a[r+c+2];
        a[r+c+6]+=dr*a[l]+omega*a[l+c];
        a[r+c+4]+=df;a[l+c+6]+=dr;
      }
    }
    for(let x=0;x<n;x++)for(let d=-1;d<=1;d++)for(let y=0;y<stride;y++){
      const end=(y+d+stride)%stride;
      const u=y===n?area:x*dx+y*dy,v=end===n?area:x*dx+end*dy;
      const i=((3*x+d+1)*stride+y)*9,omega=.5*cone[d+1];
      for(let c=0;c<2;c++){
        const df=a[i+5+c],dr=a[i+7+c];
        if(u<area)this.result[2*u+c]+=.5*t[u]*(df*t[v]+dr+(v<area?omega*t[v]*e[2*v+c]:0));
        if(v<area)this.result[2*v+c]+=.5*t[v]*(dr*t[u]+df+(u<area?omega*t[u]*e[2*u+c]:0));
      }
    }
  }
  // Splat reflected radiance from each lit strip. The animated emitters
  // themselves never enter this field, so their direct light isn't repeated.
  update(ends:Float32Array,finish:Float32Array){
    this.depth.fill(.046);this.light.fill(0);
    for(let j=0;j<ends.length;j+=4){
      const x=(ends[j]+ends[j+2])*9+15.5,y=(ends[j+1]+ends[j+3])*9+15.5;
      const ix=Math.floor(x),iy=Math.floor(y),hue=finish[j+2];
      for(let a=ix;a<=ix+1;a++)for(let b=iy;b<=iy+1;b++){
        if(a<0||b<0||a>=n||b>=n)continue;
        const i=b*n+a,w=(1-Math.abs(x-a))*(1-Math.abs(y-b));
        const density=w*finish[j+3]*Math.min(1,finish[j]*220);
        const energy=density*finish[j+1]*finish[j+1];
        this.depth[i]+=.32*density;
        this.light[2*i]+=energy*(1-hue);
        this.light[2*i+1]+=energy*hue;
      }
    }
    this.solve();
  }
}

// Hysteresis based on delivered frame intervals; independent of monitor Hz.
// Long sleeps and single stalls cannot trigger a quality switch.
export class StandbyBudget {
  level=0;
  private slow=0;
  private fast=0;
  observe(dt:number){
    if(dt<=0||dt>.12){this.slow=this.fast=0;return}
    this.slow=Math.max(0,this.slow+(dt>.023?dt:-dt*.75));
    this.fast=Math.max(0,this.fast+(dt<.020?dt:-dt*3));
    if(this.slow>1.8 && this.level<2){this.level++;this.fast=this.slow=0}
    if(this.fast>9 && this.level>0){this.level--;this.fast=this.slow=0}
  }
}
