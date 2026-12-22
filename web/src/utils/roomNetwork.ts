export type RouteKind = 'lan'|'local'|'public'|'nat'|'direct'|'relay'|'checking';
export const routeNames:Record<RouteKind|'mixed'|'waiting',string> = {
  lan:'局域网直连',local:'同机 P2P',public:'公网直连',nat:'P2P 穿透',direct:'P2P 直连',
  relay:'服务器中继',checking:'协商中',mixed:'混合连接',waiting:'等待好友',
};

export type RouteSample = {
  kind:RouteKind; loss?:number; rtt?:number; protocol?:string; family?:string; evidence?:string;
  up?:number; down?:number;
};
type Endpoint = {candidateType?:string;address?:string;ip?:string;protocol?:string;relayProtocol?:string;url?:string};

// protocol describes the relay-to-peer leg (typically UDP even for TLS).
// Only the selected local relay can prove how this client reached TURN.
function transportLabel(local:Endpoint){
  if(local.candidateType!=='relay')return local.protocol?.toUpperCase();
  const transport=local.relayProtocol?.toLowerCase();
  const secure=/^turns:(?:\[[^\]]+\]|[^:/?#]+)(?::(\d{1,5}))?(?:\?|$)/i.exec(local.url??'');
  if(transport==='tls' || (secure && transport!=='udp')){
    return secure?.[1]==='443'?'TURN/TLS 443':'TURN/TLS';
  }
  if(transport==='udp'||transport==='tcp')return 'TURN/'+transport.toUpperCase();
  return 'TURN';
}

function scope(ip:string) {
  if(ip==='::1'||ip.startsWith('127.'))return 'loop';
  if(ip.includes(':')){
    if(/^(f[cd]|fe[89ab])/i.test(ip))return 'private';
    if(/^[23][0-9a-f]{3}:/i.test(ip)&&!/^2001:db8:/i.test(ip))return 'public';
    return 'unknown';
  }
  if(!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip))return 'unknown';
  const parts=ip.split('.').map(Number);
  const [a,b,c]=parts;
  if(parts.some(n=>n>255)||!a||a>=224)return 'unknown';
  if(a===10||a===192&&b===168||a===172&&b>=16&&b<=31||a===169&&b===254)return 'private';
  if(a===100&&b>=64&&b<=127||a===198&&(b===18||b===19||b===51&&c===100)||
    a===192&&b===0||a===203&&b===0&&c===113)return 'unknown';
  return 'public';
}

// Only the *selected* ICE pair is evidence of a route. Keep IPs, ports, network
// names and SDP out of application state, diagnostics, and coordination traffic.
// A common global IPv6 /64 is useful LAN evidence even without NAT.
// Expand compressed hextets only in the temporary sampling scope.
function v6Network(ip:string){
  if(!ip.includes(':') || scope(ip)!=='public' || !/^[0-9a-f:]+$/.test(ip))return;
  const halves=ip.split('::');
  if(halves.length>2)return;
  const left=halves[0]?halves[0].split(':'):[],right=halves[1]?halves[1].split(':'):[];
  const gap=8-left.length-right.length;
  if(halves.length===1?gap!==0:gap<=0)return;
  const parts=[...left,...Array(gap).fill('0'),...right];
  if(parts.some(x=>!x.length||x.length>4))return;
  return parts.slice(0,4).map(x=>parseInt(x,16)).join(':');
}

