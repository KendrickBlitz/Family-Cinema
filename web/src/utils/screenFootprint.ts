import { Vector3, type PerspectiveCamera, type Object3D } from 'three';
import type { ScreenFrame } from './screenTransport';

// Evaluate the *projected* screen, including lens, camera pose, letterboxing
// and crop. UV repeats describe which fraction of the source is on screen.
export class ScreenFootprint {
  private readonly frame:ScreenFrame;
  constructor(frame:ScreenFrame){this.frame=frame;}
  private corners = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  private sourceW = 0;
  private sourceH = 0;
  private candidate = 1;
  private since = 0;
  private ratio = 1;
  private hiddenAt = -1;
  width = 0;
  height = 0;
  projectedWidth = 0;
  projectedHeight = 0;

  reset() {
    this.sourceW = this.sourceH = this.width = this.height = 0;
    this.hiddenAt = -1;
  }

  update(camera: PerspectiveCamera, screen: Object3D, viewportW: number, viewportH: number,
    w: number, h: number, repeatX: number, repeatY: number, now: number) {
    camera.updateMatrixWorld();
    screen.updateMatrixWorld();
    let minX=Infinity, maxX=-Infinity, minY=Infinity, maxY=-Infinity;
    for (let i=0;i<4;i++) {
      const p=this.corners[i].set((i&1 ? .5 : -.5)*this.frame.width,(i&2 ? .5 : -.5)*this.frame.height,0);
      p.applyMatrix4(screen.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
      if (p.z >= -camera.near) return this.hidden(now);
      p.applyMatrix4(camera.projectionMatrix);
      minX=Math.min(minX,p.x); maxX=Math.max(maxX,p.x);
      minY=Math.min(minY,p.y); maxY=Math.max(maxY,p.y);
      p.set(p.x*viewportW*.5, p.y*viewportH*.5, 0);
    }
    if (minX>=1 || maxX<=-1 || minY>=1 || maxY<=-1) return this.hidden(now);
    this.hiddenAt=-1;
    const [a,b,c,d]=this.corners;
    this.projectedWidth=(a.distanceTo(b)+c.distanceTo(d))*.5;
    this.projectedHeight=(a.distanceTo(c)+b.distanceTo(d))*.5;
    // Preserve source aspect in the intermediate surface. Local anisotropic
    // minification is handled per fragment, especially on the far side.
    const sx=this.projectedWidth/(repeatX*w);
    const sy=this.projectedHeight/(repeatY*h);
    const desired=Math.min(2, Math.max(.125, Math.sqrt(sx*sy)));
    const scale=Math.round(desired*32)/32;
    if (w!==this.sourceW || h!==this.sourceH) {
      this.sourceW=w; this.sourceH=h;
      this.ratio=Math.min(1,scale);
      this.candidate=scale;
      this.since=now;
    }
    // Never resize the surface on every frame of camera movement.
    if (scale!==this.candidate) {
      this.candidate=scale;
      this.since=now;
    }
    if (now-this.since>=320 && (Math.abs(scale-this.ratio)>=.0625 ||
        (scale<=1)!==(this.ratio<=1))) this.ratio=scale;
    this.width=Math.max(1,Math.round(w*this.ratio));
    this.height=Math.max(1,Math.round(h*this.ratio));
    return true;
  }

  private hidden(now:number) {
    if (this.hiddenAt<0) this.hiddenAt=now;
    return false;
  }

  expired(now:number) { return this.hiddenAt>=0 && now-this.hiddenAt>650; }
}
