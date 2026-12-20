// Build server first. Uses the desktop client's actual Socket.IO and crypto helpers.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { labMedia } from '../dist/labMedia.js';
import { createCoordinator } from '../dist/coordinator.js';
import { encryptJsonPayload, decryptJsonPayload, generateRandomPassphrase } from '../../web/src/utils/e2eeCrypto.ts';
const {io} = createRequire(new URL('../../web/package.json',import.meta.url))('socket.io-client');
const event = (socket,name) => once(socket,name,{signal:AbortSignal.timeout(3000)}).then(([value])=>value);
async function lab(t, options={}) {
  const app = await createCoordinator(options);
  const url = await app.listen({host:'127.0.0.1',port:0});
  const clients = [];
  t.after(async ()=>{
    for(const client of clients) client.disconnect();
    await app.close();
  });
  function dial(auth,ns='') {
    const socket=io(url+ns,{transports:['websocket'],forceNew:true,reconnection:false,auth});
    clients.push(socket);
    return socket;
  }
  async function create(nickname,numberJoin) {
    const secret=generateRandomPassphrase();
    const res=await fetch(url+'/api/rooms',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({nickname,keyCheck:await encryptJsonPayload(secret,{lab:1})})});
    assert.equal(res.status,200);
    const {token,roomCode,livekitToken}=await res.json();
    assert.match(roomCode,/^\d{6}$/);
    const host=dial({token,roomCode,numberJoin});
    const state=await event(host,'room:state');
    assert.equal(state.members[0].nickname,nickname);
    assert.equal(state.e2eeRequired,true);
    return {host,roomCode,token,secret,livekitToken};
  }
  async function knock({roomCode,secret,host},nickname){
    const socket=dial({roomCode},'/lobby');
    const {keyCheck}=await event(socket,'lobby:status');
    assert.equal(await decryptJsonPayload('wrong-passphrase',keyCheck),null);
    assert.deepEqual(await decryptJsonPayload(secret,keyCheck),{lab:1});
    const list=event(host,'host:knock_list');
    socket.emit('lobby:knock',{nickname});
    const {knocks}=await list;
    assert.equal(knocks.length,1);
    assert.equal(knocks[0].nickname,nickname);
    return {socket,knockId:knocks[0].knockId};
  }
  async function accept(room,knock,count=2){
    const response=event(knock.socket,'lobby:approved');
    room.host.emit('host:decide_knock',{knockId:knock.knockId,approved:true});
    const {roomCode,token,user,livekitToken}=await response;
    assert.equal(roomCode,room.roomCode);
    assert.equal(user.role,'viewer');
    const viewer=dial({roomCode,token});
    const state=await event(viewer,'room:state');
    assert.equal(state.members.length,count);
    return {viewer,roomCode,token,user,livekitToken};
  }
  return {create,dial,knock,accept,app};
}

