import { useSyncExternalStore } from 'react';
import { readPicture, type PicturePrefs } from '../utils/picture';

const storageKey='syncstage_picture_v1';
const listeners=new Set<()=>void>();
let prefs=readPicture(null);
try {prefs=readPicture(JSON.parse(localStorage.getItem(storageKey)||'null'))}catch{/* defaults */}
function subscribe(fn:()=>void){ listeners.add(fn); return ()=>{listeners.delete(fn)}; }
export function getPicture(){return prefs}
export function usePicture(){return useSyncExternalStore(subscribe,getPicture)}
export function savePicture(next:PicturePrefs){
  prefs=readPicture(next);
  try {localStorage.setItem(storageKey,JSON.stringify(prefs))}catch{/* session only */}
  listeners.forEach(fn=>fn());
}
let strategy='';
const statusListeners=new Set<()=>void>();
function subscribeStrategy(fn:()=>void){
  statusListeners.add(fn);
  return ()=>{statusListeners.delete(fn)};
}
export function reportStrategy(value:string){
  if(strategy===value)return;
  strategy=value;
  statusListeners.forEach(fn=>fn());
}
export function useStrategy(){return useSyncExternalStore(subscribeStrategy,()=>strategy)}

// Temporary comparison state must never persist across a panel close or reload.
let comparing=false;
export function comparePicture(held:boolean){comparing=held}
export function comparingPicture(){return comparing}