export function classifyPair(local:Endpoint={},remote:Endpoint={}):RouteSample {
  const addr=(e:Endpoint)=>(e.address||e.ip||'').toLowerCase().replace(/^::ffff:/,'');
  const a=addr(local), b=addr(remote), l=scope(a), r=scope(b);
  const types=[local.candidateType,remote.candidateType];
  let kind:RouteKind='direct';
  if(types.includes('relay'))kind='relay';
  else if(types.some(t=>t==='srflx'||t==='prflx'))kind='nat';
  else if(types.every(t=>t==='host')){
    if((l==='loop'&&r==='loop')||(l!=='unknown'&&a===b))kind='local';
    else if(l==='private'&&r==='private')kind='lan';
    else if(l==='public'&&r==='public')kind='public';
  }
  const known=r!=='unknown'?b:l!=='unknown'?a:'';
  return {kind,protocol:transportLabel(local),family:known?(known.includes(':')?'IPv6':'IPv4'):undefined,
    evidence:types.every(Boolean)?types.join(' ↔ '):undefined};
}

export function routeSummary(paths:RouteKind[]){
  if(!paths.length)return 'waiting';
  if(paths.includes('checking'))return 'checking';
  return new Set(paths).size>1?'mixed':paths[0];
}

export function roomMode(smart:boolean,mode?:string,wan?:boolean) {
  return smart?'智能房':mode==='cloud'?'云服务器':wan?'家庭公网':mode?'局域网':'连接中';
}

// Counters only. No frame readback, packet hooks or additional network probes.
export type RoomNetwork = {
  rtt?:number; up?:number; down?:number; loss?:number; fps?:number;
  budget?:number; automatic?:boolean;
  viewers?:Record<string,import('./smartCodec').WatchSample>;
  sourceBudget?:number; sharedExit?:boolean;
  recovery?:Record<string,string>; links?:Record<string,RouteSample>; server?:RouteSample;
  video?:{from?:string;via?:string;children:string[];parents:[string,string][];relayed:string[]};
  bandwidth?:number;
};

type Counter = {at:number; received:number; sent:number; packets:number; lost:number};
export class NetworkSampler {
  links:Record<string,RouteSample>={};
  server?:RouteSample;
  private previous = new Map<string,Counter>();
  private frames?:number;
  private at = performance.now();
  sample(reports:Map<string,RTCStatsReport>,uploads:number,now=performance.now()){
    this.links={};this.server=undefined;
    // Compare only inside this sample. Never persist or signal interface addresses.
    const publicMappings=new Set<string>(),networks=new Set<string>();
    const address=(v?:Endpoint)=>(v?.address||v?.ip||'').toLowerCase().replace(/^::ffff:/,'');
    let serverExit:boolean|undefined;
    for(const report of reports.values())report.forEach(row=>{
      if(row.type!=='local-candidate'||!['host','srflx','prflx'].includes(row.candidateType))return;
      const ip=address(row);
      if(scope(ip)==='public')publicMappings.add(ip);
      const net=v6Network(ip);
      if(net)networks.add(net);
    });
    const next = new Map<string,Counter>();
    let rtt:number|undefined, up=0, down=0, packets=0, lost=0, bandwidth:number|undefined, measured=false;
    for(const [id,report] of reports){
      const selected = new Set<string>();
      report.forEach(row=>{if(row.type==='transport' && row.selectedCandidatePairId)selected.add(row.selectedCandidatePairId)});
      let pair:RTCStats|undefined;
      let nominations=0;
      let count=0, drops=0;
      report.forEach(row=>{
        if(row.type==='candidate-pair' && selected.has(row.id) && (!row.state||row.state==='succeeded'))pair=row;
        if(row.type==='candidate-pair' && !selected.size && row.nominated && row.state==='succeeded'){
          nominations++;
          pair=row;
        }
        if(row.type==='inbound-rtp'){
          count+=row.packetsReceived||0;
          drops+=row.packetsLost||0;
        }
      });
      if(!pair||nominations>1)continue;
      const ice=pair as RTCIceCandidatePairStats;
      const remote=report.get?.(ice.remoteCandidateId);
      const route=classifyPair(report.get?.(ice.localCandidateId),remote);
      // Prefer the publisher's selected pair. TURN addresses are not the SFU.
      if((id==='publish'||(id==='subscribe'&&serverExit===undefined)) && route.kind!=='relay' && remote){
        const ip=address(remote),net=v6Network(ip);
        const hostPair=remote.candidateType==='host' && report.get?.(ice.localCandidateId)?.candidateType==='host';
        serverExit=route.kind==='lan'||route.kind==='local'||scope(ip)==='loop'||
          publicMappings.has(ip) || !!(net && networks.has(net)) || (hostPair && scope(ip)==='private');
      }
      if(ice.currentRoundTripTime!==undefined)route.rtt=ice.currentRoundTripTime*1000;
      if(id.startsWith('direct:'))this.links[id.slice(7)]=route;
      else if(!this.server || id==='subscribe')this.server=route;
      if(ice.currentRoundTripTime!==undefined)rtt=Math.max(rtt||0,ice.currentRoundTripTime*1000);
      if(id.startsWith('direct:') && route.kind!=='lan' && route.kind!=='local' &&
          Number.isFinite(ice.availableOutgoingBitrate))bandwidth=Math.max(bandwidth??0,ice.availableOutgoingBitrate!);
      const key=id+'-'+ice.id;
      const before=this.previous.get(key);
      const point={at:now,received:ice.bytesReceived||0,sent:ice.bytesSent||0,packets:count,lost:drops};
      next.set(key,point);
      if(!before || now<=before.at)continue;
      measured=true;
      route.up=Math.max(0,point.sent-before.sent)*.008/(now-before.at);
      up+=route.up;
      route.down=Math.max(0,point.received-before.received)*.008/(now-before.at);
      down+=route.down;
      const delivered=Math.max(0,count-before.packets), missing=Math.max(0,drops-before.lost);
      if(delivered+missing>=25)route.loss=100*missing/(delivered+missing);
      packets+=delivered;
      lost+=missing;
    }
    this.previous=next;
    const fps=this.previous.size && this.frames!==undefined && now>this.at ? 1000*(uploads-this.frames)/(now-this.at) : undefined;
    this.frames=uploads;this.at=now;
    return {...(serverExit===undefined?{}:{sharedExit:serverExit}),rtt,up:measured?up:undefined,down:measured?down:undefined,
      loss:packets+lost>0?100*lost/(packets+lost):undefined, fps, bandwidth};
  }
}

