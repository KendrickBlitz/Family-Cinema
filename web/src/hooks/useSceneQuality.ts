import { useSyncExternalStore } from 'react';
import { readSceneMode, type SceneMode, type SceneState } from '../utils/sceneQuality';

const key='syncstage_scene_quality_v1';
let mode:SceneMode='balanced';
try{ mode=readSceneMode(localStorage.getItem(key)); }catch{/* optional */}
let snapshot={mode:mode as SceneMode,scale:1,state:'direct' as SceneState};
const listeners=new Set<()=>void>();
function subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn)}}
export const useSceneQuality=()=>useSyncExternalStore(subscribe,()=>snapshot);
export const getSceneMode=()=>mode;
export function reportSceneQuality(scale:number,state:SceneState){
  if(snapshot.mode===mode && snapshot.scale===scale && snapshot.state===state)return;
  snapshot={mode,scale,state};
  listeners.forEach(fn=>fn());
}
export function setSceneMode(next:SceneMode){
  mode=readSceneMode(next);
  try{localStorage.setItem(key,mode)}catch{/* session only */}
  reportSceneQuality(1,'direct');
}
