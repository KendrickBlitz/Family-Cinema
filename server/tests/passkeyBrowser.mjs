// Opt-in, isolated Edge profile and CDP virtual authenticators only.
import {createInterface} from 'node:readline';
import {createServer} from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {existsSync,readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {setup} from './passkeyFixture.mjs';

async function browser(t){
  // Exercise the same redirect and POST as the native one-shot listener, including clearing the fragment.
  const html=readFileSync(new URL('../../desktop/src/sys/passkey.rs',import.meta.url),'utf8').match(/const COMPLETE: &str = r#"([\s\S]*?)"#;/)[1];
  const handoffs=new Map();
  const loop=createServer(async(req,res)=>{
    if(req.url==='/complete'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(html);return}
    if(req.url==='/handoff'&&req.method==='POST'&&req.headers.origin==='http://127.0.0.1:'+callback){
      let body='';for await(const chunk of req)body+=chunk;
      const {state,ticket}=JSON.parse(body);handoffs.set(state,ticket);
      res.end();return;
    }
    res.writeHead(404);res.end();
  });
  loop.listen(0,'127.0.0.1');await once(loop,'listening');
  const callback=loop.address().port;
  t.after(()=>loop.close());
  const folder=mkdtempSync(join(tmpdir(),'ss-edge-'));
  const bin=join(process.env['ProgramFiles(x86)'],'Microsoft','Edge','Application','msedge.exe');
  const edge=spawn(bin,['--user-data-dir='+folder,'--remote-debugging-port=0','--no-first-run','--no-default-browser-check',
    '--disable-background-networking','--disable-sync','--disable-extensions','--headless=new','about:blank'],{windowsHide:true,stdio:'ignore'});
  let socket,n=0;
  t.after(async()=>{
    if(socket?.readyState===1)socket.send(JSON.stringify({id:++n,method:'Browser.close'}));
    for(let i=0;i<30&&edge.exitCode===null;i++)await delay(100);
    socket?.close();if(edge.exitCode===null)edge.kill();
    rmSync(folder,{force:true,recursive:true,maxRetries:6});
  });
  const file=join(folder,'DevToolsActivePort');
  for(let i=0;i<80&&!existsSync(file);i++)await delay(150);
  const port=Number(readFileSync(file,'utf8').split('\n')[0]);
  for(let i=0;i<60;i++){
    const pages=await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());
    const page=pages.find(p=>p.type==='page'&&p.url==='about:blank');
    if(page){socket=new WebSocket(page.webSocketDebuggerUrl);await once(socket,'open');break}
    await delay(100);
  }
  assert.ok(socket);
  const ask=async(method,params={})=>{
    const id=++n;
    socket.send(JSON.stringify({method,params,id}));
    for(;;){
      const [event]=await once(socket,'message',{signal:AbortSignal.timeout(8000)});
      const m=JSON.parse(event.data);
      if(m.id===id){assert.ok(m.result&&!m.result.exceptionDetails,method+' failed');return m.result}
    }
  };
  const js=async expression=>(await ask('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})).result.value;
  await ask('WebAuthn.enable');
  async function device(transport='internal'){
    return (await ask('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport,
      hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}})).authenticatorId;
  }
  const first=await device('cable');
  async function navigate(url,cancel=false){
    await ask('Page.navigate',{url});
    for(let i=0;i<100;i++){
      await delay(80);
      if(await js("document.querySelector('main button:not(:disabled):first-of-type')!==null"))break;
    }
    assert.ok(await js("!!document.querySelector('main button:not(:disabled):first-of-type')"),'options unavailable');
    if(cancel){await js("document.querySelector('#cancel').click()");return}
    // Record only request metadata. Credential data stays inside the real Edge APIs.
    const hint=await js(`(()=>{
      const c=navigator.credentials;
      for(const method of ['get','create']){
        const invoke=c[method].bind(c);
        c[method]=opts=>{window.hint=opts.publicKey.hints?.[0];return invoke(opts)};
      }
      document.querySelector('#phone').click();
      return window.hint;
    })()`);
    assert.equal(hint,'hybrid');
  }
  async function native(uid){
    const proc=spawn('cargo',['test','--manifest-path','desktop/Cargo.toml','--locked','--offline','--bin','SyncStage3D','--','--ignored','--exact','sys::passkey::tests::edge_roundtrip','--nocapture'],
      {cwd:join(import.meta.dirname,'../..'),windowsHide:true,env:{...process.env,LOCALAPPDATA:folder,SS_VIRTUAL_UID:uid},stdio:['ignore','pipe','ignore']});
    const ended=once(proc,'exit');
    let count=0;
    try{
      for await(const line of createInterface({input:proc.stdout})){
        if(!line.startsWith('TEST_BROWSER '))continue;
        const url=line.slice('TEST_BROWSER '.length);
        assert.ok(url.startsWith('http://localhost:3407/passkey#'));
        await navigate(url,count++===1);
      }
      assert.equal((await ended)[0],0,'native browser exchange');
      assert.equal(count,2);
    }finally{if(proc.exitCode===null)proc.kill()}
  }
  async function run(id,second=false){
    const state=randomBytes(32).toString('hex');
    await navigate('http://localhost:3407/passkey#'+id+'.'+callback+'.'+state);
    if(second){
      for(let i=0;i<80;i++){
        await delay(90);
        if(await js("document.querySelector('button').textContent.includes('创建')"))break;
      }
      await ask('WebAuthn.setAutomaticPresenceSimulation',{authenticatorId:first,enabled:false});
      await device('usb');
      await js("document.querySelector('button').click()");
    }
    for(let i=0;i<80;i++){
      await delay(90);
      if(handoffs.has(state))return handoffs.get(state);
    }
    throw new Error('No handoff: '+await js("document.querySelector('p')?.textContent"));
  }
  return {run,native};
}

test('Edge virtual phone flow · hybrid hint, create, login, step-up, second key, remove, recovery, old snapshot',
  {skip:process.env.SS_TEST_EDGE!=='1',timeout:90000},async t=>{
  const {app,user,db,call,code,restore,params}=await setup(t);
  await app.listen({host:'127.0.0.1',port:3407});
  const edge=await browser(t);
  async function prove(purpose,params={},token=user.token,second=false){
    const res=await call('keyBegin',{purpose,...params},token);
    assert.equal(res.statusCode,200,'begin '+purpose+' '+res.json().error);
    const {id,verifier}=res.json();
    const ticket=await edge.run(id,second);
    return {verifier,ticket,...params};
  }
  const ok=async(action,data,token)=>{
    const r=await call(action,data,token);
    assert.equal(r.statusCode,200,action+' '+r.json().error);
    return r.json();
  };
  const added=await ok('keyAdd',await prove('keyAdd',{name:'Test computer',code:await code('keyAdd',user.token)}),user.token);
  const id=added.account.passkeys[0].id;
  assert.deepEqual(Object.keys(added.account.passkeys[0]).sort(),['created','id','label','used']);
  await edge.native(user.account.id);
  const proof=await prove('keyLogin');
  const login=await ok('keyLogin',proof);
  assert.equal(login.account.id,user.account.id);
  assert.ok(login.account.passkeys[0].used);
  assert.equal((await call('keyLogin',proof)).statusCode,403);
  assert.equal((await call('keyDelete',{id},login.token)).statusCode,403);
  assert.equal((await call('recoveryKey',{code:await code('recoveryKey',login.token)},login.token)).statusCode,403);
  const renamed=await prove('keyRename',{id,name:'Laptop'});
  assert.equal((await call('keyRename',renamed,login.token)).statusCode,403);
  assert.equal((await ok('keyRename',renamed,user.token)).account.passkeys[0].label,'Laptop');
  const key2=await ok('keyAdd',await prove('keyAdd',{name:'Backup'},user.token,true),user.token);
  assert.equal(key2.account.passkeys.length,2);
  const rollback=await restore();
  const removed=await ok('keyDelete',await prove('keyDelete',{id}),user.token);
  assert.equal(removed.account.passkeys.length,1);
  assert.equal((await call('me',{},login.token)).statusCode,401);
  const stale=await prove('keyLogin');
  const email='recovered@example.test';
  const recovered=await ok('recoverEmail',{recovery:user.recovery,email,code:await code('recoverEmail',undefined,email)});
  assert.deepEqual(recovered.account.passkeys,[]);
  assert.equal(recovered.account.id,user.account.id);
  assert.equal((await call('keyLogin',stale)).statusCode,403);
  assert.equal(db.prepare('SELECT count(*) n FROM account_passkeys').get().n,0);
  await rollback();
  assert.equal((await call('me',{},user.token)).statusCode,401);
  const restored=new DatabaseSync(params.deviceDb);
  try{assert.equal(restored.prepare('SELECT count(*) n FROM account_passkeys').get().n,0)}
  finally{restored.close()}
});
