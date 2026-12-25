import {createPublicKey, verify, type KeyObject} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import type {FastifyInstance} from 'fastify';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {canonicalIp} from './clientIp.js';
import {applyClientMinimum,baselineClient,supportsBaseline} from './clientVersion.js';

const channels=['preview','pilot','stable'];
const publicKey=createPublicKey({type:'spki',format:'der',key:Buffer.concat([
  Buffer.from('302a300506032b6570032100','hex'),Buffer.from('NxzwBxii7RqACcbPEDPszmLXmGEa24sm1aOtx0PP5Wc=','base64')
])});
type Ticket={version:string;minSupportedVersion:string;policySignature:string;
  patch:{sha256:string;size:number;signature:string}};
type Lane={revision:number;percent:number;paused:boolean;target:Ticket|null;previous:Ticket|null};
function empty():Lane{return {revision:0,percent:0,paused:false,target:null,previous:null}}
function newer(a:string,b:string){
  const left=a.split('.').map(Number),right=b.split('.').map(Number);
  for(let i=0;i<3;i++)if(left[i]!==right[i])return left[i]>right[i];
  return false;
}
function requireState(ok:unknown,reason:string):asserts ok{if(!ok)throw Error(reason)}
function ticket(input:Ticket,key:KeyObject):Ticket{
  const {version,minSupportedVersion,policySignature,patch:{sha256,size,signature}}=input;
  requireState(supportsBaseline(version)&&supportsBaseline(minSupportedVersion)&&!newer(minSupportedVersion,version),'version');
  requireState(typeof sha256==='string'&&/^[a-f0-9]{64}$/.test(sha256)&&Number.isSafeInteger(size)&&size>0&&size<=128*1024*1024,'artifact');
  const message=['SyncStage-Update-v1',version,minSupportedVersion,'patch',size,sha256].join('\n');
  requireState(typeof signature==='string'&&typeof policySignature==='string'&&
    verify(null,Buffer.from(sha256,'hex'),key,Buffer.from(signature,'base64'))&&
    verify(null,Buffer.from(message),key,Buffer.from(policySignature,'base64')),'signature');
  // URLs, paths and arbitrary notes never come from the management form.
  return {version,minSupportedVersion,policySignature,patch:{sha256,size,signature}};
}

