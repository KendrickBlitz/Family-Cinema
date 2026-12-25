import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import test from 'node:test';
import {fixture} from './helpers/accountFixture.mjs';
import {prepareKnock,sealKnock} from '../../web/src/utils/roomInvite.ts';
import {encryptJsonPayload,generateRandomPassphrase} from '../../web/src/utils/e2eeCrypto.ts';

const {io}=createRequire(new URL('../../web/package.json',import.meta.url))('socket.io-client');
const event=(s,name)=>once(s,name,{signal:AbortSignal.timeout(4000)}).then(([data])=>data);
async function lab(t){
  const base=await fixture(t);
  base.enable();
  async function login(n){
    const {account,token}=(await base.login(n+'@example.test',base.invite(),{trusted:true})).json();
    assert.equal(account.friendActivity,true);
    return {...account,token};
  }
  const a=await login('one'),b=await login('two'),c=await login('three');
  async function act(who,op='list',args={},status=200){
    const r=await base.call('friends',{viewer:who.handle,social:true,op,...args},who.token);
    assert.equal(r.statusCode,status,op+' '+(r.json().error||''));
    return r.json().friends??r.json().error;
  }
  async function privacy(who,patch){
    const profile={...who.profile,privacy:{...who.profile.privacy,...patch}};
    const r=await base.call('profile',{...profile,revision:who.revision},who.token);
    assert.equal(r.statusCode,200);
    Object.assign(who,r.json().account);
  }
  await act(a,'send',{handle:b.handle});
  const edge=(await act(b)).entries[0];
  await act(b,'accept',edge);
  return {...base,a,b,c,act,login,privacy};
}

test('only friends see live leases, including multiple devices, revocation, invisible mode and timeout',async t=>{
  const {a,b,c,act,call,idle,login,privacy}=await lab(t);
  const second=await login('two');
  await act(second,'count');
  const list=await act(a);
  assert.deepEqual(list.online,[b.handle]);
  assert.deepEqual((await act(c)).online,[]);
  assert.equal((await act(c,'lookup',{handle:b.handle})).online,undefined);
  assert.equal((await act(a,'list',{social:false})).online,undefined);
  const same=()=>act(a,'list',{revision:list.revision});
  assert.equal((await same()).entries,undefined);
  await privacy(b,{presence:'none'});
  assert.deepEqual((await same()).online,[]);
  await privacy(b,{presence:'friends'});
  await call('logout',{},b.token);
  assert.deepEqual((await same()).online,[b.handle]);
  const third=await login('two');
  assert.equal((await call('dismiss',{id:second.current},third.token)).statusCode,200);
  assert.deepEqual((await same()).online,[]);
  await act(third,'count');
  assert.deepEqual((await same()).online,[b.handle]);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  t.mock.timers.tick(100001);
  assert.deepEqual((await same()).online,[]);
  assert.equal(await idle(),true);
});

async function roomLab(t){
  const base=await lab(t);
  const {a,b,code,call,grants,room,act}=base;
  const r=await call('link',{invitation:grants.issue('host').code,code:await code('link',a.email,a.token)},a.token);
  assert.equal(r.statusCode,200);
  const url=await base.listen();
  const secret=generateRandomPassphrase();
  const {inviteStage:stage,token,roomCode}=(await room(a.token,{keyCheck:await encryptJsonPayload(secret,{lab:1})})).json();
  assert.ok(stage);
  const dial=(auth,ns='')=>{
    const s=io(url+ns,{transports:['websocket'],forceNew:true,reconnection:false,auth:{clientVersion:'5.3.0',roomCode,...auth}});
    t.after(()=>s.disconnect());
    return s;
  };
  const host=dial({token,numberJoin:1});
  const state=await event(host,'room:state');
  assert(!JSON.stringify(state).includes(stage));
  async function invite(){
    await act(a,'invite',{stage,handle:b.handle});
    const [i]=(await act(b)).received;
    assert.deepEqual(Object.keys(i).sort(),['expires','handle','nickname','ref']);
    return {ref:i.ref};
  }
  async function bind(i){
    const s=dial({},'/lobby');
    const status=await event(s,'lobby:status');
    assert.equal(status.numberJoin,true);
    const offer=await prepareKnock(roomCode);
    const args={...i,socketId:s.id,joinKey:offer.guest};
    await act(b,'bindInvite',args);
    return {s,args,offer};
  }
  return {...base,roomCode,stage,host,dial,invite,bind,secret};
}