// Mbps. A missing estimate is not permission to start forwarding. The optional
// idle upload measurement seeds data-only links, never overrides low live BWE.
export type ExitChoice={shared?:boolean; uplink?:number};
type Sample = {rtt?:number; loss?:number; bandwidth?:number; probe?:number; sharedExit?:boolean; uplink?:number};
export function usableUpload(sample:Sample,compressed=false) {
  // A probe to a co-located coordinator may measure the LAN, not the WAN.
  const observed=sample.bandwidth!==undefined ? sample.bandwidth/1e6 : sample.sharedExit?undefined:sample.probe;
  const measured=sample.sharedExit && sample.uplink && sample.uplink>0 && Number.isFinite(sample.uplink)
    ? Math.min(sample.uplink,observed??Infinity) : observed;
  if(measured===undefined || !Number.isFinite(measured) || measured<0)return undefined;
  // Keep room for speech and other traffic. Admission also includes packet overhead.
  if(compressed){
    // Only relax the voice/other-traffic reserve on a measured healthy path.
    const fraction=(sample.loss??0)>4 || (sample.rtt??0)>200 ? .60 :
      sample.loss!==undefined && sample.loss<1 && sample.rtt!==undefined && sample.rtt<100 ? .78 : .70;
    return Math.max(0,Math.min(100,Math.floor(measured*fraction*20)/20));
  }
  return Math.max(0,Math.min(100,Math.floor(measured*.7)));
}
export function estimateBudget(previous:number, sample:Sample) {
  const target=usableUpload(sample)??0;
  if((sample.rtt??0)>200 || (sample.loss??0)>4)return Math.min(target,Math.floor(previous*.65));
  return Math.min(36,target,previous+2);
}