type Change={channel:string;action:string;revision:number;percent:number;ticket?:Ticket;ackFloor?:string;revisions?:number[]};
export class Rollout {
  private db:DatabaseSync;
  private reports=new Set<string>();
  private clearReports?: NodeJS.Timeout;
  private minute=0;
  private minimum=baselineClient;
  constructor(path:string,private key=publicKey,private live=false){
    this.db=new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=2000; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS lanes(channel TEXT PRIMARY KEY,state TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS artifacts(version TEXT PRIMARY KEY,sha TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS admission(id INTEGER PRIMARY KEY CHECK(id=1),policy TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS changes(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,channel TEXT NOT NULL,
        rev INTEGER NOT NULL,action TEXT NOT NULL,version TEXT NOT NULL,floor TEXT NOT NULL,percent INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS results(channel TEXT,version TEXT,ok INTEGER NOT NULL,failed INTEGER NOT NULL,
        PRIMARY KEY(channel,version)) STRICT;`);
    const saved=this.db.prepare('SELECT policy FROM admission WHERE id=1').get();
    if(saved){
      const approved=JSON.parse(String(saved.policy));
      if(!newer(baselineClient,approved.minSupportedVersion))this.minimum=ticket(approved,this.key).minSupportedVersion;
    }
    if(live)applyClientMinimum(this.minimum);
  }
  close(){clearTimeout(this.clearReports);this.reports.clear();this.db.close()}
  lane(channel:string):Lane{
    requireState(channels.includes(channel),'channel');
    const row=this.db.prepare('SELECT state FROM lanes WHERE channel=?').get(channel);
    return row?JSON.parse(String(row.state)):empty();
  }
  status(){
    return {enabled:true,quickRelease:true,baselineClient,minimumClient:this.minimum,channels:channels.map(channel=>{
      const lane=this.lane(channel);
      const stats=this.db.prepare('SELECT ok,failed FROM results WHERE channel=? AND version=?').get(channel,lane.target?.version??'');
      return {channel,...lane,ok:Number(stats?.ok??0),failed:Number(stats?.failed??0)};
    }),history:this.db.prepare('SELECT * FROM changes ORDER BY id DESC LIMIT 16').all()};
  }
  private save(channel:string,lane:Lane,action:string){
    lane.revision++;
    this.db.prepare('INSERT OR REPLACE INTO lanes VALUES(?,?)').run(channel,JSON.stringify(lane));
    this.db.prepare('INSERT INTO changes(at,channel,rev,action,version,floor,percent) VALUES(?,?,?,?,?,?,?)')
      .run(Date.now(),channel,lane.revision,action,lane.target?.version??'',lane.target?.minSupportedVersion??'',lane.percent);
  }
  change(p:Change){
    this.db.exec('BEGIN IMMEDIATE');
    let floor=this.minimum;
    try{
      if(p.action==='promote'||p.action==='minimum')floor=this.batch(p);
      else this.step(p);
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e}
    this.minimum=floor;
    if(this.live)applyClientMinimum(floor);
    return this.status();
  }
  private batch(p:Change){
    requireState(p.channel==='stable'&&Array.isArray(p.revisions)&&p.revisions.length===3&&
      p.revision===p.revisions[2]&&channels.every((c,i)=>this.lane(c).revision===p.revisions![i]),'stale');
    requireState(p.ticket,'artifact');
    const next=ticket(p.ticket,this.key);
    requireState(next.minSupportedVersion===p.ackFloor,'floor');
    const adjust=p.action==='minimum';
    let changed=false;
    for(const channel of channels){
      const lane=this.lane(channel);
      const target=lane.target;
      if(adjust){
        requireState(!lane.paused&&lane.percent===100&&target?.version===next.version&&
          target.patch.sha256===next.patch.sha256&&target.patch.size===next.patch.size&&
          target.policySignature===this.lane('stable').target?.policySignature,'prior');
        requireState(next.minSupportedVersion!==this.minimum||target.policySignature!==next.policySignature,'unchanged');
        lane.target=next;
        this.save(channel,lane,'minimum');
        changed=true;
        continue;
      }
      requireState(!newer(this.minimum,next.minSupportedVersion),'floor');
      // Never resume a stopped rollout or override a partial experiment.
      requireState(!lane.paused&&(!target||lane.percent===100),'unfinished');
      if(target?.policySignature===next.policySignature)continue;
      this.step({...p,channel,revision:lane.revision,action:'stage',ticket:next});
      this.step({...p,channel,revision:lane.revision+1,action:'publish',percent:100});
      changed=true;
    }
    requireState(changed,'unchanged');
    if(!adjust)return this.minimum;
    this.db.prepare('INSERT OR REPLACE INTO admission VALUES(1,?)').run(JSON.stringify(next));
    return next.minSupportedVersion;
  }
  private step(p:Change){
      const {channel,action,revision,percent}=p;
      const lane=this.lane(channel);
      requireState(revision===lane.revision,'stale');
      let event=action;
      if(action==='pauseAll'){
        // Emergency stop always includes every currently active lane, even
        // if another channel advanced while the operator was confirming.
        for(const name of channels){
          const current=this.lane(name);
          if(!current.paused&&current.target){
            current.paused=true;this.save(name,current,action);
          }
        }
      }else if(action==='stage'){
        requireState(p.ticket,'artifact');
        const next=ticket(p.ticket,this.key);
        requireState(!newer(this.minimum,next.minSupportedVersion),'floor');
        const existing=this.db.prepare('SELECT sha FROM artifacts WHERE version=?').get(next.version);
        requireState(!existing||existing.sha===next.patch.sha256,'immutable');
        requireState(!lane.target||newer(next.version,lane.target.version),'version');
        requireState(!lane.target||lane.percent===100||lane.paused,'unfinished');
        this.db.prepare('INSERT OR IGNORE INTO artifacts VALUES(?,?)').run(next.version,next.patch.sha256);
        if(lane.percent===100)lane.previous=lane.target;
        lane.target=next;lane.percent=0;lane.paused=true;
      }else if(action==='pause'){
        requireState(!lane.paused,'paused');
        lane.paused=true;
      }else if(action==='rollback'){
        requireState(lane.previous,'noPrevious');
        requireState(!newer(this.minimum,lane.previous.minSupportedVersion),'floor');
        lane.target=lane.previous;lane.previous=null;lane.percent=100;lane.paused=false;
      }else{
        requireState(action==='publish'&&lane.target,'action');
        requireState(Number.isInteger(percent)&&percent>=1&&percent<=100&&percent>=lane.percent&&
          (lane.paused||percent!==lane.percent),'percent');
        requireState(!newer(this.minimum,lane.target.minSupportedVersion),'floor');
        if(!lane.percent&&newer(lane.target.minSupportedVersion,lane.previous?.minSupportedVersion??this.minimum)){
          requireState(percent===100&&p.ackFloor===lane.target.minSupportedVersion,'floor');
          event='raiseMinimum';
        }
        if(channel!=='preview'){
          const prior=this.lane(channel==='stable'?'pilot':'preview');
          requireState(prior.target?.policySignature===lane.target.policySignature&&prior.percent===100&&!prior.paused,'prior');
        }
        lane.percent=percent;lane.paused=false;
      }
      if(action!=='pauseAll')this.save(channel,lane,event);
  }
  // This endpoint is registered only on the private management socket.
  manage(req:IncomingMessage,res:ServerResponse){
    const respond=(status:number,body:unknown)=>{
      res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','Connection':'close'});
      res.end(JSON.stringify(body));
    };
    if(req.method==='GET')return respond(200,this.status());
    if(req.method!=='POST')return respond(405,{});
    let body='';
    req.setEncoding('utf8');
    req.on('data',chunk=>{if(body.length<=4096)body+=chunk});
    req.on('end',()=>{
      if(body.length>4096)return respond(413,{error:'size'});
      try{respond(200,this.change(JSON.parse(body)))}
      catch(e){respond(409,{error:e instanceof Error && /^[a-zA-Z]+$/.test(e.message)?e.message:'invalid'})}
    });
  }
  routes(app:FastifyInstance,proxy=false){
    app.get<{Params:{channel:string};Querystring:{nonce:string}}>('/api/updates/:channel',async(req,reply)=>{
      reply.header('Cache-Control','no-store');
      const {channel}=req.params,{nonce}=req.query;
      if(!channels.includes(channel)||typeof nonce!=='string'||!/^[0-9a-f]{32}$/.test(nonce))return reply.code(400).send({});
      const lane=this.lane(channel);
      if(!lane.revision)return reply.code(204).send();
      return {channel,nonce,...lane};
    });
    app.post<{Body:{channel:string;version:string;result:string}}>('/api/update-result',{bodyLimit:256},async(req,reply)=>{
      const {channel,version,result}=req.body??{};
      if(!channels.includes(channel)||!['ok','failed'].includes(result)||this.lane(channel).target?.version!==version||
        typeof version!=='string')return reply.code(400).send({});
      // Voluntary, advisory counters only. No client identifier or error text.
      const minute=Math.floor(Date.now()/60000);
      if(minute!==this.minute){
        this.minute=minute;
        this.reports.clear();
        clearTimeout(this.clearReports);
        this.clearReports=setTimeout(()=>this.reports.clear(),60000).unref();
      }
      const forwarded=req.headers['x-syncstage-client'];
      const source=proxy&&typeof forwarded==='string'&&canonicalIp(forwarded)||req.ip;
      if(this.reports.has(source)||this.reports.size>=4096)return reply.code(429).send({});
      this.reports.add(source);
      this.db.prepare(`INSERT INTO results VALUES(?,?,?,?) ON CONFLICT(channel,version)
        DO UPDATE SET ok=ok+excluded.ok,failed=failed+excluded.failed`)
        .run(channel,version,Number(result==='ok'),Number(result==='failed'));
      return reply.code(204).send();
    });
  }
}
