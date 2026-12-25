import {useCallback,useEffect,useRef,useState} from 'react';
import type {AccountModel} from './useCinemaAccount';

type Operation='sync'|'wait'|'close'|'view'|'send'|'read'|'clear'|'trust'|'join'|'approve'|'reject'|'revoke'|'preferences'|'local'|'mute'|'recall'|'verifyDevices';
export type ChatRequest={
  cinemaNotice?:boolean;op:Operation;origin:string;viewer:string;sid:string;handle?:string;
  text?:string;identity?:string;offset?:number;ref?:string;code?:string;target?:string;mid?:string;
  reply?:{id:string;mine:boolean};muted?:boolean;local?:Local;accept?:boolean;offline?:boolean;receipt?:string;revision?:number;
};
type Local={quiet:boolean;cinema:boolean;days:number};
type Contact={muted:boolean;handle:string;last?:number;unread:number;identity:string;safety:string;changed:boolean};
export type Line={quote?:{mine:boolean;text?:string};recent:boolean;id:string;mine:boolean;at:number;state:'pending'|'sent'|'failed'|'received'|'delivered'|'read'|'recalled';text:string};
export type ChatReply={cinemaNotice?:'new'|'active';cards:Contact[];lines:Line[];enabled:boolean;error?:string;other?:{code?:string};older?:boolean;
  devices?:{label:string;curve:string;current:boolean;ready:boolean}[];pending?:{label:string;ref:string}[];
  settings?:{accept:boolean;offline:boolean;receipt:string;revision:number;hidden:boolean};local?:Local;
  unverified?:boolean;deviceCode?:string};
export type Chat=ReturnType<typeof useCinemaChat>;
const empty:ChatReply={cards:[],lines:[],enabled:false};

// Lives in the social widget, so incoming messages never update App or the 3D scene.
export function useCinemaChat(model:AccountModel,disabled=false,notices?:import('../utils/cinemaNotices').CinemaNotices){
  const native=window.syncstageDesktop?.cinemaChat;
  const {origin}=model,viewer=model.user?.handle,sid=model.user?.current;
  const available=!!(native&&viewer&&sid&&model.user?.privateChat===2&&!disabled&&!model.recovery);
  const [reply,setReply]=useState(empty);
  const [handle,select]=useState('');
  const [error,notify]=useState('');
  const [loading,setLoading]=useState(true);
  const current=useRef('');
  const generation=useRef(0);
  const offset=useRef(0);
  const request=useCallback(async(op:Operation,extra:Partial<ChatRequest>={})=>{
    if(!available||!native||!viewer||!sid)return;
    const peer=current.current,id=generation.current;
    try{
      if(op==='clear')offset.current=0;
      const page=offset.current;
      const ticket=notices?.ticket();
      const r=await native({origin,viewer,sid,op,handle:peer,offset:page,...extra,cinemaNotice:ticket!==undefined});
      if(id!==generation.current||!r)return;
      if(op!=='view'&&op!=='read')notify(r.error||'');
      if(peer===current.current&&page===offset.current){
        setReply(r);
        const visible=!r.error&&r.enabled&&r.local?.cinema===false&&r.local.quiet===false&&
          r.cards.some(card=>!card.muted&&!card.changed&&card.unread>0);
        notices?.message(op==='sync'&&r.cinemaNotice==='new',visible&&!!r.cinemaNotice,ticket);
      }
      return r;
    }catch{
      if(id===generation.current)notify('私聊暂时无法连接，请检查网络后重试。');
    }finally{
      if(id===generation.current)setLoading(false);
    }
  },[available,native,viewer,sid,origin,notices]);
  const open=(name:string)=>{
    offset.current=0;current.current=name;select(name);
    setReply(old=>({...old,lines:[]}));
    if(name)void request('view');
  };
  useEffect(()=>{
    if(!available||!native||!viewer||!sid)return;
    let done=false;
    const base={origin,viewer,sid};
    const sync=async()=>{
      while(!done){
        const r=await request('sync');
        if(done)return;
        if(!r||r.error||r.other)await new Promise(res=>setTimeout(res,12000));
        else await native({...base,op:'wait'}).catch(()=>new Promise(res=>setTimeout(res,5000)));
      }
    };
    const timer=setTimeout(()=>void sync(),0);
    const refresh=()=>void request('sync');
    window.addEventListener('online',refresh);
    return ()=>{
      done=true;clearTimeout(timer);generation.current++;
      notices?.message(false,false);
      window.removeEventListener('online',refresh);
      void native({...base,op:'close'}).catch(()=>{});
    };
  },[request,available,native,origin,viewer,sid,notices]);
  const card=reply.cards.find(x=>x.handle===handle);
  const unread=reply.cards.reduce((n,c)=>n+c.unread,0);
  const badge=reply.local?.quiet?0:reply.cards.reduce((n,c)=>n+(c.muted?0:c.unread),0);
  const roomBadge=reply.local?.cinema===false?badge:0;
  return {available,loading,reply,handle,open,request,error,card,unread,badge,roomBadge,
    history:(n:number)=>{offset.current=n;void request('view')},offset:offset.current};
}
