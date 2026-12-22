// Isolated capture. Replace authentication and sockets only. Use the actual
// three components with the same lifetime and progress ref as App.
import {createRoot} from 'react-dom/client';
import {useState,useRef} from 'react';
import {JoinLobbyModal} from '../src/components/JoinLobbyModal';
import {Theater3DStage} from '../src/components/Theater3DStage';
import {RoomEntryTransition} from '../src/components/RoomEntryTransition';
import {findFavoriteTeam,favoriteTeams} from '../src/utils/favoriteTeams';
import {readCinemaView} from '../src/utils/cinemaView';
import {readCasualAvatar} from '../src/components/LobbySettings';
import {teamPeriod} from '../src/utils/lobbyLight';
import * as THREE from 'three';
import {glyphShadowRays} from '../src/utils/asciiLight';

window.teamPeriod=teamPeriod;
// Probe one direction through a known mask, separately from the animation.
window.testSlits=()=>{
  const renderer=new THREE.WebGLRenderer();
  const camera=new THREE.OrthographicCamera(-1,1,1,-1,0,2);
  camera.position.z=1;
  const pixels=new Uint8Array(256*32*4);
  const mask=new THREE.DataTexture(pixels,256,32);
  mask.generateMipmaps=true;
  mask.minFilter=THREE.LinearMipmapLinearFilter;
  mask.magFilter=THREE.LinearFilter;
  const rays=glyphShadowRays(mask,3072,true);
  const lamp=new THREE.Vector2(-.4,0);
  const probe=(walls)=>{
    pixels.fill(0);
    for(const [x,width,blade] of walls)for(let y=0;y<32;y++)for(let i=x;i<x+width;i++){
      const at=4*(256*y+i);
      pixels[at]=blade?255:190;
      if(blade)pixels[at+2]=255;
      else pixels[at+1]=190;
    }
    mask.needsUpdate=true;
    rays.draw(renderer,camera,lamp,lamp,1,1);
    const result=new Uint8Array(4);
    renderer.readRenderTargetPixels(renderer.getRenderTarget(),0,0,1,1,result);
    return [...result];
  };
  try{
    const first=[62,3,false];
    const blade=[148,3,true];
    return {clear:probe([]),thin:probe([first]),layered:probe([first,[148,18,false]]),
      blade:probe([first,blade]),overlap:probe([first,[148,3,false],blade]),reopened:probe([first])};
  }finally{
    renderer.setRenderTarget(null);
    rays.dispose();mask.dispose();renderer.dispose();
  }
};
window.kitIds=favoriteTeams.map(team=>team.id);
window.faults=[];
window.onerror=m=>window.faults.push(m);
console.error=(...a)=>window.faults.push(a.join(' '));
let next=0,time=0;
const callbacks=new Map(),start=new WeakMap();
const realFrame=requestAnimationFrame.bind(window);
window.requestAnimationFrame=cb=>{callbacks.set(++next,cb);return next};
window.cancelAnimationFrame=id=>callbacks.delete(id);
performance.now=()=>time;
window.frameAt=async ms=>{
  time=ms;
  const pending=[...callbacks];
  for(const [id,cb] of pending)if(callbacks.delete(id))cb(time);
  await new Promise(resolve=>realFrame(resolve));
  for(const anim of document.getAnimations()){
    if(!start.has(anim)){start.set(anim,time);anim.pause()}
    anim.currentTime=time-start.get(anim);
  }
  return [window.stage,Boolean(document.querySelector('[data-flight]'))];
};
const members=[{userId:'local',nickname:'A',seatId:11}];
const room={sourceMode:'direct_stream',curtainOpen:true,streamUrl:''};
const video={current:null},view=readCinemaView(),noop=()=>{};
function Demo(){
  const [phase,set]=useState('idle'),[mounted,mount]=useState(false);
  const [team,select]=useState('aurora');
  const wake=useRef(1);
  window.team=select;
  window.enter=()=>{wake.current=0;set('exiting')};
  window.stage=phase;
  return <>
    {mounted?<div className="room-shell" data-entry-stage={phase}>
      <div className="room-stage-main" style={{height:'100vh',width:'100vw'}}>
        <Theater3DStage view={view} cameraMode="seat" activeVideoRef={video} members={members}
          myUserId="local" activeSpeakers={[]} houseLightsOn={false} animateLights renderPaused={false}
          entryWakeRef={wake} roomState={room} screenIdle={false} nativeDanmaku={[]} onPickSeat={noop}/>
      </div>
    </div>:<JoinLobbyModal favoriteTeam={findFavoriteTeam(team)} entryPhase={phase} avatar={readCasualAvatar()}
      appVersion={window.syncstageDesktop?.appVersion} onOpenSettings={noop}
      onOpenTeam={noop} onAuthenticated={noop}/>}
    <RoomEntryTransition phase={phase} wordmarkRect={null} wakeProgressRef={wake}
      onPhaseChange={set} onMountTheater={()=>mount(true)} onAudioGain={noop} onComplete={()=>set('idle')}/>
  </>;
}
createRoot(document.querySelector('#root')).render(<Demo/>);
