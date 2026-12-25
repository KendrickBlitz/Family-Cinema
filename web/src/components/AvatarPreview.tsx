import {Face} from './FriendPortrait';
import {portrait as resolvePortrait} from '../utils/avatarTones';
import {detailKeys} from '../utils/avatarPreferences';
import {useLayoutEffect, useRef, useState} from 'react';
import {MoveHorizontal, Sparkles} from 'lucide-react';
import * as THREE from 'three';
import type {FanAvatar} from '../types';
import {animateAvatar, createAvatarModels, updateAvatarAppearance} from '../utils/theaterAvatar';

const views=['正面','侧面','背面'] as const;


// Seat and character rotate about the same axis. The real room's rig owns
// the uniform, emblems, accessories and gesture, including asynchronous art.
function studio(host:HTMLDivElement, renderer:THREE.WebGLRenderer, poseDone:()=>void,portrait:boolean,kitView:boolean) {
  const scene=new THREE.Scene();
  const camera=new THREE.OrthographicCamera(-1,1,1,-1,.1,16);
  const pivot=new THREE.Group();
  scene.add(pivot,new THREE.HemisphereLight('#fff2ed','#d6c7c4',1.42));
  for(const [x,y,z,color,power] of [
    [3,5,-4,'#fff6e7',2.15],[-4,2,-3,'#c3dfff',1.02],[-1,3,3,'#cae6ff',3.3]
  ] as const){
    const key=new THREE.DirectionalLight(color,power);
    key.position.set(x,y,z);
    scene.add(key);
  }
  const seat=(r:number,h:number,y:number,color:string)=>{
    const mesh=new THREE.Mesh(new THREE.CylinderGeometry(r,r-.006,h,48),
      new THREE.MeshStandardMaterial({color,roughness:.78}));
    mesh.position.y=y;
    pivot.add(mesh);
    return mesh;
  };
  const stool=[seat(.268,.263,-.18,'#334357'),seat(.281,.053,-.034,'#52657a'),
    seat(.248,.036,-.315,'#222a36')];
  let frame=0,disposed=false,angle=0,target=0,previous=0,cheer=-1;
  let held=false,zoom=Number(portrait),goal=zoom;
  let person:string|undefined;
  const models=createAvatarModels(undefined,request);
  let rig:ReturnType<typeof models.create>|undefined;
  const {domElement:canvas}=renderer;
  canvas.style.cssText='display:block;width:100%;height:100%;pointer-events:none';
  host.appendChild(canvas);
  const canAnimate=()=>!host.closest('[data-motion="false"]');
  function request(){
    if(!disposed&&!frame&&!document.hidden)frame=requestAnimationFrame(draw);
  }
  function draw(now:number){
    frame=0;
    if(!rig||!host.clientWidth||!host.clientHeight)return;
    const dt=Math.max(0,Math.min(.06,(now-previous)*.001));
    previous=now;
    const age=held ? 660 : cheer<0 ? -1 : Math.max(0,now-cheer);
    if(age>=2990){
      cheer=-1;
      poseDone();
    }
    // A little extra headroom during the wave keeps both batons in view.
    const fade=THREE.MathUtils.smoothstep;
    const lift=cheer<0?0:fade(age,0,280)*(1-fade(age,2200,2950));
    const focus=THREE.MathUtils.damp(zoom,goal,16,dt);
    zoom=Math.abs(focus-goal)<.002?goal:focus;
    const tight=zoom*(1-lift);
    const y=THREE.MathUtils.lerp(.305,kitView ? .505 : .715,tight)+.126*lift;
    const halfHeight=Math.max(THREE.MathUtils.lerp(.741,kitView ? .51 : .32,tight)+.165*lift,
      (.275+.26*lift)*host.clientHeight/host.clientWidth);
    camera.top=halfHeight;
    camera.bottom=-halfHeight;
    camera.right=halfHeight*host.clientWidth/host.clientHeight;
    camera.left=-camera.right;
    camera.position.set(0,y+.48,-6);
    camera.lookAt(0,y,0);
    camera.updateProjectionMatrix();
    angle=THREE.MathUtils.damp(angle,target,14,dt);
    if(Math.abs(angle-target)<.002)angle=target;
    pivot.rotation.y=angle;
    // Use a fixed, open-eyed resting pose. A stopped loop must never leave
    // the eyelids shut or arms half way up a gesture.
    if(cheer>=0)animateAvatar(rig,held?2:dt,age,0,0,0,false,{type:'cheer',startedAt:0});
    else animateAvatar(rig,2,500,0,0,0,false);
    renderer.render(scene,camera);
    if((cheer>=0&&!held)||angle!==target||zoom!==goal)request();
  }
  const resize=new ResizeObserver(()=>{
    if(!host.clientWidth||!host.clientHeight)return;
    renderer.setDrawingBufferSize(host.clientWidth,host.clientHeight,Math.min(devicePixelRatio||1,2));
    request();
  });
  resize.observe(host);
  document.addEventListener('visibilitychange',request);
  canvas.addEventListener('webglcontextrestored',request);
  return {
    dress(avatar:FanAvatar,identity:string,seat?:number,printName?:string){
      if(!rig||person!==identity){
        rig?.group.removeFromParent();
        rig?.dispose();
        person=identity;
        rig=models.create(identity);
        rig.setDetail(1,false);
        rig.group.position.z=.17;
        pivot.add(rig.group);
      }
      updateAvatarAppearance(rig,avatar,seat,printName);
      request();
    },
    zoom(near:boolean){
      goal=Number(near);
      if(!canAnimate())zoom=goal;
      previous=performance.now();
      request();
    },
    rotate(dx:number){
      angle+=dx*Math.PI/Math.max(94,host.clientWidth*.44);
      target=angle;
      request();
    },
    face(i:number){
      const delta=i*Math.PI/2-angle;
      target=angle+Math.atan2(Math.sin(delta),Math.cos(delta));
      if(!canAnimate())angle=target;
      previous=performance.now();
      request();
    },
    cheer(){
      if(held){
        held=false;
        cheer=-1;
        request();
        return 'idle' as const;
      }
      held=!canAnimate();
      cheer=previous=performance.now();
      request();
      return held?'held':'playing';
    },
    dispose(){
      disposed=true;
      resize.disconnect();
      document.removeEventListener('visibilitychange',request);
      canvas.removeEventListener('webglcontextrestored',request);
      cancelAnimationFrame(frame);
      rig?.dispose();
      models.dispose();
      for(const mesh of stool){mesh.geometry.dispose();mesh.material.dispose()}
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}

export function AvatarPreview({avatar,identity,portrait,seat,printName,kitView=false}:{kitView?:boolean;avatar:FanAvatar;identity:string;portrait:boolean;seat?:number;printName?:string}){
  const host=useRef<HTMLDivElement>(null);
  const stage=useRef<ReturnType<typeof studio>|null>(null);
  const drag=useRef<{id:number;x:number}|null>(null);
  const [near,setNear]=useState(portrait);
  useLayoutEffect(()=>{setNear(portrait)},[portrait]);
  const [failed,setFailed]=useState(false);
  const [view,setView]=useState(0);
  const [gesture,setGesture]=useState<'idle'|'held'|'playing'>('idle');
  useLayoutEffect(()=>{
    if(!host.current)return;
    let renderer:THREE.WebGLRenderer;
    try{renderer=new THREE.WebGLRenderer({alpha:true,antialias:true})}
    catch{setFailed(true);return}
    const active=studio(host.current,renderer,()=>setGesture('idle'),near,kitView);
    stage.current=active;
    return ()=>{stage.current=null;active.dispose()};
  },[]);
  useLayoutEffect(()=>{stage.current?.zoom(near)},[near]);
  // A room update can create an equivalent dressed avatar object every tick.
  // Only changes to the visible outfit or identity should wake the studio.
  useLayoutEffect(()=>{stage.current?.dress(avatar,identity,seat,printName)},[identity,seat,printName,avatar.teamId,avatar.accessory,
    avatar.hairStyle,avatar.jacketColor,avatar.glowstickColor,avatar.badgeText,avatar.skinTone,avatar.faceShape,
    avatar.hairColor,avatar.eyes,avatar.brows,avatar.mouth,avatar.eyeSpacing,avatar.eyeHeight,
    avatar.art,avatar.doodle,avatar.irisColor,avatar.beard,avatar.eyeSize,avatar.mouthHeight,avatar.glassesSize,avatar.eyewear,avatar.headwear,...detailKeys.map(key=>avatar[key])]);
  return <div className="av-preview" aria-label="人物预览" role="group">
    <div className="av-stage">
      <div ref={host} role="img" aria-label="影院中的人物造型"
      onPointerDown={e=>{
        if(e.button!==0||!e.isPrimary)return;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.style.cursor='grabbing';
        drag.current={id:e.pointerId,x:e.clientX};
      }}
      onPointerMove={e=>{
        if(drag.current?.id!==e.pointerId)return;
        const dx=e.clientX-drag.current.x;
        if(dx!==0){drag.current.x=e.clientX;stage.current?.rotate(dx);setView(-1)}
      }}
      onLostPointerCapture={e=>{
        if(drag.current?.id===e.pointerId){drag.current=null;e.currentTarget.style.cursor='grab'}
      }}/>
      {failed?<div className="av-fallback">
        <Face {...resolvePortrait(avatar)} jacket={avatar.jacketColor} accent={avatar.glowstickColor} art={avatar.art} doodle={avatar.doodle}/>
        <span>静态头像预览 · 仍可调整造型</span>
      </div>:<>
        <div className="av-crop" role="group" aria-label="取景">
          <button type="button" aria-pressed={near} onClick={()=>setNear(true)}>{kitView?'队服':'特写'}</button>
          <button type="button" aria-pressed={!near} onClick={()=>setNear(false)}>全身</button>
        </div>
        <button type="button" className="av-cheer" disabled={gesture==='playing'}
          onClick={()=>setGesture(stage.current?.cheer()??'idle')}>
          <Sparkles size={12}/>{gesture==='held'?'收起':'应援'}
        </button>
      </>}
    </div>
    {!failed&&<div className="av-angles" role="group" aria-label="预览方向">
      <MoveHorizontal size={15} aria-label="拖动转身" />
      {views.map((v,i)=><button type="button" key={v} aria-pressed={view===i}
        onClick={()=>{setView(i);stage.current?.face(i)}}>{v}</button>)}
    </div>}
  </div>;
}