test('two simultaneous rooms isolate approvals, credentials, chat, seating, lights, media and moderation',async t=>{
  const {create,dial,knock,accept}=await lab(t);
  const [a,b]=await Promise.all([create('房主甲'),create('房主乙')]);
  assert.notEqual(a.roomCode,b.roomCode);
  const [ka,kb]=await Promise.all([knock(a,'甲来宾'),knock(b,'乙来宾')]);
  b.host.emit('host:decide_knock',{knockId:ka.knockId,approved:false});
  const [ga,gb]=await Promise.all([accept(a,ka),accept(b,kb)]);
  const bad=dial({roomCode:b.roomCode,token:ga.token});
  assert.match((await event(bad,'connect_error')).message,/UNAUTHORIZED/);
  const leaks=[];
  gb.viewer.onAny((name)=>leaks.push(name));
  const encryptedChatEnvelope=await encryptJsonPayload(a.secret,{text:'只发给甲'});
  const received=event(a.host,'chat:message');
  ga.viewer.emit('chat:send',{text:'ignored',encryptedChatEnvelope});
  const msg=await received;
  assert.equal(msg.text,'');
  assert.deepEqual(await decryptJsonPayload(a.secret,msg.encryptedChatEnvelope),{text:'只发给甲'});
  assert.equal(await decryptJsonPayload(b.secret,msg.encryptedChatEnvelope),null);
  const light=event(ga.viewer,'room:state');
  a.host.emit('theater:set_lights',{on:true});
  assert.equal((await light).houseLightsOn,true);
  const seats=event(a.host,'room:members');
  ga.viewer.emit('theater:pick_seat',{seatId:4});
  assert.equal((await seats).find(m=>m.userId===ga.user.userId).seatId,4);
  const media=event(ga.viewer,'room:state');
  const encryptedMediaEnvelope=await encryptJsonPayload(a.secret,{streamUrl:'https://example.invalid/clip'});
  a.host.emit('room:set_stream',{mode:'vod',encryptedMediaEnvelope});
  const frame=await media;
  assert.equal(frame.streamUrl,'');
  assert.equal(frame.encryptedMediaEnvelope,encryptedMediaEnvelope);
  const paused=event(ga.viewer,'room:state');
  a.host.emit('player:control',{mediaTime:42,isPlaying:false});
  assert.equal((await paused).baseMediaTime,42);
  const unauthorized=[];
  a.host.on('room:state',s=>unauthorized.push(s));
  a.host.on('chat:message',s=>unauthorized.push(s));
  ga.viewer.emit('player:control',{mediaTime:99});
  ga.viewer.emit('chat:send',{text:'plaintext'});
  ga.viewer.emit('room:set_stream',{mode:'vod',encryptedMediaEnvelope});
  a.host.emit('host:kick_member',{userId:gb.user.userId});
  const pong=event(ga.viewer,'sync:pong');
  ga.viewer.emit('sync:ping',{clientTime:123});
  assert.equal((await pong).clientTime,123);
  const kicked=event(ga.viewer,'room:kicked');
  a.host.emit('host:kick_member',{userId:ga.user.userId});
  await kicked;
  assert.match((await event(dial({roomCode:a.roomCode,token:ga.token}),'connect_error')).message,/UNAUTHORIZED/);
  // Once disconnected the A ticket must also fail in B without the duplicate-login guard.
  a.host.disconnect();
  await wait(50);
  assert.match((await event(dial({roomCode:b.roomCode,token:a.token}),'connect_error')).message,/UNAUTHORIZED/);
  assert.deepEqual(unauthorized,[]);
  assert.deepEqual(leaks,[]);
  const fresh=event(gb.viewer,'room:state');
  b.host.emit('player:control',{isPlaying:false});
  const bState=await fresh;
  assert.equal(bState.houseLightsOn,false);
  assert.equal(bState.encryptedMediaEnvelope,null);
  assert.equal(bState.members.length,2);
  assert.equal(bState.baseMediaTime,0);
});

test('reject, cancel, reconnect, explicit close and invalidation',async t=>{
  const {create,dial,knock,accept}=await lab(t);
  const room=await create('房主');
  const denied=await knock(room,'来宾');
  const refusal=event(denied.socket,'lobby:rejected');
  room.host.emit('host:decide_knock',{knockId:denied.knockId,approved:false});
  await refusal;
  const cancel=await knock(room,'取消');
  const list=event(room.host,'host:knock_list');
  cancel.socket.disconnect();
  assert.deepEqual((await list).knocks,[]);
  const guest=await accept(room,await knock(room,'小鹿'));
  const left=event(guest.viewer,'room:members');
  room.host.disconnect();
  await left;
  const {roomCode,token}=room;
  const back=dial({roomCode,token});
  assert.equal((await event(back,'room:state')).members.length,2);
  const closed=event(guest.viewer,'room:closed');
  back.emit('room:leave_explicit');
  await closed;
  assert.match((await event(dial({roomCode,token}),'connect_error')).message,/UNAUTHORIZED/);
  await event(dial({roomCode},'/lobby'),'lobby:error');
});

test('public lab access code is mandatory even with a valid room key',async t=>{
  const {app}=await lab(t,{access:'test-access'});
  const payload={nickname:'test',keyCheck:await encryptJsonPayload('abcdef',{lab:1})};
  const create=access=>app.inject({url:'/api/rooms',method:'POST',payload:{...payload,access}});
  assert.equal((await create('wrong')).statusCode,403);
  assert.equal((await create('test-access')).statusCode,200);
});

