import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer as backend} from 'node:net';
import {createServer,connect} from 'node:tls';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {classify,dispatch} from './gateway.mjs';

const allocate=Buffer.from('000300082112a4420102030405060708091011120019000411000000','hex');
test('only allow known HTTP methods and STUN Binding or Allocate with the cookie',()=>{
  for(const verb of ['GET','HEAD','POST','DELETE','OPTIONS'])
    assert.equal(classify(Buffer.from(verb+' /lab/ HTTP/1.1\r\n')),'http');
  assert.equal(classify(allocate),'turn');
  assert.equal(classify(Buffer.from('000100002112a442','hex')),'turn');
  for(const hex of ['000300032112a442','000300002212a442','000600002112a442','00030000ffffffff'])
    assert.equal(classify(Buffer.from(hex,'hex')),'reject');
  assert.equal(classify(Buffer.from('CONNECT example')),'reject');
  assert.equal(classify(allocate.subarray(0,7)),undefined);
});

test('one TLS listener preserves complete streams including split and coalesced headers', {timeout:10000},async t=>{
  // Disposable localhost identity. Never write test keys to disk or install a CA.
  const pem=execFileSync(process.env.OPENSSL_BIN||'openssl',[
    'req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-addext','subjectAltName=DNS:localhost','-config','-','-keyout','-','-out','-'
  ],{encoding:'utf8',input:'[req]\ndistinguished_name=dn\n[dn]\n',stdio:['pipe','pipe','ignore']});
  const cert=pem.slice(pem.indexOf('-----BEGIN CERTIFICATE-----'));
  const listen=async server=>{
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>server.close());
    return {port:server.address().port,host:'127.0.0.1'};
  };
  const echo=tag=>backend(socket=>{socket.write(tag);socket.pipe(socket)});
  const targets={http:await listen(echo('http')),turn:await listen(echo('turn'))};
  const addr=await listen(createServer({key:pem,cert,ALPNProtocols:['http/1.1','stun.turn']},
    socket=>dispatch(socket,targets)));
  const run=async (route,data,alpn,split)=>{
    const s=connect({...addr,ca:cert,servername:'localhost',ALPNProtocols:alpn});
    t.after(()=>s.destroy());
    await once(s,'secureConnect');
    assert.ok(s.authorized);
    const parts=[];
    let total=0;
    s.on('data',buf=>{
      parts.push(buf);
      total+=buf.length;
      if(total>=data.length+route.length)s.end();
    });
    s.setTimeout(2500,()=>s.destroy());
    if(split){s.write(data.subarray(0,split));await sleep(8)}
    s.write(data.subarray(split));
    await once(s,'close');
    assert.equal(total,route ? data.length+route.length : 0);
    if(route)assert.ok(Buffer.concat(parts).equals(Buffer.concat([Buffer.from(route),data])));
  };
  await Promise.all([
    run('http',Buffer.from('GET /lab/socket.io/ HTTP/1.1\r\nUpgrade: websocket\r\n\r\n'),['http/1.1'],2),
    run('turn',Buffer.concat([allocate,Buffer.alloc(65536,25)]),undefined,5),
    run('turn',allocate,['stun.turn'],0),
    run('',Buffer.from('not HTTP or TURN'),undefined,0)
  ]);
});
