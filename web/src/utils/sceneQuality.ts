export const sceneModes = { performance:'性能', balanced:'均衡', fine:'精致', ultra:'极致', smaa:'SMAA' } as const;
export type SceneMode = keyof typeof sceneModes;
export type SceneState = 'direct' | 'still' | 'protected' | 'limited' | 'unsupported' | 'scaled' | 'loading' | 'smaa';
export function readSceneMode(value:unknown):SceneMode {
  return typeof value==='string' && Object.hasOwn(sceneModes,value) ? value as SceneMode : 'balanced';
}

// Constrain the extra multisampled color and depth surfaces independently
// of both the drawing buffer and the source video resolution.
export function sceneScale(mode:SceneMode, w:number, h:number, limit:number) {
  if (w<2 || h<2 || mode==='balanced' || mode==='smaa') return 1;
  if (mode==='performance') return Math.max(w,h)*.75<=limit ? .75 : 1;
  const pixels=w*h, side=Math.max(w,h);
  if(mode==='ultra' && pixels*2.25<=5_200_000 && side*1.5<=limit)return 1.5;
  return pixels*1.5625<=5_200_000 && side*1.25<=limit ? 1.25 : 1;
}

export class SceneBudget {
  state:SceneState='direct';
  private mode:SceneMode='balanced';
  private stillSince=0;
  private windowStart=0;
  private frames=0;
  private slow=0;
  private last=0;
  private scale=1;
  private cap=1.5;
  private retryAt=0;

  reset(){
    this.mode='balanced';
    this.cap=1.5;
    this.last=this.retryAt=this.frames=this.slow=this.windowStart=0;
    this.scale=1;
    this.state='direct';
  }

  update(mode:SceneMode, now:number, target:number, moving:boolean, bypass:boolean){
    if (bypass || mode==='balanced') {
      if (this.mode!=='balanced') this.reset();
      this.state=bypass && mode!=='balanced'?'protected':'direct';
      return 1;
    }
    if(this.mode!==mode){
      this.reset();
      this.mode=mode;
      this.stillSince=this.windowStart=now;
    }
    if(target===1 && mode!=='smaa'){ this.state='limited'; return this.scale=1; }
    const elapsed=now-this.last;
    if(moving) this.stillSince=now;
    this.last=now;
    // Ignore a single long frame (shader compilation, seeking or resizing).
    // Require persistent missed frames before shedding a tier. Avoid bouncing
    // between tiers on hardware unable to keep up with the requested setting.
    this.frames++;
    if (this.frames>1 && elapsed>20) this.slow++;
    if (now-this.windowStart>=900) {
      if(this.slow>=Math.max(4,this.frames*.18)){
        this.cap=this.scale===1.5 ? 1.25 : 1;
        this.retryAt=now+15000;
      }else if (now>=this.retryAt && this.slow<=1){
        this.cap=1.5;
      }
      this.windowStart=now;
      this.frames=this.slow=0;
    }
    if (mode==='smaa'){
      this.state=now<this.retryAt?'limited':'smaa';
      return this.scale=1;
    }
    if (target<1){this.state='scaled';return this.scale=target;}
    if (moving || now-this.stillSince<800){
      this.state='still';return this.scale=1;
    }
    this.scale=Math.min(this.cap,target);
    this.state=this.scale<target?'limited':'scaled';
    return this.scale;
  }
}

// On a high-refresh display skip only duplicate draws while the camera is
// still. A new decoded frame, source change or camera movement always wins.
export class RepeatFrameBudget {
  private last=-Infinity;
  private id=-1;
  private version=-1;
  skip(now:number,id:number,version:number,moving:boolean) {
    if(!moving && id===this.id && version===this.version && now-this.last<7.6)return true;
    this.id=id;
    this.version=version;
    this.last=now;
    return false;
  }
}
