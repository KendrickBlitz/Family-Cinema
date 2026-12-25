// Local only. The proxy introduces a bounded delay on the selected Socket.IO
// transport and disconnects that peer without touching the system network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {once} from 'node:events';
import {connect,createServer} from 'node:net';
import {setTimeout as wait} from 'node:timers/promises';
import {createCoordinator} from '../../dist/coordinator.js';
import {encryptJsonPayload,generateRandomPassphrase} from '../../../web/src/utils/e2eeCrypto.ts';
const {io}=createRequire(new URL('../../../web/package.json',import.meta.url))('socket.io-client');
const event=(s,name)=>once(s,name,{signal:AbortSignal.timeout(20000)}).then(([v])=>v);

async function link(t,port){
  let blocked=false;
  const open=new Set();
  const server=createServer(peer=>{
    if(blocked)return peer.destroy();
    const remote=connect(port,'127.0.0.1');
    for(const [src,dest] of [[peer,remote],[remote,peer]]){
      open.add(src);
      let n=0,deadline=0;
      src.on('error',()=>src.destroy());
      src.on('close',()=>{open.delete(src);dest.destroy()});
      src.on('data',bytes=>{
        deadline=Math.max(deadline,Date.now()+[60,100,80][n++%3]);
        setTimeout(()=>{if(!dest.destroyed)dest.write(bytes)},deadline-Date.now());
      });
    }
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  const cut=()=>{blocked=true;for(const s of open)s.destroy()};
  t.after(()=>{cut();server.close()});
  return {url:'http://127.0.0.1:'+server.address().port,cut,restore(){blocked=false}};
}

test('QA1 full room: jitter, disconnect, rejoin and expired credentials',{timeout:60000},async t=>{
  const app=await createCoordinator({graceMs:12000});
  const url=await app.listen({host:'127.0.0.1',port:0});
  const sockets=[];
  t.after(async()=>{for(const s of sockets)s.disconnect();await app.close()});
  const hostLink=await link(t,app.server.address().port);
  const lastLink=await link(t,app.server.address().port);
  const res=await fetch(url+'/api/rooms',{method:'POST',headers:{'content-type':'application/json','x-syncstage-version':'5.3.0'},
    body:JSON.stringify({nickname:'QA Host',keyCheck:await encryptJsonPayload(generateRandomPassphrase(),{lab:1})})});
  assert.equal(res.status,200);
  const {roomCode,token}=await res.json();
  function dial(origin,key,clientVersion='5.3.0'){
    const socket=io(origin+(key?'':'/lobby'),{forceNew:true,auth:{token:key,roomCode,clientVersion},transports:['websocket','polling']});
    sockets.push(socket);
    return socket;
  }
  const host=dial(hostLink.url,token);
  await event(host,'room:state');
  let last,baseline,previous;
  for(let i=1;i<=21;i++){
    const lobby=dial(url);
    await event(lobby,'lobby:status');
    const list=event(host,'host:knock_list');
    lobby.emit('lobby:knock',{nickname:'QA'+i});
    let {knocks}=await list;
    // The delayed host may still be receiving the previous approval's empty list.
    while(!knocks.length)({knocks}=await event(host,'host:knock_list'));
    const answer=event(lobby,i===21?'lobby:rejected':'lobby:approved');
    host.emit('host:decide_knock',{knockId:knocks[0].knockId,approved:true});
    const grant=await answer;
    lobby.disconnect();
    if(i===21){assert.match(grant.reason,/满/);break}
    previous=last;
    last=dial(i===20?lastLink.url:url,grant.token,i%2?'5.3.0':'5.3.1');
    baseline=(await event(last,'room:state')).members;
    assert.equal(baseline.length,i+1);
  }
  const seats=members=>members.map(m=>[m.userId,m.role,m.seatId]).sort();
  assert.equal(new Set(baseline.map(m=>m.seatId)).size,21);
  for(const [socket,proxy,role,downMs] of [[last,lastLink,'viewer',1800],[host,hostLink,'host',3200]]){
    const lost=event(previous,'room:members'), resumed=event(socket,'room:state');
    const start=Date.now();
    proxy.cut();
    assert.equal((await lost).length,20);
    await wait(downMs);
    proxy.restore();
    const restored=Date.now();
    const snap=await resumed;
    assert.deepEqual(seats(snap.members),seats(baseline));
    console.log({role,downMs,returnMs:Date.now()-restored,totalMs:Date.now()-start});
  }
  const closed=event(previous,'room:closed');
  hostLink.cut();
  const leave=Date.now();
  await closed;
  console.log({expiredMs:Date.now()-leave});
  host.disconnect();
  const stale=dial(url,token);
  assert.match((await event(stale,'connect_error')).message,/UNAUTHORIZED/);
});
