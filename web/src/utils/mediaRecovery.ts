import type { Socket } from 'socket.io-client';

export type Endpoint = {identity:string; sid:string};
type Message = {identity:string; from:string; to:string; data:string};

// Only peers which explicitly opt in are advertised. A server-generated
// generation is stable on a socket resume but rotates when a client rejoins.
export class RoomSignal {
  readonly peers = new Map<string,Endpoint>();
  self?:Endpoint;
  private readonly nonce = crypto.randomUUID();
  private readonly socket:Socket;
  private readonly identity:string;
  private readonly refresh:()=>void;
  private readonly deliver:(from:Endpoint,data:Uint8Array)=>void;
  private registration?:number;

  constructor(socket:Socket,identity:string,refresh:()=>void,deliver:(from:Endpoint,data:Uint8Array)=>void) {
    this.socket=socket;
    this.identity=identity;
    this.refresh=refresh;
    this.deliver=deliver;
    socket.on('connect',this.register).on('mesh:signal',this.receive).on('mesh:roster',this.roster);
    this.register();
  }
  get online(){return this.socket.connected}
  private register=()=>{
    clearTimeout(this.registration);
    if(!this.online)return;
    this.socket.emit('mesh:register',this.nonce);
    // Also covers a rapid React remount within the server's registration limiter.
    this.registration=window.setTimeout(()=>{
      if(this.online)this.socket.emit('mesh:register',this.nonce);
    },1200);
  };
  private roster=(list:Endpoint[])=>{
    if(!Array.isArray(list)||list.length>128||list.some(e=>!e?.identity||!/^m_[a-f0-9]{32}$/.test(e.sid)))return;
    const self=list.find(e=>e.identity===this.identity);
    if(!self)return;
    clearTimeout(this.registration);
    const previous=new Map(this.peers);
    if(self.sid!==this.self?.sid)previous.clear();
    this.self=self;
    this.peers.clear();
    for(const e of list)if(e.identity!==this.identity){
      const old=previous.get(e.identity);
      this.peers.set(e.identity,old?.sid===e.sid?old:e);
    }
    this.refresh();
  };
  private receive=(msg:Message)=>{
    const peer=this.peers.get(msg?.identity);
    if(peer && peer.sid===msg.from && this.self?.sid===msg.to && typeof msg.data==='string' && msg.data.length<=32768)
      this.deliver(peer,new TextEncoder().encode(msg.data));
  };
  send(peer:Endpoint,data:string){
    if(!this.online || !this.self || this.peers.get(peer.identity)!==peer || data.length>32768)
      throw Error('Mesh signaling unavailable');
    this.socket.emit('mesh:signal',{from:this.self.sid,to:peer.sid,data});
  }
  dispose(){
    clearTimeout(this.registration);
    this.socket.off('connect',this.register).off('mesh:signal',this.receive).off('mesh:roster',this.roster);
    if(this.online)this.socket.emit('mesh:leave',this.nonce);
    this.peers.clear();
  }
}

// Let the SDK do its ICE restart first. Only take over after a failed
// initial join or terminal disconnect. One timer, one connection attempt.
export class MediaRecovery {
  private timer?:number;
  private running=false;
  private stopped=false;
  private failures=0;
  private readonly connect:(retry:boolean)=>Promise<void>;
  private readonly report:(error:unknown)=>void;
  private readonly ready:()=>boolean;
  constructor(connect:(retry:boolean)=>Promise<void>,ready:()=>boolean,report:(error:unknown)=>void) {
    this.connect=connect; this.ready=ready; this.report=report;
    window.addEventListener('online',this.retry);
  }
  success=()=>{
    this.failures=0;
    clearTimeout(this.timer);
    this.timer=undefined;
  };
  lost=()=>{
    if(this.stopped||this.running||this.timer!==undefined)return;
    const delay=Math.min(30000,1000*2**Math.min(this.failures++,5));
    this.timer=window.setTimeout(this.retry,delay+Math.floor(Math.random()*350));
  };
  retry=()=>{void this.run(true)};
  async run(retry=false){
    if(this.running||this.stopped||this.ready())return;
    clearTimeout(this.timer);
    this.timer=undefined;
    this.running=true;
    try {
      if(navigator.onLine!==false)await this.connect(retry);
    } catch(err) {
      if(!this.stopped)this.report(err);
    } finally {
      this.running=false;
      if(!this.ready())this.lost();
    }
  }
  dispose(){
    this.stopped=true;
    clearTimeout(this.timer);
    window.removeEventListener('online',this.retry);
  }
}

export async function renewMedia(socket:Socket|null, url:string, token:string) {
  if(!socket?.connected)return {url,token};
  try {
    const next=await socket.timeout(2200).emitWithAck('media:renew');
    if(next && typeof next.token==='string' && next.token && next.url===url)return {url,token:next.token};
  } catch { /* 5.1.5 coordinators do not implement renewal. */ }
  return {url,token};
}