test('media handshake is bound to room, current permissions and membership',async t=>{
  const media=labMedia('wss://test.invalid','http://test.invalid','key','x'.repeat(40));
  media.remove=media.close=media.update=async()=>{};
  const {app,create,knock,accept}=await lab(t,{media});
  const check=async token=>(await app.inject({url:'/internal/check',headers:{'x-lab-token':token}})).statusCode;
  const a=await create('A'), b=await create('B');
  const guest=await accept(a,await knock(a,'viewer'));
  const claims=await media.claims(guest.livekitToken);
  assert.equal(claims.share,false);
  assert.equal(claims.room,(await media.claims(a.livekitToken)).room);
  assert.notEqual(claims.room,(await media.claims(b.livekitToken)).room);
  assert.equal(await check(guest.livekitToken),204);
  assert.equal(await check('invalid'),403);
  const granted=event(guest.viewer,'auth:livekit_token_refreshed');
  a.host.emit('host:set_screenshare_perm',{userId:guest.user.userId,canScreenShare:true});
  const updated=await granted;
  assert.equal(await check(guest.livekitToken),403);
  assert.equal(await check(updated.livekitToken),204);
  const playing=event(a.host,'room:state');
  guest.viewer.emit('screenshare:announce',{active:true});
  assert.equal((await playing).screenSharerIdentity,guest.user.userId);
  const kicked=event(guest.viewer,'room:kicked');
  a.host.emit('host:kick_member',{userId:guest.user.userId});
  await kicked;
  assert.equal(await check(updated.livekitToken),403);
  const end=event(a.host,'room:closed');
  a.host.emit('room:leave_explicit');
  await end;
  assert.equal(await check(a.livekitToken),403);
  assert.equal(await check(b.livekitToken),204);
});

test('abandoned room expires and returns capacity',async t=>{
  const {create,dial}=await lab(t,{limit:1,graceMs:150});
  const {host,roomCode,token}=await create('甲');
  host.disconnect();
  await wait(420);
  await event(dial({roomCode,token}),'connect_error');
  await create('乙');
});

test('seven-seat tree lab admits six guests and rejects the eighth participant',async t=>{
  const {create,knock,accept}=await lab(t,{capacity:7});
  const room=await create('A');
  for (const [index,name] of [...'BCDEFG'].entries()) {
    await accept(room,await knock(room,name),index+2);
  }
  const extra=await knock(room,'H');
  const rejected=event(extra.socket,'lobby:rejected');
  room.host.emit('host:decide_knock',{knockId:extra.knockId,approved:true});
  assert.equal((await rejected).reason,'座位已满');
});

test('number-only joins require host approval and a private response bound to the knock',async t=>{
  const {prepareKnock,sealKnock}=await import('../../web/src/utils/roomInvite.ts');
  const {create,dial}=await lab(t);
  const {host,roomCode,secret}=await create('Host',1);
  const guest=dial({roomCode},'/lobby');
  const status=await event(guest,'lobby:status');
  assert.equal(status.numberJoin,true);
  const request=await prepareKnock(roomCode);
  const list=event(host,'host:knock_list');
  guest.emit('lobby:knock',{nickname:'Guest',joinKey:request.guest});
  const [knock]=(await list).knocks;
  assert.equal(knock.joinKey,request.guest);
  const sealed=await sealKnock(roomCode,knock.joinKey,secret);
  const reply=event(guest,'lobby:approved');
  host.emit('host:decide_knock',{knockId:knock.knockId,approved:true,sealed});
  const ticket=await reply;
  assert(!JSON.stringify(ticket).includes(secret));
  assert.equal(await request.open(ticket.sealed),secret);
  const other=await prepareKnock(roomCode);
  await assert.rejects(other.open(ticket.sealed));
  await assert.rejects(request.open(await sealKnock('different',knock.joinKey,secret)));
  const viewer=dial({roomCode,token:ticket.token});
  assert.equal((await event(viewer,'room:state')).members.length,2);
  const old=await create('Old');
  const unsupported=dial({roomCode:old.roomCode},'/lobby');
  assert.equal((await event(unsupported,'lobby:status')).numberJoin,false);
  const failed=event(unsupported,'lobby:error');
  unsupported.emit('lobby:knock',{nickname:'Guest',joinKey:request.guest});
  assert.match((await failed).message,/完整邀请链接/);
});

test('approved clients can measure node load and a bounded upload', async t=>{
  const {create}=await lab(t,{limit:4});
  const {host}=await create('host');
  const info=await host.timeout(1500).emitWithAck('network:status');
  assert.equal(info.occupancy,25);
  assert.ok(info.busy>=0 && info.busy<=100);
  assert.equal(info.probe,131072);
  const send=data=>host.timeout(1500).emitWithAck('network:upload',data);
  assert.equal(await send(Buffer.alloc(32)),false);
  assert.equal(await send(Buffer.alloc(info.probe)),true);
  assert.equal(await send(Buffer.alloc(info.probe)),false);
});
