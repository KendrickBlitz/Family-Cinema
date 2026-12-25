// Local-only fixture. Use the same meshes, pose solver and team data as the room.
import React from 'react';
import {createRoot} from 'react-dom/client';
import * as T from 'three';
import {Theater3DStage} from '../src/components/Theater3DStage';
import {readCinemaView} from '../src/utils/cinemaView';
import {createAvatarModels,updateAvatarAppearance,animateAvatar} from '../src/utils/theaterAvatar';
import {applyFavoriteTeam,findFavoriteTeam,favoriteTeams} from '../src/utils/favoriteTeams';
import {kitFor} from '../src/utils/jerseyCuts';
window.issues=[];
window.onerror=m=>window.issues.push(String(m));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const root=document.getElementById('root');
const studio=new T.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true});
studio.setSize(2000,1100);
studio.shadowMap.enabled=true;
studio.shadowMap.type=T.PCFSoftShadowMap;
const scene=new T.Scene();
const camera=new T.OrthographicCamera(-1.36,1.36,.748,-.748,.1,20);
camera.position.set(0,.58,-6);
camera.lookAt(0,.294,0);
scene.add(new T.HemisphereLight('#fff6f2','#ffd9cc',1.43));
function key(x,y,z,color,intensity){
  const light=new T.DirectionalLight(color,intensity);
  light.position.set(x,y,z);scene.add(light);
  return light;
}
const sun=key(3,5,-4,'#fff7eb',2.1);
sun.castShadow=true;
sun.shadow.camera.left=sun.shadow.camera.bottom=-1.95;
sun.shadow.camera.right=sun.shadow.camera.top=1.95;
sun.shadow.normalBias=.003;
sun.shadow.mapSize.set(2048,2048);
sun.shadow.radius=4;
key(-4,2,-3,'#c6deff',.92);
key(-1,3,3,'#fff6eb',2.85);
const shadow=new T.Mesh(new T.PlaneGeometry(20,20),new T.ShadowMaterial({opacity:.13}));
shadow.receiveShadow=true;shadow.rotation.x=-Math.PI/2;shadow.position.y=-.332;scene.add(shadow);
const models=createAvatarModels();
const styles=[0,1,2];
const teams=['navi','tyloo','spirit'];
function outfit(i,casual=false){
  const basic={hairStyle:styles[i],jacketColor:['#377578','#df7354','#6877ae'][i],glowstickColor:'#fff3b7',accessory:i===0?'glasses':'none'};
  return applyFavoriteTeam(basic,casual?undefined:findFavoriteTeam(teams[i]));
}
const ao=document.createElement('canvas');ao.width=ao.height=256;
const ctx=ao.getContext('2d');
const gradient=ctx.createRadialGradient(128,128,8,128,128,128);
gradient.addColorStop(0,'rgba(57,40,31,.44)');
gradient.addColorStop(.48,'rgba(57,40,31,.21)');
gradient.addColorStop(1,'rgba(57,40,31,0)');
ctx.fillStyle=gradient;ctx.fillRect(0,0,256,256);
const pool=new T.MeshBasicMaterial({map:new T.CanvasTexture(ao),transparent:true,depthWrite:false});
const cast=styles.map((_,i)=>{
  const rig=models.create(['L','A','B'][i]);
  rig.setDetail(1,false);
  const pivot=new T.Group();
  pivot.position.set((1-i)*.857,0,0);
  scene.add(pivot);pivot.add(rig.group);
  for(const [z,w,d] of [[-.17,1.01,.93],[-.59,.63,.44]]){
    const patch=new T.Mesh(new T.PlaneGeometry(w,d),pool);
    patch.position.set(0,-.33,z);
    patch.rotation.x=-Math.PI/2;pivot.add(patch);
  }
  const seat=new T.Mesh(new T.CylinderGeometry(.274,.263,.286,64),new T.MeshStandardMaterial({color:'#789790'}));
  const pad=new T.Mesh(new T.CylinderGeometry(.283,.285,.049,64),new T.MeshStandardMaterial({color:'#97b1aa'}));
  pad.position.set(0,-.034,-.17);pivot.add(pad);
  const foot=new T.Mesh(new T.CylinderGeometry(.248,.25,.035,64),new T.MeshStandardMaterial({color:'#3a4b51'}));
  foot.position.set(0,-.316,-.17);pivot.add(foot);
  seat.position.set(0,-.18,-.17);pivot.add(seat);
  pivot.traverse(k=>{if(k.isMesh){k.castShadow=k.material.isMeshStandardMaterial;k.receiveShadow=true}});
  return {pivot,rig};
});
let app;
const members=[3,4,5,9,10,11,12,13,16,17,19,20].map((id,j)=>({seatId:id,userId:String(id),nickname:'Friend'+id,avatar:j===6||j===10?{...outfit(1,true),hairStyle:3,jacketColor:'#7774a5'}:outfit(j%3,j>=5&&j<=7||j===0),
  look:{yaw:j===1?-.35:j===2?.27:0,pitch:0,updatedAt:1}}));
