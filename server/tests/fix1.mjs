import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {Limits} from '../dist/accounts.js';
import {canonicalIp,resolveSocketIp} from '../dist/clientIp.js';
import {permits,resolveTarget,TargetDenied,openUpstream,playlistText} from '../dist/proxyGuard.js';
import {setup} from './passkeyFixture.mjs';

test('only a configured hop contributes a client address',()=>{
  const proxies=new Set(['10.0.0.7']);
  assert.equal(resolveSocketIp('192.168.1.2','192.168.3.2',proxies),'');
  assert.equal(resolveSocketIp('192.168.1.2',undefined,proxies),'192.168.1.2');
  assert.equal(resolveSocketIp('::ffff:10.0.0.7','10.0.0.1, 203.0.113.2',proxies),'203.0.113.2');
  assert.equal(resolveSocketIp('10.0.0.7',undefined,proxies),'');
  assert.equal(canonicalIp('::ffff:7f00:1'),'127.0.0.1');
});

test('stream address scopes apply to literal and resolved addresses',async()=>{
  for(const [ip,expected] of [
    ['93.184.216.34',[true,true,true]],['10.0.0.4',[false,true,true]],
    ['100.64.0.5',[false,true,true]],['::ffff:127.0.0.1',[false,false,true]],
    ['::1',[false,false,true]],['fe80::2',[false,false,false]],
    ['169.254.10.1',[false,false,false]],['fd00::1',[false,true,true]]
  ])assert.deepEqual(['public','lan','local'].map(scope=>permits(ip,'443',scope)),expected,ip);
  assert.equal(permits('192.168.0.7','7880','local'),false);
  const url=new URL('https://media.example.test/master.m3u8');
  await assert.rejects(resolveTarget(url,'public',async()=>[
    {address:'93.184.216.34',family:4},{address:'10.0.0.4',family:4}
  ]),TargetDenied);
  for(const text of ['file:///movie','https://example.test/api/stream/proxy','http://[::1]:7880/']){
    await assert.rejects(resolveTarget(new URL(text),'local'),TargetDenied);
  }
});

test('local playlist follows a relative redirect, preserves range, bounds body and rechecks destination',async t=>{
  const server=createServer((req,res)=>{
    if(req.url==='/start')return res.writeHead(302,{location:'movie/list.m3u8'}).end();
    if(req.url==='/deny')return res.writeHead(302,{location:'/api/stream/proxy'}).end();
    if(req.url==='/large')return res.writeHead(200,{'content-length':4194305}).end('large');
    res.end(req.headers.range);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const get=path=>openUpstream(new URL('http://127.0.0.1:'+server.address().port+path),
    'local',{Range:'bytes=0-10'},AbortSignal.timeout(2000));
  const {url,response}=await get('/start');
  assert.equal(url.pathname,'/movie/list.m3u8');
  assert.equal(await playlistText(response),'bytes=0-10');
  await assert.rejects(get('/deny'),TargetDenied);
  await assert.rejects(playlistText((await get('/large')).response),/large/);
});

test('new request keys do not lock out a full table or reset a hot counter',()=>{
  const limits=new Limits();
  for(let i=0;i<4096;i++)limits.take('ip:'+i,2);
  limits.take('ip:0',2);
  limits.take('another',2);
  assert.throws(()=>limits.take('ip:0',2),e=>e.status===429);
  assert.equal(limits.hits.size,4096);
});

test('simultaneous login challenges reserve slots separately from account changes',async t=>{
  const {call,user,code}=await setup(t);
  const pending=await Promise.all(Array.from({length:9},()=>call('keyBegin',{purpose:'keyLogin'})));
  assert.equal(pending.filter(r=>r.statusCode===200).length,8);
  assert.equal(pending.filter(r=>r.statusCode===429).length,1);
  const add=await call('keyBegin',{purpose:'keyAdd',code:await code('keyAdd',user.token)},user.token);
  assert.equal(add.statusCode,200);
});
