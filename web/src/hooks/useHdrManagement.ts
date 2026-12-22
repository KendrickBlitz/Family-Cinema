import {useSyncExternalStore} from 'react';
import type {ManagementState} from '../utils/hdrManager';
import {getHdrMode,saveHdr} from './useHdr';

type Preferences=Readonly<{managed:boolean;calibrate:boolean}>;
const key='syncstage_hdr_management_v1';
const defaults:Preferences={managed:false,calibrate:true};
let preferences=defaults;
let consent=false;
try{
  const stored=JSON.parse(localStorage.getItem(key)||'null');
  consent=stored?.consent===true;
  preferences={
    managed:consent&&stored?.managed===true&&getHdrMode()==='auto',
    calibrate:stored?.calibrate!==false,
  };
}catch{/* Storage may be unavailable in an isolated WebView. */}

// Keep display notifications separate from preferences. A progress update
// must not start a second acquisition or undo a manual display change.
const listeners=new Set<()=>void>();
export function subscribeHdrManagement(cb:()=>void){listeners.add(cb);return ()=>{listeners.delete(cb)}}
export function getHdrManagement(){return preferences}
export function useHdrManagement(){return useSyncExternalStore(subscribeHdrManagement,getHdrManagement)}
export function hasHdrConsent(){return consent}
export function saveHdrManagement(patch:Partial<Preferences>){
  if(patch.managed===true){
    consent=true;
    if(getHdrMode()!=='auto')saveHdr('auto');
  }
  const next={managed:patch.managed??preferences.managed,calibrate:patch.calibrate??preferences.calibrate};
  try{localStorage.setItem(key,JSON.stringify({...next,consent}))}catch{/* Session only. */}
  if(preferences.managed===next.managed&&preferences.calibrate===next.calibrate)return;
  preferences=next;
  listeners.forEach(cb=>cb());
}
export function resetHdrManagement(){
  consent=false;
  saveHdrManagement(defaults);
}

const observers=new Set<()=>void>();
let current:{state:ManagementState;filmWhite:number|null}={state:'idle',filmWhite:null};
export function reportHdrManagement(state:ManagementState,filmWhite=current.filmWhite){
  if(current.state===state&&current.filmWhite===filmWhite)return;
  current={state,filmWhite};
  observers.forEach(cb=>cb());
}
export function reportFilmWhite(value:number|null){reportHdrManagement(current.state,value)}
function observe(cb:()=>void){observers.add(cb);return ()=>{observers.delete(cb)}}
export function useHdrManagementStatus(){return useSyncExternalStore(observe,()=>current)}
