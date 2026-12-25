import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {request} from 'node:https';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import WebSocket from 'ws';
import {setup} from './passkeyFixture.mjs';
import {labMedia} from '../dist/labMedia.js';
import {encryptJsonPayload,generateRandomPassphrase} from '../../web/src/utils/e2eeCrypto.ts';

test('Caddy lab routes over local TLS, no system trust or public listener',{skip:!process.env.SS_CADDY_TEST},async t=>{
  const bin=resolve(process.env.SS_CADDY_TEST);
  assert.equal(createHash('sha256').update(readFileSync(bin)).digest('hex'),'586d4a4cd74bdfd2951b6b81766a32904ffa69c4f1c3d521da3870a2120f1d31');
  const dir=mkdtempSync(join(tmpdir(),'cinema-tls-'));
  const listener=createServer().listen(0,'127.0.0.1');await once(listener,'listening');
  const port=listener.address().port;listener.close();await once(listener,'close');
  const origin='https://cinema.example.test:'+port;
  const managementSocket=process.platform==='win32'?'\\\\.\\pipe\\cinema-test-'+crypto.randomUUID():'/tmp/ss-'+crypto.randomUUID()+'.sock';
  const media=labMedia('wss://signal.example.test','http://localhost:7880','fixture',crypto.randomUUID());
  media.close=async()=>{};
  const {app,user,call,db}=await setup(t,origin,{friendsMode:'basic',privateChat:true,managementSocket,media});
  await app.listen({host:'127.0.0.1',port:0});
  const upstream='127.0.0.1:'+app.server.address().port;
  const routes=readFileSync(new URL('../../deploy/room-lab/Caddyfile.inc',import.meta.url),'utf8')
    .replaceAll('cinema-lab:3407',upstream).replaceAll('cinema-lab-livekit:7880','127.0.0.1:1');
  const privacy=readFileSync(new URL('../../deploy/room-lab/Caddyfile.privacy.inc',import.meta.url),'utf8');
  writeFileSync(join(dir,'Caddyfile'),`{
    ${privacy}
    admin off
    auto_https disable_redirects
    skip_install_trust
    persist_config off
    servers {
      protocols h1
    }
}
${origin} {
    bind 127.0.0.1
    tls internal
    ${routes}
}`);
  const child=spawn(bin,['run','--config','Caddyfile','--adapter','caddyfile'],{cwd:dir,
    env:{...process.env,APPDATA:dir,LOCALAPPDATA:dir,USERPROFILE:dir,XDG_DATA_HOME:dir,XDG_CONFIG_HOME:dir},
    stdio:['ignore','ignore','pipe'],windowsHide:true});
  let stderr='';child.stderr.on('data',buf=>stderr+=buf);
  t.after(async()=>{
    if(child.exitCode===null){const end=once(child,'exit');child.kill();await end}
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
  });
  const root=join(dir,'Caddy','pki','authorities','local','root.crt');
  for(let n=0;n<100&&!existsSync(root)&&child.exitCode===null;n++)await wait(100);
  assert.ok(existsSync(root),'local CA unavailable');
  const ca=readFileSync(root);
  function send(path,body,source){
    return new Promise((accept,reject)=>{
      const req=request(origin+path,{family:4,lookup:(_,__,cb)=>cb(null,'127.0.0.1',4),ca,agent:false,method:body?'POST':'GET',
        headers:{'content-type':'application/json','x-syncstage-version':'5.3.0',...(source?{origin:source}:{})}},res=>{
          let text='';res.on('data',buf=>text+=buf);
          res.on('end',()=>accept({status:res.statusCode,headers:res.headers,text}));
        });
      req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
    });
  }
  let page;
  for(let i=0;i<60&&child.exitCode===null;i++){
    try{page=await send('/lab/passkey');break}catch{await wait(120)}
  }
  assert.ok(page,'local TLS listener unavailable');
  assert.equal(page.status,200);assert.match(page.headers['content-security-policy'],/frame-ancestors 'none'/);
  assert.match(page.text,/用手机扫码/);
  assert.equal((await send('/lab/api/account',{action:'policy'},origin)).status,403);
  const begin=await send('/lab/api/account',{action:'keyBegin',purpose:'keyLogin'});
  assert.equal(begin.status,200);
  const payload={id:JSON.parse(begin.text).id,action:'options'};
  assert.equal((await send('/lab/passkey/browser',payload,'https://wrong.example.test')).status,403);
  const opts=await send('/lab/passkey/browser',payload,origin);
  assert.equal(opts.status,200);assert.equal(JSON.parse(opts.text).get.rpId,'cinema.example.test');
  assert.equal((await send('/lab/passkey/anything')).status,404);
  assert.equal((await send('/lab/api/health')).status,200);
  assert.equal((await send('/lab/api/updates/stable?nonce='+'ab'.repeat(16))).status,204);
  assert.equal((await send('/lab/updates',{action:'pause'})).status,404);
  assert.equal((await send('/lab/api/updates/stable',{action:'pause'})).status,404);
  assert.equal((await send('/lab/api/update-result',{result:'unknown'})).status,400);
  assert.equal((await send('/lab/api/chat/extra')).status,404);
  async function handshake(token,extra={}){
    const ws=new WebSocket(origin.replace('https:','wss:')+'/lab/api/chat',{
      family:4,lookup:(_,__,cb)=>cb(null,'127.0.0.1',4),ca,agent:false,handshakeTimeout:3000,
      headers:{authorization:'Bearer '+token,'X-SyncStage-Version':'5.3.0',...extra}
    });
    ws.on('error',()=>{});
    try{
      const [hello]=await once(ws,'message',{signal:AbortSignal.timeout(5000)});
      return JSON.parse(hello.toString());
    }finally{ws.terminate()}
  }
  for(let attempt=0;attempt<2;attempt++){
    const hello=await handshake(user.token);
    assert.equal(hello.viewer,user.account.handle);
    assert.equal(hello.sid,user.account.current);
  }
  await assert.rejects(handshake(user.token,{'X-SyncStage-Version':'5.2.0'}),/Unexpected server response: 426/);
  await assert.rejects(handshake(user.token,{origin}),/Unexpected server response: 403/);
  // Exercise a valid RTC handshake up to an intentionally unavailable local
  // upstream. The proxy must log the 502 without including the media token.
  db.prepare("INSERT INTO grants(id,label,created,redeemBy,activated) VALUES('qa2','lab',1,1,1)").run();
  db.prepare("INSERT INTO account_links SELECT 'qa2',id,1 FROM accounts").run();
  const creation=await app.inject({url:'/api/rooms',method:'POST',headers:{
    authorization:'Bearer '+user.token,'x-syncstage-version':'5.3.0'},
    payload:{nickname:'qa2',keyCheck:await encryptJsonPayload(generateRandomPassphrase(),{lab:1})}});
  assert.equal(creation.statusCode,200);
  const mediaToken=creation.json().livekitToken;
  assert.equal((await send('/lab/livekit/rtc?access_token='+mediaToken)).status,502);
  assert.equal((await call('logout',{},user.token)).statusCode,200);
  await assert.rejects(handshake(user.token),/Unexpected server response: 401/);
  const canary='sec5-'+crypto.randomUUID();
  assert.equal((await send('/lab/internal/check')).status,404);
  const path='/lab/livekit/rtc?access_token='+canary;
  assert.equal((await send(path)).status,403);
  await app.close();
  const failure=await send(path);
  assert.equal(failure.status,502);
  await wait(100);
  assert(!failure.text.includes(canary)&&!stderr.includes(canary)&&!stderr.includes(user.token)&&!stderr.includes(mediaToken));
  assert(stderr.includes('"status":502'),'proxy status diagnostics should remain available');
});