window.show=async name=>{
  if(name==='faces'||name==='hats'){
    const canvas=document.createElement('canvas');
    canvas.width=2000;canvas.height=1100;
    canvas.style.cssText='width:100%;height:100%;display:block';
    root.replaceChildren(canvas);
    const pen=canvas.getContext('2d');
    pen.fillStyle='#f1ede7';pen.fillRect(0,0,2000,1100);
    camera.zoom=1.92;
    camera.position.set(0,.81,-6);
    camera.lookAt(0,.673,0);
    camera.updateProjectionMatrix();
    for(let i=0;i<8;i++){
      const {pivot,rig}=cast[1];
      for(const actor of cast)actor.pivot.visible=actor.pivot===pivot;
      pivot.position.x=0;
      pivot.rotation.y=name==='faces'?.01:i<4?.22:-.43;
      const hats=['band','cap','beanie','none','cap','band','beanie','none'];
      const frames=['square','round','sun','round','sun','none','square','none'];
      const changes={
        hairStyle:i,skinTone:[1,3,0,5,2,4,2,1][i],hairColor:[0,2,5,1,4,3,0,1][i],
        faceShape:[0,1,3,2,2,0,1,3][i],eyes:[0,1,2,3,1,2,0,3][i],brows:i%4,
        mouth:[0,1,2,3,3,1,2,0][i],eyeSpacing:[0,2,-2,-1,1,0,1,0][i],eyeHeight:[0,2,-2,1,0,-1,1,0][i],
        headwear:name==='hats'?hats[i]:'none',eyewear:name==='hats'?frames[i]:'none'
      };
      updateAvatarAppearance(rig,{...outfit(i%3,true),...changes});
      animateAvatar(rig,2,1200,0,0,0,false);
      studio.render(scene,camera);
      pen.drawImage(studio.domElement,520,22,960,1056,500*(i%4),550*Math.floor(i/4),500,550);
    }
    for(const actor of cast)actor.pivot.visible=true;
    camera.position.set(0,.58,-6);
    camera.lookAt(0,.294,0);
    camera.zoom=1;
    camera.updateProjectionMatrix();
    return;
  }
  if(name==='kits'||name==='divisions'||name.includes('-')||name==='marks'){
    const extra=name==='divisions';
    const compare=name==='marks';
    const original=compare?await new T.ImageLoader().loadAsync('./team-logos/cs2-steam.png'):null;
    const [game,view]=compare?['cs2','shirts']:name.split('-');
    const roster=compare?['furia','spirit','tyloo','furia','spirit','tyloo'].map(id=>findFavoriteTeam(id)):
      favoriteTeams.filter(t=>view?t.game===game:(t.game!=='cs2')===extra);
    const cols=compare?3:view?({val:5,lol:5,cs2:9})[game]:extra?6:9;
    const width=compare?340:view?game==='cs2'?215:288:216;
    const height=view?Math.round(width*.91):354;
    const rows=Math.ceil(roster.length/cols);
    // Same wearer and pose for each cell. No external image editing.
    const canvas=document.createElement('canvas');
    canvas.width=56+width*cols;canvas.height=38+height*rows;
    canvas.style.cssText='width:100%;height:100%;display:block';
    root.replaceChildren(canvas);
    const pen=canvas.getContext('2d');
    pen.fillStyle='#efeee8';pen.fillRect(0,0,canvas.width,canvas.height);
    camera.zoom=1;
    camera.updateProjectionMatrix();
    studio.domElement.style.display='';
    for(let j=0;j*3<roster.length;j++){
      for(const [i,{pivot,rig}] of cast.entries()){
        const team=roster[j*3+i]??roster[0];
        pivot.position.x=(1-i)*.857;
        pivot.rotation.y=view==='backs'?Math.PI:view?0:.13;
        updateAvatarAppearance(rig,applyFavoriteTeam({...outfit(0,true),accessory:'none'},team));
        animateAvatar(rig,3,1200,0,0,0,false);
      }
      for(let k=0;k<100&&cast.some(({rig})=>!rig.group.getObjectByName('chestLogo').material.visible);k++)await sleep(20);
      if(cast.some(({rig})=>!rig.group.getObjectByName('chestLogo').material.visible))throw Error('badge missing');
      // Compare the previous square patch on the very same model and pose.
      const restore=[];
      if(compare&&j===0){
        for(const {rig} of cast){
          const material=rig.group.getObjectByName('chestLogo').material;
          const saved=material.map;
          const canvas=document.createElement('canvas');
          canvas.width=canvas.height=256;
          const ctx=canvas.getContext('2d');
          ctx.drawImage(saved.image,0,0);
          ctx.clearRect(16,20,66,66);
          ctx.drawImage(original,20,25,56,56);
          const map=new T.CanvasTexture(canvas);
          map.colorSpace=saved.colorSpace;map.anisotropy=saved.anisotropy;
          material.map=map;
          restore.push(()=>{material.map=saved;map.dispose()});
        }
      }
      studio.render(scene,camera);
      restore.forEach(fn=>fn());
      for(let i=0;i<3;i++){
        const id=j*3+i;
        if(id>=roster.length)break;
        if(roster[id].game==='cs2'){
          const image=cast[i].rig.group.getObjectByName('chestLogo').material.map.image;
          const centre=kitFor(roster[id])[8]==='centre';
          const ctx=image.getContext('2d');
          const pixel=(u,v)=>ctx.getImageData(Math.floor((centre?129:48)+(u*62-30)*(centre?.76:1)),
            Math.floor((centre?165:53)+(v*62-31)*(centre?.76:1)),1,1).data;
          const ink=roster[id].id==='nemiga'?'#fff7ee':kitFor(roster[id])[6];
          // The background and gap between the legs should be transparent.
          for(const [u,v] of [[.05,.05],[.93,.92],[.29,.85]]){
            if(pixel(u,v)[3]>5)throw Error('Opaque Steam backdrop: '+roster[id].id);
          }
          for(const [u,v] of [[.51,.06],[.78,.15],[.36,.34],[.16,.76],[.47,.76]]){
            const p=pixel(u,v);
            if(p[3]<200||[0,1,2].some(i=>Math.abs(p[i]-parseInt(ink.slice(i*2+1,i*2+3),16))>3))
              throw Error('Incomplete Steam print: '+roster[id].id+' '+u+' '+p);
          }
        }
        const x=28+width*(id%cols),y=19+height*Math.floor(id/cols);
        if(view)pen.drawImage(studio.domElement,Math.round(1000+(i-1)*630-246),369,492,353,x,y,width,width*353/492);
        else pen.drawImage(studio.domElement,Math.round(1000+(i-1)*630-317),40,636,914,x,y,216,310);
        pen.textAlign='center';pen.fillStyle='#313844';pen.font='bold 18px Arial';
        const club=roster[id];
        pen.fillText(compare?club.name+(j===0?' · 原应用图标':' · 新单色印花'):extra?club.tag+' · '+(club.game==='lol'?'LoL':'VALORANT'):club.name,x+width/2,y+height-25,width-8);
      }
    }
    return;
  }
  root.querySelectorAll('canvas').forEach(c=>{if(!app)c.remove()});
  camera.zoom=name==='cheer'?.73:name==='side'?.86:name==='three'?.88:1;
  camera.updateProjectionMatrix();
  if(['front','side','back','casual','three','cheer','uniform','reverse','blackgold','blg','prestige','tyloo','clubs','clubbacks'].includes(name)){
    root.style.background='radial-gradient(ellipse at 40% 30%,#faf6eb,#edece5 60%,#d9dfda)';
    root.appendChild(studio.domElement);
    cast.forEach(({pivot,rig},i)=>{
      if(name==='clubs'||name==='clubbacks'){
        const team=findFavoriteTeam(['lynn-vision','val-tyloo','val-lev'][i]);
        updateAvatarAppearance(rig,applyFavoriteTeam({...outfit(0,true),accessory:'none'},team),6,'PLAYER');
        pivot.position.x=(1-i)*.88;
        pivot.rotation.y=name==='clubs'?0:Math.PI;
        animateAvatar(rig,2,1200,0,0,0,false);
        return;
      }
      if(name==='tyloo'){
        const team=findFavoriteTeam(i===1?'val-tyloo':'tyloo');
        updateAvatarAppearance(rig,applyFavoriteTeam(outfit(0,true),team),6,'JamYoung');
        pivot.position.x=(1-i)*.88;
        pivot.rotation.y=i===2?Math.PI:0;
        animateAvatar(rig,2,1200,0,0,0,false);
        return;
      }
      if(name==='blg'||name==='prestige'){
        const blg=name==='blg';
        const a=applyFavoriteTeam(outfit(0,true),findFavoriteTeam(blg?'lol-blg':'lol-g2'));
        updateAvatarAppearance(rig,a,6,blg?'BIN':'GAMERTAG');
        pivot.position.x=(1-i)*.89-(i===1 ? .17 : 0);
        pivot.rotation.y=[0,-.88,Math.PI][i];
        animateAvatar(rig,2,1200,0,0,0,false);
        return;
      }
      if(name==='blackgold'){
        const a=applyFavoriteTeam({...outfit(0,true),hairStyle:6,eyewear:'square'},findFavoriteTeam('furia'));
        updateAvatarAppearance(rig,a,[6,6,23][i],i===2?'FURIA':'');
        pivot.position.x=(1-i)*.91-(i===1?.19:0);
        pivot.rotation.y=[0,-.92,Math.PI][i];
        animateAvatar(rig,2,1200,0,0,0,false);
        return;
      }
      const same=name==='uniform'||name==='reverse';
      updateAvatarAppearance(rig,same?applyFavoriteTeam(outfit(0,true),findFavoriteTeam(teams[i])):outfit(i,name==='casual'));
      pivot.position.x=(1-i)*.857+(name==="side"?.33:name==="three"?.19:0);
      pivot.rotation.y=({side:Math.PI/2,back:Math.PI,three:.58,reverse:Math.PI})[name]||0;
      animateAvatar(rig,2,same?1200:1580,0,0,0,false,name==='cheer'?{type:'cheer',startedAt:920}:undefined);
    });
    await sleep(450);studio.render(scene,camera);
    return;
  }
  if(!app){studio.domElement.remove();app=createRoot(root)}
  window.detail=name==='near'?[[.17,1.01,-4.87],[0,.51,-1.91],39]:name==='row'?[[1.75,1.54,-3.3],[.01,.99,.4],31]:null;
  app.render(<Theater3DStage view={readCinemaView()} cameraMode={name==='seat'?'seat':'audience'}
    activeVideoRef={{current:null}} members={members} myUserId="19" activeSpeakers={[]} houseLightsOn={name!=='night'}
    animateLights={false} renderPaused={false} roomState={{curtainOpen:true,sourceMode:'none'}}
    nativeDanmaku={[]} onPickSeat={()=>{}}/>);
  await sleep(3200);
};

// Advance the real pose solver with two 60 Hz steps for each recorded frame.
window.poseFrame=index=>{
  if(index===0){
    studio.setSize(1440,792);
    scene.background=new T.Color('#edece5');
    camera.zoom=.78;
    camera.updateProjectionMatrix();
  }
  const pulse=(time,a,b)=>T.MathUtils.smoothstep(time,a,a+.47)*(1-T.MathUtils.smoothstep(time,b,b+.46));
  for(let sub=0;sub<2;sub++){
    const time=index/30+sub/60;
    cast.forEach(({rig,pivot},i)=>{
      const t=time-i*.085;
      pivot.position.x=(1-i)*1.02;
      pivot.rotation.y=0;
      const yaw=.78*pulse(t,.34,1.1)-.85*pulse(t,1.61,2.24);
      const pitch=.23*pulse(t,2.65,3.16)-.22*pulse(t,3.63,4);
      animateAvatar(rig,1/60,1000*time,yaw,pitch,0,t>1.03+i*.5&&t<2.62+i*.6,
        t>4.34?{type:'cheer',startedAt:4340+i*85}:undefined);
    });
  }
  studio.render(scene,camera);
  return studio.domElement.toDataURL('image/jpeg',.954).split(',')[1];
};
