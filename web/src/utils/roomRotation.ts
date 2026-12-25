import type {Socket} from 'socket.io-client';
import {prepareKnock,sealKnock,type KnockEnvelope} from './roomInvite';
import {decryptJsonPayload,encryptJsonPayload,generateRandomPassphrase,forgetRoomKey} from './e2eeCrypto';

type Peer={id:string;guest:string;proof:string};
type Plan={round:string;peers:Peer[];stream?:string};
type Delivery={round:string;sealed?:KnockEnvelope;check:string};
type Commit={round:string;token:string;stream:string|null;canScreenShare?:boolean};
type Hooks={pause:()=>void;install:(key:string,commit:Commit)=>void;failure:()=>void};

// Retain only this round's ephemeral private key. The coordinator routes envelopes
// by authenticated socket, never by a destination supplied by another guest.
export function bindRoomRotation(socket:Socket,room:string,id:string,host:boolean,key:string,hooks:Hooks){
  let round='', candidate='', applied='', staged=false, active=true;
  let offer:Awaited<ReturnType<typeof prepareKnock>>|undefined;
  const context=(peer:string)=>room+'/rotate/'+round+'/'+peer;
  const valid=(value:string)=>active && !!round && round===value;
  const begin=async({round:next}:{round:string},ack:(v:unknown)=>void)=>{
    if(!active || !/^[a-f0-9]{32}$/.test(next))return;
    hooks.pause();
    forgetRoomKey(candidate);
    round=next;candidate='';offer=undefined;staged=false;
    if(host)return ack(true);
    try {
      const request=await prepareKnock(context(id));
      const proof=await encryptJsonPayload(key,{round:next,id,guest:request.guest});
      if(!valid(next))return;
      offer=request;
      ack({guest:request.guest,proof});
    }catch{ack(false)}
  };
  const seal=async(plan:Plan,ack:(v:unknown)=>void)=>{
    if(!host||!valid(plan.round)||!Array.isArray(plan.peers)||candidate)return ack(false);
    const fresh=generateRandomPassphrase();
    candidate=fresh;
    try{
      const check=await encryptJsonPayload(fresh,{lab:1});
      const stream=plan.stream?await decryptJsonPayload(key,plan.stream):null;
      if(plan.stream&&!stream)throw Error();
      const wrapped=stream?await encryptJsonPayload(fresh,stream):null;
      const deliveries=await Promise.all(plan.peers.map(async peer=>{
        const proof=await decryptJsonPayload<Peer & {round:string}>(key,peer.proof);
        if(!valid(plan.round)||proof?.round!==plan.round||proof.id!==peer.id||proof.guest!==peer.guest)return null;
        return sealKnock(context(peer.id),peer.guest,fresh).catch(()=>null);
      }));
      if(valid(plan.round))ack({check,stream:wrapped,deliveries});
    }catch{ack(false)}
  };
  const stage=async(data:Delivery,ack:(ok:boolean)=>void)=>{
    if(!valid(data.round))return ack(false);
    try{
      const fresh=host?candidate:await offer?.open(data.sealed!);
      if(!fresh||fresh===key||!/^[a-f0-9]{32}$/.test(fresh)||
        (await decryptJsonPayload<{lab:number}>(fresh,data.check))?.lab!==1||!valid(data.round))return ack(false);
      candidate=fresh;offer=undefined;staged=true;ack(true);
    }catch{ack(false)}
  };
  const commit=(data:Commit)=>{
    if(active&&applied&&applied===data.round){
      socket.emit('keys:applied',applied);
      return;
    }
    if(!valid(data.round)||!staged)return;
    forgetRoomKey(key);
    key=candidate;
    candidate='';round='';staged=false;
    hooks.install(key,data);
    applied=data.round;
    socket.emit('keys:applied',applied);
  };
  const failed=()=>{forgetRoomKey(candidate);round='';candidate='';offer=undefined;staged=false;hooks.failure()};
  socket.on('keys:begin',begin).on('keys:seal',seal).on('keys:stage',stage)
    .on('keys:commit',commit).on('keys:failed',failed);
  return ()=>{
    forgetRoomKey(candidate);forgetRoomKey(key);
    active=false;offer=undefined;candidate='';key='';
    socket.off('keys:begin',begin).off('keys:seal',seal).off('keys:stage',stage)
      .off('keys:commit',commit).off('keys:failed',failed);
  };
}
