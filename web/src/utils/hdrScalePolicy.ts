// Keep the camera threshold and overload lockouts independent. An engine
// can fail without making the inexpensive FP16 reconstruction unavailable.
export class HdrScalePolicy{
  private enlarged=false;
  private retry=0;
  private readySince=-1;
  private slow=0;
  private spatialRetry=0;
  private catchUpAt=-1;
  enter(fit:number,now:number){
    this.enlarged=fit>=(this.enlarged?1.055:1.12);
    if(!this.enlarged)this.readySince=-1;
    return this.enlarged&&now>=this.spatialRetry;
  }
  canRun(now:number){
    if(!this.enlarged||now<this.retry||now<this.spatialRetry)return false;
    if(this.readySince<0)this.readySince=now;
    return now-this.readySince>=400;
  }
  resetExchange(){this.catchUpAt=-1}
  // Once the first GPU result exists, allow one or two render ticks for
  // it to catch the already visible fallback. Never move the clock back.
  exchange(now:number,input:number,last:number,completed:number|undefined,active:boolean){
    if(completed!==undefined&&completed>=last&&(completed>last||input===last)){
      this.resetExchange();
      return 'present';
    }
    if(!active&&completed===undefined&&this.catchUpAt<0)return 'base';
    if(this.catchUpAt<0)this.catchUpAt=now;
    return now-this.catchUpAt<45?'wait':'drop';
  }
  suspend(now:number,unsupported=false){
    this.readySince=-1;
    this.slow=0;
    this.retry=Math.max(this.retry,now+(unsupported?60000:20000));
  }
  observe(ms:number,now:number,ai:boolean){
    this.slow=ms>17?this.slow+1:0;
    if(this.slow<3)return false;
    if(!ai)this.spatialRetry=now+20000;
    this.suspend(now);
    return true;
  }
}
