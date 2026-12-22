import * as THREE from 'three';
import {createScenePass} from '../src/utils/scenePass';

// Exercise the real room compositor using 128 steps, 0..1 nit. Simulate
// the exposure for a 480-nit desktop, without changing Windows settings.
export function roomRamp(){
  const renderer=new THREE.WebGLRenderer({antialias:true});
  const w=1024,h=64;
  renderer.setSize(w,h,false);
  renderer.toneMapping=THREE.LinearToneMapping;
  renderer.toneMappingExposure=80/480;
  const pass=createScenePass(renderer);
  const camera=new THREE.PerspectiveCamera(),scene=new THREE.Scene();
  const screen=new THREE.Mesh(new THREE.PlaneGeometry(),new THREE.MeshBasicMaterial());
  screen.visible=false;
  const captions=new THREE.Group();
  const chart=new THREE.Mesh(new THREE.PlaneGeometry(2,2),new THREE.ShaderMaterial({
    vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:`void main(){
      gl_FragColor=vec4(vec3(floor(gl_FragCoord.x/8.)/127./80.),1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`
  }));
  chart.frustumCulled=false;
  scene.add(chart,screen,captions);
  const gl=renderer.getContext();
  function draw(room){
    if(!room)renderer.render(scene,camera);
    else if(!pass.render(scene,camera,screen,captions,1,performance.now(),0))throw Error('room unavailable');
    const pixels=new Uint8Array(w*h*4);
    gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    return pixels;
  }
  function measure(bytes){
    const levels=Array(128).fill(0);
    for(let i=0;i<w*h;i++){
      const v=bytes[i*4]/255;
      const n=480*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
      levels[(i%w)>>3]+=n/(8*h);
    }
    return {steps:new Set(levels.map(n=>n.toFixed(5))).size,black:levels[0],
      rmse:Math.sqrt(levels.reduce((sum,n,i)=>sum+(n-i/127)**2,0)/128)};
  }
  try{
    const direct=measure(draw(false)),fresh=draw(true),cached=draw(true);
    return {direct,precision:pass.precision,room:measure(fresh),stable:fresh.every((v,i)=>v===cached[i])};
  }finally{
    for(const obj of [chart,screen]){obj.geometry.dispose();obj.material.dispose()}
    pass.dispose();renderer.dispose();
  }
}
