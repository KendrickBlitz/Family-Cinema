// Bundle with esbuild and evaluate in a WebGL2 test page. Readback is test-only.
import * as THREE from 'three';
import { bindCinemaTexture, CinemaCanvasTexture } from '../src/utils/cinemaVideoTexture';
import { createScreenLight } from '../src/utils/screenLight';
import { lightDefaults } from '../src/hooks/useScreenLight';

export function verifyScreenColors() {
  const renderer = new THREE.WebGLRenderer({antialias:false,preserveDrawingBuffer:true});
  const gl = renderer.getContext(), w=256, h=144;
  renderer.setSize(w,h);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const camera = new THREE.OrthographicCamera(-1,1,1,-1,0,2);
  camera.position.z=1;
  const geometry = new THREE.PlaneGeometry(2,2);
  const scale = new THREE.Vector3(1,1,1);
  const canvas = document.createElement('canvas');
  canvas.width=w; canvas.height=h;
  const ctx = canvas.getContext('2d',{alpha:false});
  const frames = [
    ['black','#000000'], ['gray','#808080'], ['split','#d22c18','#167cd4'],
    ['white flash','#ffffff'], ['dark','#161414'], ['reverse','#2375ff','#ff5823'],
    ['green','#179544'], ['dark gray','#0b0b0b']
  ];
  const check=(condition,why)=>{if(!condition)throw Error(why)};
  function sequence(native) {
    const texture=native?new CinemaCanvasTexture(canvas):new THREE.CanvasTexture(canvas);
    const material=new THREE.MeshBasicMaterial({toneMapped:false,fog:false});
    if(native)bindCinemaTexture(material,texture);
    else {
      texture.colorSpace=THREE.SRGBColorSpace;
      texture.generateMipmaps=false;
      texture.minFilter=THREE.LinearFilter;
      material.map=texture;
    }
    const mesh=new THREE.Mesh(geometry,material);
    const field=createScreenLight(renderer);
    const result=[];
    for(const [name,left,right] of frames){
      ctx.fillStyle=left;ctx.fillRect(0,0,w,h);
      if(right){ctx.fillStyle=right;ctx.fillRect(w/2,0,w/2,h)}
      texture.needsUpdate=true;
      const targets=[];
      const render=renderer.render;
      renderer.render=function(...args){
        render.apply(this,args);
        const target=renderer.getRenderTarget();
        const pixels=new Uint8Array(4*target.width*target.height);
        renderer.readRenderTargetPixels(target,0,0,target.width,target.height,pixels);
        targets.push(pixels);
      };
      try{field.update(texture,scale,1000+result.length*100,1,lightDefaults,false)}
      finally{renderer.render=render}
      check(targets.length===2,'missing light pass');
      renderer.render(mesh,camera);
      const screen=new Uint8Array(4*w*h);
      gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,screen);
      check(gl.getError()===gl.NO_ERROR,'WebGL error');
      const expected=ctx.getImageData(0,0,w,h).data;
      result.push({name,screen,expected,patches:targets[0],room:targets[1]});
    }
    field.dispose();texture.dispose();material.dispose();
    return result;
  }
  const maxDiff=(a,b)=>a.reduce((n,v,i)=>Math.max(n,Math.abs(v-b[i])),0);
  try{
    const reference=sequence(false);
    const actual=sequence(true);
    const delta=actual.map(({name,screen,expected,patches,room},i)=>({
      name,source:maxDiff(screen,expected),previous:maxDiff(screen,reference[i].screen),
      patches:maxDiff(patches,reference[i].patches),room:maxDiff(room,reference[i].room)
    }));
    check(maxDiff(actual[0].room,actual[3].room)>30,'missing flash');
    check(delta.every(x=>x.source<=1 && x.previous<=2 && x.patches<=2 && x.room<=3),JSON.stringify(delta));
    return delta;
  }finally{geometry.dispose();renderer.dispose()}
}
