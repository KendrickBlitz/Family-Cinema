import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {once} from 'node:events';
import WebSocket from 'ws';
import {fixture} from './helpers/accountFixture.mjs';
import {createCoordinator} from '../dist/coordinator.js';

const accountOnly={friendsMode:'off',privateChat:false};

test('social configuration rejects inconsistent capabilities before opening a database',async()=>{
  for(const settings of [{friendsMode:'typo'},{friendsMode:'basic'},{privateChat:true},{privateChat:'0'}]){
    await assert.rejects(createCoordinator(settings),/Invalid social|require/i);
  }
});

test('account, basic, activity and chat can be staged and rolled back on the same database',async t=>{
  const f=await fixture(t,accountOnly);
  f.enable();
  const a=(await f.login('alpha@example.test',f.invite())).json();
  const b=(await f.login('beta@example.test',f.invite())).json();
  const viewer=a.account.handle;
  const friends=(op,params={})=>f.call('friends',{viewer,op,social:true,...params},a.token);
  const capabilities=async()=>{
    const {account}= (await f.call('me',{},a.token)).json();
    return [account.friendsEnabled,account.friendActivity,account.privateChat];
  };
  const mailbox=f.opts.deviceDb+'.messages';
  assert.deepEqual(await capabilities(),[false,false,undefined]);
  assert.equal(f.db.prepare("SELECT count(*) n FROM sqlite_master WHERE name IN ('friend_relations','chat_preferences')").get().n,0);
  assert.equal((await friends('list')).statusCode,404);
  async function connect(enabled){
    const url=(await f.listen()).replace('http:','ws:');
    const socket=new WebSocket(url+'/api/chat',{handshakeTimeout:2000,headers:{
      'x-syncstage-version':'5.3.0',authorization:'Bearer '+a.token
    }});
    socket.on('error',()=>{});
    const hello=once(socket,'message',{signal:AbortSignal.timeout(3000)});
    try{
      if(enabled)assert.equal(JSON.parse((await hello)[0].toString()).viewer,viewer);
      else await assert.rejects(hello,/Unexpected server response: 404/);
    }finally{socket.terminate()}
  }
  await connect(false);
  await f.restart({friendsMode:'basic'});
  assert.deepEqual(await capabilities(),[true,false,undefined]);
  assert.equal((await friends('list')).json().friends.online,undefined);
  for(const op of ['invite','ignore','retract','prepareInvite','bindInvite','blockInviter']){
    assert.equal((await friends(op)).statusCode,404,op);
  }
  assert.equal((await friends('send',{handle:b.account.handle})).statusCode,200);
  await f.restart({friendsMode:'full'});
  assert.deepEqual(await capabilities(),[true,true,undefined]);
  assert.deepEqual((await friends('list')).json().friends.online,[]);
  assert.equal(existsSync(mailbox),false);
  await connect(false);
  await f.restart({friendsMode:'basic',privateChat:true});
  assert.deepEqual(await capabilities(),[true,false,2]);
  assert.equal(existsSync(mailbox),true);
  await connect(true);
  await f.restart(accountOnly);
  await connect(false);
  assert.equal((await friends('count')).statusCode,404);
  assert.equal((await f.call('profile',{...b.account.profile,revision:1,
    privacy:{requests:'none',presence:'none',invites:'none'}},b.token)).statusCode,200);
  await f.restart({friendsMode:'full',privateChat:true});
  assert.deepEqual(await capabilities(),[true,true,2]);
  assert.deepEqual((await friends('list')).json().friends.entries,[]);
  await connect(true);
});

test('appearance survives a legacy nickname edit, restart, second login and deliberate resets',async t=>{
  const f=await fixture(t,accountOnly);
  f.enable();
  const email='looks@example.test';
  const {token,account}= (await f.login(email,f.invite())).json();
  const avatar={...account.profile.avatar,art:"1:2014a07234ff00",headForm:2,faceCut:3,eyeCut:1,eyes:1,eyeTilt:-2,blush:3,upperLash:0,irisShade:2,nose:3,doodle:'21ab43.000000ffff',hairStyle:8,irisColor:5,beard:2,eyeSize:-2,mouthHeight:2,glassesSize:1};
  const full={...account.profile,teamId:'val-lev',avatar:{...avatar,schema:2,role:'host'}};
  const first=await f.call('profile',{...full,revision:1},token);
  assert.equal(first.statusCode,200);
  assert.deepEqual(first.json().account.profile.avatar,avatar);
  const legacy={nickname:'旧版修改昵称',teamId:null,avatar:{eyes:2}};
  const saved=await f.call('profile',{...legacy,revision:2},token);
  assert.equal(saved.statusCode,200);
  assert.equal(saved.json().account.profile.teamId,null);
  assert.equal((await f.call('profile',{...full,revision:2},token)).statusCode,409);
  await f.restart();
  const other=(await f.login(email)).json();
  const current=other.account.profile;
  assert.equal(current.nickname,legacy.nickname);
  assert.equal(current.teamId,'val-lev');
  for(const key of ['art','faceCut','headForm','eyeCut','eyeTilt','blush','upperLash','irisShade','nose','doodle','hairStyle','irisColor','beard','eyeSize','mouthHeight','glassesSize'])
    assert.equal(current.avatar[key],avatar[key],key);
  const reset={...current,revision:3,teamId:null,avatar:{schema:2,hairStyle:0,irisColor:0,eyeSize:0}};
  assert.equal((await f.call('profile',reset,other.token)).statusCode,200);
  const refreshed=(await f.call('me',{},token)).json().account;
  assert.equal(refreshed.profile.teamId,null);
  for(const key of ['beard','mouthHeight','glassesSize'])assert.equal(refreshed.profile.avatar[key],undefined);
  for(const key of ['hairStyle','irisColor','eyeSize'])assert.equal(refreshed.profile.avatar[key],0);
  assert.equal((await f.call('profile',{...reset,revision:4,avatar:{schema:99}},token)).statusCode,400);
  assert.equal(refreshed.profile.avatar.doodle,avatar.doodle);
  for(const doodle of ['01ff00.', '1200zz','010000'.repeat(171),Array(25).fill('010000').join('.'),{}]){
    assert.equal((await f.call('profile',{...reset,revision:4,avatar:{schema:2,doodle}},token)).statusCode,400);
  }
  assert.equal(refreshed.profile.avatar.eyeTilt,-2);
  for(const fields of [{art:'1:2114ff00001122'},{art:'1:0014ffeeff'+ '0000'.repeat(1550)},{headForm:4},{eyeCut:3},{faceLength:3},{eyeTilt:1.5},{upperLash:-1},{browWidth:'1'},{lipColor:4}]){
    assert.equal((await f.call('profile',{...reset,revision:4,avatar:{schema:2,...fields}},token)).statusCode,400);
  }
  const clear=await f.call('profile',{...reset,revision:4,avatar:{schema:2,art:null,doodle:null,eyeTilt:null,blush:0}},token);
  assert.equal(clear.statusCode,200);
  assert.equal(clear.json().account.profile.avatar.art,undefined);
  assert.equal(refreshed.profile.avatar.art,avatar.art);
  assert.equal(clear.json().account.profile.avatar.eyeTilt,undefined);
  assert.equal(clear.json().account.profile.avatar.blush,0);
  assert.equal(clear.json().account.profile.avatar.doodle,undefined);
});
