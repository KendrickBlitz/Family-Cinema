import type {CodecCheck} from './videoProfiles';

export const hdrTopic='syncstage-hdr-v1';
export function hdrPacket(stream:number,ack:boolean,mask:number){
  const packet=new Uint8Array(6);
  new DataView(packet.buffer).setUint32(0,stream);
  packet[4]=Number(ack);
  packet[5]=mask;
  return packet;
}
export function hdrAnswer(check?:CodecCheck){
  // MF needs WebCodecs for initial presentation. D3D11VA can start independently.
  return !!check && (check.independent || check.web==='web'&&(check.native||check.precision));
}
export function parseHdr(packet:Uint8Array,ack:boolean){
  if(packet.length!==6||packet[4]!==Number(ack)||packet[5]>3)return;
  return {stream:new DataView(packet.buffer,packet.byteOffset,packet.byteLength).getUint32(0),mask:packet[5]};
}

// Require a full, current set of answers for the same capture and participant SID.
// Joining, losing an answer or reconnecting demotes immediately. Only promotion waits.
export class HdrConsensus {
  private peers=new Map<string,{at:number;mask:number}>();
  private readySince=-1;
  reset(){this.peers.clear();this.readySince=-1}
  update(sid:string,mask:number,now:number){this.peers.set(sid,{mask,at:now})}
  decide(sids:string[],codec:string,now:number){
    const required=codec==='h265'?1:codec==='av1'?2:0;
    const present=new Set(sids);
    for(const sid of this.peers.keys())if(!present.has(sid))this.peers.delete(sid);
    if(!sids.length || !required || sids.some(sid=>{
      const state=this.peers.get(sid);
      return !sid||!state||now-state.at>12500||!(state.mask&required);
    })){
      this.readySince=-1;
      return false;
    }
    if(this.readySince<0)this.readySince=now;
    return now-this.readySince>=3000;
  }
}

let state={tx:'',rx:'',source:false,confirm:undefined as ((on:boolean)=>void)|undefined};
export function exposeHdrSource(confirm?: (on:boolean)=>void){
  state={...state,source:false,confirm};
  for(const changed of listeners)changed();
}
export function confirmHdrSource(source:boolean){
  if(!state.confirm)return;
  const confirm=state.confirm;
  state={...state,source};
  confirm(source);
  for(const changed of listeners)changed();
}
const listeners=new Set<()=>void>();
export const sessionSnapshot=()=>state;
export function subscribeSession(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn)}}
export function sessionState(side:'tx'|'rx',value:string){
  if(state[side]===value)return;
  state={...state,[side]:value};
  for(const changed of listeners)changed();
}