test('only owner session can send, only target can knock, single-use encrypted approval stays private',async t=>{
  const {a,b,c,act,login,host,stage,roomCode,invite,bind,secret,dial}=await roomLab(t);
  const a2=await login('one'),b2=await login('two');
  await act(a2,'invite',{handle:b.handle,stage},403);
  await act(c,'invite',{handle:b.handle,stage},403);
  const i=await invite();
  await act(a,'invite',{handle:b.handle,stage},429);
  assert.deepEqual((await act(a2,'list',{stage})).sent,[]);
  assert.equal((await act(b2,'count')).invitationCount,1);
  await act(c,'prepareInvite',i,409);
  await act(a2,'retract',{...i,stage},409);
  assert.deepEqual(await act(b2,'prepareInvite',i),{code:roomCode});
  const {s,args,offer}=await bind(i);
  await act(b2,'bindInvite',args,409);
  assert.equal((await act(b2,'count')).invitationCount,0);
  const list=event(host,'host:knock_list');
  s.emit('lobby:knock',{nickname:'任意昵称',directed:true,joinKey:offer.guest,invitedHandle:c.handle});
  const [knock]=(await list).knocks;
  assert.equal(knock.invitedHandle,b.handle);
  const approved=event(s,'lobby:approved');
  const sealed=await sealKnock(roomCode,knock.joinKey,secret);
  host.emit('host:decide_knock',{knockId:knock.knockId,approved:true,sealed});
  const ticket=await approved;
  assert.equal(await offer.open(ticket.sealed),secret);
  assert.equal(ticket.inviteStage,undefined);
  const viewer=dial({token:ticket.token});
  const state=await event(viewer,'room:state');
  assert(!JSON.stringify(state).includes(b.handle));
  await act(b,'prepareInvite',i,409);
});

test('no forged or mismatched invited identity, withdrawal clears an outstanding knock',async t=>{
  const {a,act,stage,host,roomCode,dial,invite,bind}=await roomLab(t);
  const guest=dial({},'/lobby');
  await event(guest,'lobby:status');
  const list=event(host,'host:knock_list');
  guest.emit('lobby:knock',{nickname:'假名',invitedHandle:a.handle});
  assert.equal((await list).knocks[0].invitedHandle,undefined);
  const emptied=event(host,'host:knock_list');
  guest.disconnect();await emptied;
  const mismatch=await bind(await invite());
  const fail=event(mismatch.s,'lobby:rejected');
  mismatch.s.emit('lobby:knock',{nickname:'访客',joinKey:(await prepareKnock(roomCode)).guest});
  await fail;
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  t.mock.timers.tick(61000);
  const i=await invite(),{s,offer}=await bind(i);
  const next=event(host,'host:knock_list');
  s.emit('lobby:knock',{nickname:'访客',joinKey:offer.guest,directed:true});
  await next;
  const failed=event(s,'lobby:rejected'),removed=event(host,'host:knock_list');
  await act(a,'retract',{stage,...i});
  await failed;
  assert.deepEqual((await removed).knocks,[]);
});

test('invisibility allows invites, ignore is silent, block wins over anyone and privacy revocation sticks',async t=>{
  const {a,b,c,act,privacy,stage,invite}=await roomLab(t);
  const denied=await act(a,'invite',{stage,handle:c.handle},403);
  assert.equal(await act(a,'invite',{stage,handle:'unknown_1'},403),denied);
  await privacy(c,{invites:'anyone'});
  await act(a,'invite',{stage,handle:c.handle});
  await act(c,'ignore',(await act(c)).received[0]);
  assert.equal((await act(c,'count')).invitationCount,0);
  assert.equal((await act(a,'list',{stage})).sent.length,1);
  await privacy(b,{presence:'none'});
  const i=await invite();
  await privacy(b,{invites:'none'});
  await privacy(b,{invites:'anyone'});
  await act(b,'prepareInvite',i,409);
  await act(b,'block',(await act(b)).entries[0]);
  assert.equal(await act(a,'invite',{stage,handle:b.handle},403),denied);
});

test('block an inviter by invitation alone, including a stranger with a private profile',async t=>{
  const {a,b,c,stage,act,privacy}=await roomLab(t);
  await privacy(c,{requests:'none',invites:'anyone'});
  await act(a,'invite',{stage,handle:c.handle});
  const [i]=(await act(c)).received;
  assert.deepEqual(Object.keys((await act(a,'list',{stage})).sent[0]).sort(),['expires','handle','ref']);
  await act(b,'blockInviter',i,409);
  await act(c,'blockInviter',{ref:i.ref,handle:b.handle});
  assert.deepEqual((await act(c)).blocked.map(p=>p.handle),[a.handle]);
  await act(c,'prepareInvite',i,409);
  await act(a,'invite',{stage,handle:c.handle},403);
});

test('ending the creating session cancels pending and bound invitations',async t=>{
  const {a,b,act,invite,bind,call}=await roomLab(t);
  const i=await invite();
  const {s}=await bind(i);
  const rejected=event(s,'lobby:rejected');
  await call('logout',{},a.token);
  await rejected;
  await act(b,'prepareInvite',i,409);
});

test('expiry and closing a room invalidate invitations',async t=>{
  const {b,host,act,invite}=await roomLab(t);
  const i=await invite();
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  t.mock.timers.tick(300001);
  await act(b,'prepareInvite',i,409);
  const second=await invite();
  // Restore wall time before Socket.IO checks the transport ping deadline.
  t.mock.timers.reset();
  const closed=event(host,'room:closed');
  host.emit('room:leave_explicit');await closed;
  await act(b,'prepareInvite',second,409);
  assert.equal((await act(b,'count')).invitationCount,0);
});
