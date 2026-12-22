import {useSyncExternalStore} from 'react';
import {readPaperWhite,type PaperWhite,readHdrMode,readEnhancement,type HdrMode,type Enhancement} from '../utils/hdrOutput';
const prefs=new Map<string,Enhancement>();
let current='default';
let automaticWhite=100;
let presented:'none'|'native'|'enhanced'='none';
export type VisualCheck='pending'|'good'|'gray'|'later';
const trims=new Map<string,number>();
const trimKey='syncstage_hdr_trim_1:';
export function pictureTrim(){
  if(!trims.has(current)){
    let n=0;
    try{n=Number(localStorage.getItem(trimKey+current))}catch{}
    trims.set(current,n===1||n===-1?n:0);
  }
  return trims.get(current)!;
}
export function usePictureTrim(){return useSyncExternalStore(subscribe,pictureTrim)}
export function adjustPicture(n:-1|0|1){
  trims.set(current,n);
  try{localStorage.setItem(trimKey+current,String(n))}catch{}
  confirmPicture(n===0?'pending':'good');
}
const checks=new Map<string,VisualCheck>();
const checkKey='syncstage_hdr_review_1:';
export function visualCheck(){
  if(!checks.has(current)){
    let saved:string|null=null;
    try{saved=localStorage.getItem(checkKey+current)}catch{}
    checks.set(current,saved==='gray'||saved==='good'?saved:'pending');
  }
  return checks.get(current)!;
}
export function useVisualCheck(){return useSyncExternalStore(subscribe,visualCheck)}
export function confirmPicture(next:VisualCheck){
  checks.set(current,next);
  try{
    if(next==='later'||next==='pending')localStorage.removeItem(checkKey+current);
    else localStorage.setItem(checkKey+current,next);
  }catch{}
  if(next==='gray')status='';
  listeners.forEach(cb=>cb());
}
const pictureListeners=new Set<()=>void>();
export function reportPresentation(next:typeof presented){
  if(presented===next)return;
  presented=next;
  pictureListeners.forEach(cb=>cb());
}
let issue='';
export function reportIssue(next:string){
  if(issue===next)return;
  issue=next;
  pictureListeners.forEach(cb=>cb());
}
export function useIssue(){return useSyncExternalStore(watchPicture,()=>issue)}
function watchPicture(listener:()=>void){pictureListeners.add(listener);return ()=>{pictureListeners.delete(listener)}}
export function usePresentation(){return useSyncExternalStore(watchPicture,()=>presented)}

export function selectDisplay(name?:string,legacy?:string,recommended=100){
  const id=name||'default';
  const white=Math.min(120,Math.max(100,Math.round(recommended)||100));
  if(current!==id||automaticWhite!==white){
    if(current!==id)reportPresentation('none');
    current=id;
    automaticWhite=white;
    // Migrate previous choices once. Never copy a visual approval across panels.
    if(legacy && legacy!==id)try{
      for(const prefix of ['syncstage_hdr_paper_1:','syncstage_hdr_enhance_1:']){
        const prior=localStorage.getItem(prefix+legacy);
        if(prior && localStorage.getItem(prefix+id)===null)localStorage.setItem(prefix+id,prior);
      }
    }catch{}
    listeners.forEach(cb=>cb());
  }
}
export function getEnhancement(){
  if(!prefs.has(current)){
    let value:unknown;
    try{value=localStorage.getItem('syncstage_hdr_enhance_1:'+current)}catch{}
    prefs.set(current,readEnhancement(value));
  }
  return prefs.get(current)!;
}
export function useEnhancement(){return useSyncExternalStore(subscribe,getEnhancement)}
export function saveEnhancement(next:Enhancement){
  prefs.set(current,readEnhancement(next));
  try{localStorage.setItem('syncstage_hdr_enhance_1:'+current,getEnhancement())}catch{}
  status='';
  listeners.forEach(cb=>cb());
}
// Store the preferred film brightness, not the measured desktop value.
// The renderer re-applies the current panel's actual limits on every change.
const targets=new Map<string,PaperWhite|0>();
export function getPaperWhite(){
  if(!targets.has(current)){
    let saved:string|null=null;
    try{saved=localStorage.getItem('syncstage_hdr_paper_1:'+current)}catch{}
    targets.set(current, saved===null||saved==='0'?0:readPaperWhite(Number(saved)));
  }
  return targets.get(current)||automaticWhite;
}
export function usePaperWhite(){return useSyncExternalStore(subscribe,getPaperWhite)}
function automatic(){getPaperWhite();return targets.get(current)===0}
export function useAutomaticWhite(){return useSyncExternalStore(subscribe,automatic)}
export function savePaperWhite(next:PaperWhite|0){
  targets.set(current,next===0?0:readPaperWhite(next));
  try{localStorage.setItem('syncstage_hdr_paper_1:'+current,String(targets.get(current)))}catch{}
  listeners.forEach(cb=>cb());
}
const key='syncstage_hdr_display_v1';
let mode:HdrMode='auto';
let status='';
try{mode=readHdrMode(localStorage.getItem(key))}catch{}
const listeners=new Set<()=>void>();
function subscribe(cb:()=>void){listeners.add(cb);return ()=>{listeners.delete(cb)}}
export const subscribeHdr=subscribe;
export function getHdrMode(){return mode}
export function useHdrMode(){return useSyncExternalStore(subscribe,getHdrMode)}
export function useHdrStatus(){return useSyncExternalStore(subscribe,()=>status)}
export function reportHdr(next:string){
  if(next===status)return;
  status=next;listeners.forEach(cb=>cb());
}
export function saveHdr(value:HdrMode){
  mode=readHdrMode(value);
  try{localStorage.setItem(key,mode)}catch{}
  status='';
  listeners.forEach(cb=>cb());
}
