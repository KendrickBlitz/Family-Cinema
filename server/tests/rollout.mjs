import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {request} from 'node:http';
import {setup} from './passkeyFixture.mjs';
import Fastify from 'fastify';
import {Rollout} from '../dist/rollout.js';
import {supportsClient,upgradeReply,applyClientMinimum,baselineClient} from '../dist/clientVersion.js';

const {privateKey,publicKey}=generateKeyPairSync('ed25519');
function ticket(version='5.4.0',floor='5.3.0',sha256='ab'.repeat(32)){
  const signature=bytes=>sign(null,bytes,privateKey).toString('base64');
  return {version,minSupportedVersion:floor,patch:{size:56,sha256,signature:signature(Buffer.from(sha256,'hex'))},
    policySignature:signature(Buffer.from(['SyncStage-Update-v1',version,floor,'patch',56,sha256].join('\n')))};
}
test('one confirmation promotes signed bytes atomically and protects admission on restart',t=>{
  const dir=mkdtempSync(join(tmpdir(),'ss-batch-'));
  const open=()=>new Rollout(join(dir,'test.db'),publicKey,true);
  let s=open();
  t.after(()=>{s.close();applyClientMinimum(baselineClient);rmSync(dir,{recursive:true,force:true})});
  const request=(action='promote',candidate=ticket())=>({action,channel:'stable',revision:s.lane('stable').revision,
    revisions:s.status().channels.map(l=>l.revision),ticket:candidate,ackFloor:candidate.minSupportedVersion});
  assert.throws(()=>s.change({...request(),ackFloor:'5.4.0'}),/floor/);
  assert.throws(()=>s.change({...request(),ticket:{...ticket(),minSupportedVersion:'5.4.0'}}),/signature/);
  const original=request();
  s.change({channel:'pilot',revision:0,action:'stage',ticket:ticket()});
  assert.throws(()=>s.change(original),/stale/);
  const before=s.status();
  assert.throws(()=>s.change(request()),/unfinished/);
  assert.deepEqual(s.status(),before);
  s.change({action:'stage',channel:'preview',revision:0,ticket:ticket()});
  s.change({action:'publish',channel:'preview',revision:1,percent:100});
  s.change({action:'publish',channel:'pilot',revision:1,percent:100});
  s.change(request());
  assert.deepEqual(s.status().history.map(x=>x.action),['publish','stage','publish','publish','stage','stage']);
  assert.throws(()=>s.change(request()),/unchanged/);
  const raised=ticket('5.4.0','5.4.0');
  assert.throws(()=>s.change(request('minimum',ticket('5.4.0','5.4.0','ff'.repeat(32)))),/prior/);
  s.change(request('minimum',raised));
  s.close();s=open();
  assert.equal(supportsClient('5.3.0'),false);
  assert.equal(upgradeReply.minSupportedVersion,'5.4.0');
  assert.throws(()=>s.change(request('promote',ticket('5.5.0'))),/floor/);
  s.change(request('minimum'));
  assert.ok(supportsClient('5.3.0'));
  s.change(request('promote',ticket('5.5.0')));
  assert.deepEqual(s.status().history.slice(0,6).map(x=>x.channel+'/'+x.action),
    ['stable/publish','stable/stage','pilot/publish','pilot/stage','preview/publish','preview/stage']);
  assert.ok(s.status().channels.every(l=>l.previous.version==='5.4.0'&&l.percent===100));
  s.change({action:'pauseAll',channel:'stable',revision:s.lane('stable').revision});
  assert.throws(()=>s.change(request('promote',ticket('5.6.0'))),/unfinished/);
  assert.throws(()=>s.change(request('minimum',ticket('5.5.0','5.4.0'))),/prior/);
});
test('staged promotion, authenticated metadata, pause, stale writes and rollback survive restart',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ss-rollout-'));
  const open=()=>new Rollout(join(dir,'test.db'),publicKey);
  let service=open();
  const app=Fastify();
  t.after(async()=>{await app.close();service.close();rmSync(dir,{recursive:true,force:true})});
  service.routes(app);
  const nonce='bc'.repeat(16), url='/api/updates/stable?nonce='+nonce;
  assert.equal((await app.inject(url)).statusCode,204);
  assert.equal((await app.inject('/updates')).statusCode,404);
  assert.equal((await app.inject('/api/updates/stable')).statusCode,400);
  const change=(channel,action,percent,candidate,ackFloor)=>service.change({channel,action,percent,ackFloor,revision:service.lane(channel).revision,ticket:candidate});
  const stage=(c,candidate)=>change(c,'stage',0,candidate);
  const release=(c,n=100)=>change(c,'publish',n);
  assert.throws(()=>stage('preview',{...ticket(),version:'5.6.0'}),/signature/);
  assert.throws(()=>stage('stable',{...ticket(),patch:{...ticket().patch,signature:''}}),/signature/);
  stage('stable',ticket());
  assert.throws(()=>release('stable'),/prior/);
  assert.throws(()=>stage('pilot',ticket('5.4.0','5.3.0','ff'.repeat(32))),/immutable/);
  for(const channel of ['preview','pilot']){
    stage(channel,ticket());release(channel);
  }
  release('stable',5);
  assert.throws(()=>release('stable',4),/percent/);
  const r=await app.inject(url);
  assert.equal(r.headers['cache-control'],'no-store');
  assert.equal(r.json().nonce,nonce);
  assert.equal(r.json().percent,5);
  change('stable','pause');
  assert.equal((await app.inject(url)).json().paused,true);
  assert.throws(()=>service.change({action:'publish',revision:2,channel:'stable',percent:100}),/stale/);
  release('stable');
  const post=()=>app.inject({method:'POST',url:'/api/update-result',payload:{channel:'stable',version:'5.4.0',result:'ok'}});
  assert.equal((await post()).statusCode,204);
  assert.equal((await post()).statusCode,429);
  for(const channel of ['preview','pilot','stable']){
    stage(channel,ticket('5.5.0','5.4.0'));
    assert.throws(()=>release(channel,50),/floor/);
    assert.throws(()=>release(channel),/floor/);
    change(channel,'publish',100,undefined,'5.4.0');
    assert.equal(service.status().history[0].action,'raiseMinimum');
  }
  change('stable','pauseAll');
  assert.ok(service.status().channels.every(l=>l.paused));
  change('stable','rollback');
  service.close();service=open();
  assert.equal(service.status().channels[2].ok,1);
  assert.equal(service.status().history[0].action,'rollback');
  assert.equal(service.lane('stable').target.version,'5.4.0');
});

test('coordinator management socket pause is visible over read-only HTTP',async t=>{
  const socketPath=process.platform==='win32'?'\\\\.\\pipe\\cinema-test-'+crypto.randomUUID():'/tmp/ss-'+crypto.randomUUID()+'.sock';
  const {app}=await setup(t,undefined,{managementSocket:socketPath});
  const local=payload=>new Promise((resolve,reject)=>{
    request({socketPath,path:'/updates',method:payload?'POST':'GET',agent:false},res=>{
      let body='';res.on('data',s=>body+=s);
      res.on('end',()=>resolve(JSON.parse(body)));
    }).on('error',reject).end(JSON.stringify(payload));
  });
  assert.equal((await local()).channels.length,3);
  const change={channel:'stable',action:'pause',revision:0};
  assert.equal((await local(change)).history[0].action,'pause');
  assert.equal((await local(change)).error,'stale');
  const result=await app.inject('/api/updates/stable?nonce='+'cd'.repeat(16));
  assert.equal(result.json().paused,true);
  assert.equal((await app.inject({method:'POST',url:'/updates',payload:change})).statusCode,404);
});
