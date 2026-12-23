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
import {setup} from './passkeyFixture.mjs';

test('Caddy lab routes over local TLS, no system trust or public listener',{skip:!process.env.SS_CADDY_TEST},async t=>{
  const bin=resolve(process.env.SS_CADDY_TEST);
  assert.equal(createHash('sha256').update(readFileSync(bin)).digest('hex'),'586d4a4cd74bdfd2951b6b81766a32904ffa69c4f1c3d521da3870a2120f1d31');
  const dir=mkdtempSync(join(tmpdir(),'cinema-tls-'));
  const listener=createServer().listen(0,'127.0.0.1');await once(listener,'listening');
  const port=listener.address().port;listener.close();await once(listener,'close');
  const origin='https://cinema.example.test:'+port;
  const {app}=await setup(t,origin);
  await app.listen({host:'127.0.0.1',port:0});
  const upstream='127.0.0.1:'+app.server.address().port;
  const routes=readFileSync(new URL('../../deploy/room-lab/Caddyfile.inc',import.meta.url),'utf8')
    .replaceAll('cinema-lab:3407',upstream).replaceAll('cinema-lab-livekit:7880','127.0.0.1:1');
  writeFileSync(join(dir,'Caddyfile'),`{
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
  assert.ok(existsSync(root),stderr.slice(-700));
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
  assert.ok(page,stderr.slice(-720));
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
});
