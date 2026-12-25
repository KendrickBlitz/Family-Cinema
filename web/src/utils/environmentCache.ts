import { Box3, Frustum, Matrix4, Quaternion, Vector3, type PerspectiveCamera } from 'three';

// Never cache the movie, captions or UI. An unchanged light field can serve
// several display refreshes, even when the movie is playing at full rate.
export class EnvironmentCache {
  private revision=-1;
  private position=new Vector3();
  private rotation=new Quaternion();
  private fov=0;
  private aspect=0;
  private shift=0;
  private width=0;
  private height=0;
  private lighting:unknown;

  invalidate(){ this.revision=-1; }

  reuse(camera:PerspectiveCamera, size:Vector3, revision:number|undefined, lighting:unknown){
    if(revision===undefined){
      this.invalidate();
      return false;
    }
    if(this.revision===revision && this.lighting===lighting &&
       this.width===size.x && this.height===size.y &&
       this.position.equals(camera.position) && this.rotation.equals(camera.quaternion) &&
       this.fov===camera.fov && this.aspect===camera.aspect &&
       this.shift===camera.projectionMatrix.elements[9])return true;
    this.revision=revision;
    this.lighting=lighting;
    this.width=size.x;
    this.height=size.y;
    this.position.copy(camera.position);
    this.rotation.copy(camera.quaternion);
    this.fov=camera.fov;
    this.aspect=camera.aspect;
    this.shift=camera.projectionMatrix.elements[9];
    return false;
  }
}

// The old per-frame delta threshold detected the same movement differently
// at 60 and 280 Hz. Test the residual to the target instead, and snap only
// the final subpixel tail so that an idle pose stays exactly reproducible.
export function settleCamera(camera:PerspectiveCamera, position:Vector3, rotation:Quaternion,
  fov:number, dt:number, height:number, shift=0,directShift=false){
  const pixels=Math.max(1,height)/(2*Math.tan(camera.fov*Math.PI/360));
  const eps=.025/pixels;
  const angle=1-Math.abs(camera.quaternion.dot(rotation));
  const distance=camera.position.distanceToSquared(position);
  const df=Math.abs(camera.fov-fov);
  const current=camera.view?.enabled ? -camera.view.offsetY : 0;
  const delta=shift-current;
  if(df>0)
    camera.fov=df*Math.PI/180<eps ? fov : fov+(camera.fov-fov)*Math.exp(-9*dt);
  // Use a normalized view so a resize doesn't change the lens offset.
  if(delta!==0){
    const next=directShift||Math.abs(delta)*height<.025 ? shift : shift-delta*Math.exp(-7.7*dt);
    if(next===0)camera.clearViewOffset();
    else camera.setViewOffset(camera.aspect,1,0,-next,camera.aspect,1);
  }else if(df>0)camera.updateProjectionMatrix();
  if(distance<eps*eps*.25) camera.position.copy(position);
  else camera.position.lerp(position,1-Math.exp(-6.3*dt));
  if(angle<eps*eps/8)camera.quaternion.copy(rotation);
  else camera.quaternion.slerp(rotation,1-Math.exp(-7.7*dt));
  return Math.abs(delta)*height>.5 || distance*pixels*pixels>.25 || angle*pixels*pixels>.03125 || df*Math.PI/180*pixels>.5;
}

// Include the full seated animation envelope, raised wands and name plates.
// An off-camera guest must not force a full background redraw at monitor Hz.
export class AudienceVisibility {
  private frustum=new Frustum();
  private clip=new Matrix4();
  private bounds=new Box3();
  update(camera:PerspectiveCamera){
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.clip.multiplyMatrices(
      camera.projectionMatrix,camera.matrixWorldInverse));
  }
  intersects(p:Vector3){
    this.bounds.min.set(p.x-1.1,p.y-.55,p.z-1.1);
    this.bounds.max.set(p.x+1.1,p.y+1.85,p.z+1.1);
    return this.frustum.intersectsBox(this.bounds);
  }
}
