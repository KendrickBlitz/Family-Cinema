import { useSyncExternalStore } from 'react';

export type RtxState = 'idle'|'loading'|'active'|'unsupported'|'size'|'overload'|'failed'|'native'|'minified';
export type RtxStatus = { state:RtxState; transport?:'gpu'|'rgba'; level?:number; ms?:number; size?:string };
let snapshot:RtxStatus = {state:'idle'};
const listeners = new Set<()=>void>();
function subscribe(callback:()=>void) {
  listeners.add(callback);
  return ()=>{ listeners.delete(callback); };
}
export function reportRtx(next:RtxStatus) {
  if (next.state===snapshot.state && next.transport===snapshot.transport && next.level===snapshot.level && next.ms===snapshot.ms && next.size===snapshot.size) return;
  snapshot = next;
  listeners.forEach(callback=>callback());
}
export function useRtxStatus() { return useSyncExternalStore(subscribe,()=>snapshot); }
