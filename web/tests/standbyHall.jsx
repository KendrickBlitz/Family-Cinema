// Isolated real room scene, local media only. The test build records the rendered
// canvas at exact phase times. No instrumentation ships in the application.
import {createRoot} from 'react-dom/client';
import {Theater3DStage} from '../src/components/Theater3DStage';
import {readCinemaView} from '../src/utils/cinemaView';
import {setMotion} from '../src/utils/animationSettings';
const root=createRoot(document.querySelector('#root'));
const video=document.createElement('video');
video.muted=true;
video.loop=true;
const ref={current:null};
const members=[{userId:'local',nickname:'A',seatId:11}];
// Fixture-only, no actual account, room or audio access. Members come
// and go during the light sequence. The first and last groups match.
const guests=['aurora','vitality','mouz','falcons','spirit'].map((teamId,i)=>({
  userId:'sample-'+i,seatId:[11,3,20,6,17][i],avatar:{teamId}
}));
window.demoGuests=()=>{
  const t=window.fixtureTime??0;
  return guests.slice(0,t>=23.65&&t<44?5:t>=12&&t<47?4:3);
};
window.demoVoice=()=>window.fixtureTime>25&&window.fixtureTime<27?['sample-2']:[];
const idle={sourceMode:'direct_stream',curtainOpen:true,streamUrl:''};
let camera='seat', frame, timestamps=[], times=[], active={}, tick=0;
const queries=[];
let ext, query;
window.beginGpu=gl=>{
  if(!window.measure)return;
  if(ext===undefined)ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if(!ext)return;
  while(queries.length&&gl.getQueryParameter(queries[0],gl.QUERY_RESULT_AVAILABLE)){
    const q=queries.shift();
    if(!gl.getParameter(ext.GPU_DISJOINT_EXT))times.push(gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6);
    gl.deleteQuery(q);
  }
  if(queries.length>12)return;
  query=gl.createQuery();
  gl.beginQuery(ext.TIME_ELAPSED_EXT,query);
};
window.afterDraw=(renderer,material,standby,hasSignal)=>{
  const gl=renderer.getContext();
  if(query){gl.endQuery(ext.TIME_ELAPSED_EXT);queries.push(query);query=null}
  const key=hasSignal?'movie':(material===standby.idle||material===standby.kineticMaterial)?'art':'waiting';
  const u=standby.idle.uniforms;
  window.screenInfo={key,allocated:!!standby.kineticMaterial,loaded:!!(standby.kineticMaterial||u.field.value),x:standby.phase,version:tick};
  if(window.measure){
    timestamps.push(performance.now());
    active[key]=(active[key]||0)+1;
  }
  if(frame){
    frame(renderer.domElement.toDataURL('image/jpeg',.97).split(',')[1]);
    frame=undefined;
  }
};
window.shot=t=>{
  window.fixtureTime=t;
  return new Promise(resolve=>{frame=resolve});
};
window.startSample=()=>{window.measure=true;active={};timestamps=[];times=[]};
window.endSample=()=>{
  window.measure=false;
  const gaps=timestamps.slice(1).map((t,i)=>t-timestamps[i]).sort((a,b)=>a-b);
  times.sort((a,b)=>a-b);
  const p=(arr,k)=>arr.length?+arr[Math.floor(k*arr.length)].toFixed(3):null;
  return {fps:+(1000*gaps.length/(timestamps.at(-1)-timestamps[0])).toFixed(2),
    p95:p(gaps,.95),gpuMs:p(times,.5),gpuP95:p(times,.95),active};
};
window.mode=async(mode,view='seat')=>{
  camera=view;
  setMotion({standby:mode!=='static',theme:mode==='arc'||mode==='kinetic'?mode:'resonance'});
  const movie=mode==='movie'||mode==='paused';
  if(movie){
    if(!video.src)video.src='./local.mp4';
    if(mode==='movie')await video.play();
    else video.pause();
  }else video.pause();
  ref.current=movie?video:null;
  const share=mode==='stopped';
  const state={...idle,sourceMode:share?'webrtc_screenshare':'direct_stream',
    streamUrl:movie||mode==='loading'?'local.mp4':'',curtainOpen:mode!=='closed'};
  root.render(<Theater3DStage view={readCinemaView()} cameraMode={camera} activeVideoRef={ref}
    members={members} myUserId="local" activeSpeakers={[]} houseLightsOn={false}
    animateLights renderPaused={false} roomState={state} screenIdle={share} nativeDanmaku={[]} onPickSeat={()=>{}}/>);
  tick++;
};
window.mode('art');
