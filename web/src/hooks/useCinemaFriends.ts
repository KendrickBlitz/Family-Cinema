import {useCallback,useEffect,useRef,useState} from 'react';
import type {AccountModel,Profile} from './useCinemaAccount';

export interface FriendRef {handle:string;ref?:string}
export interface Friend extends FriendRef, Pick<Profile,'nickname'|'avatar'|'signature'> {
  teamId?:string|null;
  state:'friend'|'incoming'|'outgoing'|'available';
}
export type Write='send'|'withdraw'|'accept'|'decline'|'remove'|'block'|'unblock';
export interface ViewingInvite extends FriendRef {ref:string;expires:number;nickname?:string}
export interface InvitationIntent {viewer:string;ref:string;code:string}
type Operation=Write|'count'|'list'|'lookup'|'invite'|'retract'|'ignore'|'prepareInvite'|'bindInvite'|'blockInviter';
export interface FriendRequest extends Partial<FriendRef> {
  origin:string;viewer:string;op:Operation;revision?:string;
  stage?:string;socketId?:string;joinKey?:string;
}
export interface FriendReply {
  error?:string;status?:number;expired?:boolean;changed?:boolean;
  entries?:Friend[];blocked?:FriendRef[];incoming?:number;match?:Friend;
  revision?:string;existing?:Friend['state'];
  online?:string[];received?:ViewingInvite[];sent?:ViewingInvite[];
  serverTime?:number;invitationCount?:number;ok?:boolean;code?:string;
}
export const canUseFriends=(m:AccountModel)=>!!(window.syncstageDesktop?.cinemaFriends&&m.user?.friendsEnabled&&!m.recovery);

// Mounted per account and session. Only counts are retained
// with the panel closed. Reads can be replaced, writes are never replayed.
export function useCinemaFriends(model:AccountModel,open:boolean,blocksOnly:boolean,inRoom=false,stage?:string){
  const [online,setOnline]=useState(new Set<string>());
  const [invites,setInvites]=useState<ViewingInvite[]>([]);
  const [outbox,setOutbox]=useState<ViewingInvite[]>([]);
  const [count,setCount]=useState(0);
  const retry=useRef(0);
  const [entries,setEntries]=useState<Friend[]>();
  const [blocked,setBlocked]=useState<FriendRef[]>([]);
  const [incoming,setIncoming]=useState(0);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const version=useRef<string>();
  const sequence=useRef(0);
  const writing=useRef(false);
  const pending=useRef(false);
  const current=useRef(model);
  current.current=model;
  const clear=useCallback(()=>{
    setInvites([]);setOutbox([]);setOnline(new Set());setCount(0);
    setEntries(undefined);setBlocked([]);version.current=undefined;
  },[]);
  const request=useCallback(async(op:Operation,target?:FriendRef,quiet=false)=>{
    const m=current.current,viewer=m.user?.handle,native=window.syncstageDesktop?.cinemaFriends;
    if(!native||!viewer||m.offline||writing.current||quiet&&pending.current)return;
    const write=op!=='list'&&op!=='count'&&op!=='lookup';
    const id=++sequence.current;
    writing.current=write;
    pending.current=true;
    if(!quiet){setBusy(true);setError('')}
    try{
      const result=await native({origin:m.origin,viewer,op,handle:target?.handle,ref:target?.ref,stage,
        revision:op==='list'?version.current:undefined});
      if(id!==sequence.current)return;
      if(result.expired||result.changed){
        clear();setIncoming(0);
        if(result.expired)void current.current.reconnect();
        setError('登录状态已变化，请重新加载。');return;
      }
      if(result.error){
        if(op==='list'||op==='count'||result.status===409||write&&result.status===404){clear();setIncoming(0)}
        if(!write)retry.current=Date.now()+60000;
        setError(result.error);
        return;
      }
      retry.current=0;
      if(result.online){
        setOnline(new Set(result.online));
        const offset=Date.now()-(result.serverTime??Date.now());
        const local=(i:ViewingInvite)=>({...i,expires:i.expires+offset});
        setInvites((result.received??[]).map(local));
        setOutbox((result.sent??[]).map(local));
        setCount(result.received?.length??0);
      }else if(result.invitationCount!==undefined)setCount(result.invitationCount);
      if(result.entries){
        setEntries(result.entries);setBlocked(result.blocked??[]);
        version.current=result.revision;
        setIncoming(result.entries.filter(x=>x.state==='incoming').length);
      }else if(typeof result.incoming==='number')setIncoming(result.incoming);
      else if(!result.ok&&!result.code&&!result.match&&(!result.revision||version.current!==result.revision))throw Error();
      if(!quiet||result.entries)setError('');
      if(result.entries&&write&&current.current.user?.friendActivity){
        // A relationship change can also remove pending viewing invitations.
        setTimeout(()=>{if(sequence.current===id)void request('list',undefined,true)},0);
      }
      return result;
    }catch{
      if(id!==sequence.current)return;
      clear();setIncoming(0);
      retry.current=Date.now()+60000;
      setError(write?'未确认操作结果，请刷新核对后再操作。':'好友服务暂时无法连接，请稍后重试。');
    }finally{
      if(id===sequence.current){pending.current=false;writing.current=false;setBusy(false)}
    }
  },[clear,stage]);
  useEffect(()=>{
    clear();setError('');setBusy(false);
    if(model.offline){setIncoming(0);return}
    if(!open&&blocksOnly)return;
    let timer:ReturnType<typeof setTimeout>;
    let last=0;
    const sync=()=>{
      clearTimeout(timer);
      const now=Date.now();
      if(now-last>3000&&now>=retry.current&&!current.current.busy&&!writing.current){
        void request(open?'list':'count',undefined,!!last||!open);
        last=now;
      }
      const delay=document.hidden?45000:open?10000:inRoom?30000:20000;
      timer=setTimeout(sync,Math.max(1000,retry.current-now,last+delay-now));
    };
    retry.current=0;
    timer=setTimeout(sync,0);
    document.addEventListener('visibilitychange',sync);
    window.addEventListener('focus',sync);
    window.addEventListener('online',sync);
    return ()=>{
      ++sequence.current;pending.current=false;writing.current=false;
      clearTimeout(timer);document.removeEventListener('visibilitychange',sync);
      window.removeEventListener('focus',sync);window.removeEventListener('online',sync);
    };
  },[open,model.offline,blocksOnly,clear,request,inRoom]);
  return {entries,blocked,incoming,busy,request,error,clearError:()=>setError(''),online,invites,outbox,count};
}
export type Social=ReturnType<typeof useCinemaFriends>;
