// Only the gain of the screen's highlight pass is adjusted. No SDR pixel
// buffers leave the GPU beyond the small existing metering readback.
export class HdrAiAnalyzer {
  mode:'idle'|'model'|'stats'='idle';
  private gain=1;
  private mean=0;
  private last=-Infinity;

  reset(){
    this.gain=1;
    this.mode='idle';
    this.mean=0;
    this.last=-Infinity;
  }

  update(luma:ArrayLike<number>,width:number,height:number,nowMs:number):number{
    const n=width*height;
    if(!Number.isFinite(nowMs)||!Number.isInteger(width)||!Number.isInteger(height)||
        width<1||height<1||luma.length!==n||n>65536){
      this.reset();
      return 1;
    }
    if(nowMs<this.last||nowMs-this.last>600)this.reset();
    if(nowMs-this.last<100)return this.gain;
    let sum=0,sq=0,edge=0,bright=0,prev=0;
    for(let i=0;i<n;i++){
      const v=luma[i];
      if(!Number.isFinite(v)){
        this.reset();
        return 1;
      }
      const x=Math.min(1,Math.max(0,v));
      sum+=x;
      sq+=x*x;
      bright+=Math.max(x-.6,0);
      if(i%width)edge+=Math.abs(x-prev);
      prev=x;
    }
    const m=sum/n,s=Math.sqrt(Math.max(0,sq/n-m*m));
    const e=edge/Math.max(1,n-height),b=bright/n;
    // Ridge fit to AGCM neutral highlight contrast in stops. Trained on
    // synthetic 32x18 grey scenes by tools/hdr-ai/train.py. Outside that
    // domain use only the high-APL safety rule.
    const useModel=width===32&&height===18&&s>.005&&e<.45;
    this.mode=useModel?'model':'stats';
    const stops=useModel?1.99290169-.0705966*m+.09608219*s-.11972953*e
      -.33198631*b+.18900822*m*m+.24474262*e*s+.11138381*s*s:1.9963878;
    const predicted=Math.max(.92,Math.min(1.08,2**(stops-1.9963878)));
    const cap=1-Math.min(.75,Math.max(m-.28,0)*.8+b*.85);
    const target=cap*predicted;
    const cut=Math.abs(m-this.mean)>.23;
    const alpha=cut?1:1-Math.exp(-(nowMs-this.last)/(target<this.gain?120:450));
    this.gain+=(target-this.gain)*alpha;
    this.last=nowMs;
    this.mean=m;
    return this.gain;
  }
}
