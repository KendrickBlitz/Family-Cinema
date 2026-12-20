import {useEffect,useState} from 'react';
import type {Socket} from 'socket.io-client';

type HostNetwork = Awaited<ReturnType<NonNullable<NonNullable<typeof window.syncstageDesktop>['networkProfile']>>>;
export type Profile = {
  host?:HostNetwork; stun?:boolean; stunMs?:number; ipv4?:boolean; ipv6?:boolean; ipv6Host?:boolean; pending?:boolean;
  latency?:number; busy?:number; occupancy?:number; throughput?:number;
};

// Gathering alone reveals a possible route, never a successful peer connection.
// No microphone, SDP exchange, local listener or persistent device identifier.
async function gather(host:string):Promise<Profile>{
  const pc=new RTCPeerConnection({iceServers:[{urls:'stun:'+host+':13478'}]});
  const started=performance.now();
  const result:Profile={stun:false};
  try{
    pc.createDataChannel('probe');
    const offer=await pc.createOffer();
    await new Promise<void>(resolve=>{
      const timer=setTimeout(resolve,2600);
      pc.onicecandidate=({candidate})=>{
        if(!candidate){clearTimeout(timer);resolve();return}
        if(candidate.type==='host' && /^[23][a-f0-9]{3}:/i.test(candidate.address||''))result.ipv6Host=true;
        if(candidate.type!=='srflx')return;
        if(!result.stun)result.stunMs=performance.now()-started;
        result.stun=true;
        if(candidate.address?.includes(':'))result.ipv6=true;
        else if(candidate.address)result.ipv4=true;
      };
      pc.setLocalDescription(offer).catch(()=>{clearTimeout(timer);resolve()});
    });
    return result;
  }finally{pc.close()}
}

// The same STUN service is used for real peers. Slow-but-working NAT
// discovery gets more gathering time, never a different privacy policy.
let lastProbe:{host:string;at:number;ms:number}|undefined;
export function gatherWindow(host:string){
  if(!lastProbe||lastProbe.host!==host||Date.now()-lastProbe.at>120000)return 1150;
  return Math.min(1750,Math.max(1150,Math.ceil(lastProbe.ms*1.3)));
}

let cached:{key:string;at:number;promise:Promise<Profile>}|undefined;
export function inspectNetwork(url:string,direct:boolean,refresh=false){
  const key=url+'|'+direct;
  if(!refresh && cached?.key===key && Date.now()-cached.at<45000)return cached.promise;
  const hostName=new URL(url).hostname;
  const promise=Promise.all([
    window.syncstageDesktop?.networkProfile?.().catch(()=>undefined),
    direct ? gather(hostName).then(ice=>{
      if(ice.stunMs)lastProbe={host:hostName,at:Date.now(),ms:ice.stunMs};
      return ice;
    }).catch(()=>({})):Promise.resolve({}),
  ]).then(([host,ice])=>({host,...ice}));
  cached={key,at:Date.now(),promise};
  return promise;
}

const tested=new WeakSet<Socket>();
export function useNetworkProfile(url:string,direct:boolean,smart:boolean,socket:Socket|null,sharing:boolean){
  const [local,setLocal]=useState<Profile>({});
  const [node,setNode]=useState<Profile>({});
  useEffect(()=>{
    if(!smart)return;
    let active=true;
    const run=(refresh=false)=>{
      setLocal({pending:true});
      void inspectNetwork(url,direct,refresh).then(data=>{if(active)setLocal(data)});
    };
    run();
    const refresh=()=>run(true);
    window.addEventListener('online',refresh);
    return ()=>{active=false;window.removeEventListener('online',refresh)};
  },[url,direct,smart,socket]);
  useEffect(()=>{
    if(!smart||!socket)return;
    let active=true,working=false;
    const sample=async()=>{
      if(!socket.connected||working||document.hidden)return;
      working=true;
      try{
        const start=performance.now();
        const result=await socket.timeout(2600).emitWithAck('network:status');
        if(!active || !result || !Number.isFinite(result.busy) || !Number.isFinite(result.occupancy))return;
        const latency=performance.now()-start;
        setNode(p=>({...p,latency,busy:result.busy,occupancy:result.occupancy}));
        // One fixed-size transfer after approval. Never use a server-specified
        // size or run a speed test on an active screen share.
        if(sharing||tested.has(socket)||result.probe!==131072||latency>400||result.busy>75)return;
        tested.add(socket);
        const payload=new Uint8Array(131072);
        const at=performance.now();
        const ok=await socket.timeout(3200).emitWithAck('network:upload',payload);
        const ms=performance.now()-at;
        if(active && ok===true && ms>0)setNode(p=>({...p,throughput:payload.length*.008/ms}));
      }catch{ /* Older nodes have no diagnostics. Room traffic is independent. */ }
      finally{working=false}
    };
    const timer=window.setTimeout(sample,650);
    const poll=window.setInterval(sample,15000);
    const reset=()=>setNode({});
    socket.on('disconnect',reset);
    socket.on('connect',sample);
    return ()=>{active=false;clearTimeout(timer);clearInterval(poll);socket.off('connect',sample);socket.off('disconnect',reset)};
  },[socket,smart,sharing]);
  return {...local,...node};
}

export function profileLabels(p:Profile,direct:boolean){
  const h=p.host;
  return [
    ['本机内网',!h?'未确认':h.lan?'接口就绪':'未发现'],
    ['家庭公网',h?.publicWan===true?'公网 WAN · 入站未验':h?.publicWan===false?'上级 NAT':'未确认'],
    ['IPv4 / IPv6',[(p.ipv4?'v4 已响应':''),(p.ipv6?'v6 已响应':p.ipv6Host?'v6 有地址':h?.ipv6Route?'v6 有路由':'')].filter(Boolean).join(' · ')||'未确认'],
    ['UPnP',!h?'未确认':h.gateway?'发现网关':'未发现'],
    ['NAT 探测',!direct?'隐私模式':p.stun?'STUN 已响应':p.stun===false?'未获映射':'未确认'],
  ];
}
