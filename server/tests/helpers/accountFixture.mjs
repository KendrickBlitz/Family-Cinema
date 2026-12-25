import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {DeviceAccess} from '../../dist/deviceAccess.js';
import {createCoordinator} from '../../dist/coordinator.js';
import {encryptJsonPayload,generateRandomPassphrase} from '../../../web/src/utils/e2eeCrypto.ts';

const random=()=>randomBytes(32).toString('hex');
const hash=s=>createHash('sha256').update(s).digest('hex');
const profile={nickname:'晚场',teamId:'furia',avatar:{hairStyle:6,role:'host'}};
export async function fixture(t,{media,friendsMode='full',privateChat=true}={}){
  const root=mkdtempSync(join(tmpdir(),'ss-mail-'));
  const dbPath=join(root,'grants.sqlite'),access=random(),letters=[];
  const transport={key:randomBytes(32),async send(m){letters.push(m)}};
  const opts={access,deviceDb:dbPath,accountMode:'closed',friendsMode,privateChat};
  const open=()=>createCoordinator({...opts,accountMail:transport,media});
  let app=await open();
  const db=new DatabaseSync(dbPath),grants=new DeviceAccess(dbPath);
  t.after(async()=>{await app.close();db.close();grants.close();rmSync(root,{recursive:true,force:true})});
  const keyCheck=await encryptJsonPayload(generateRandomPassphrase(),{lab:1});
  const post=(url,payload,s)=>app.inject({method:'POST',url,payload,headers:{'x-syncstage-version':'5.3.0',...(s?{authorization:'Bearer '+s}:{})}});
  const call=(action,p={},s)=>post('/api/account',{action,...p},s);
  const room=(s,p={})=>post('/api/rooms',{...profile,keyCheck,...p},s);
  function back(){db.exec('UPDATE account_mail_usage SET at=at-61000')}
  async function code(purpose,email,s){
    back();
    const r=await call('sendCode',{purpose,email},s);
    assert.equal(r.statusCode,200);
    const value=letters.at(-1).text.match(/[0-9]{6}/)[0];
    assert(!r.body.includes(value));
    return value;
  }
  function invite(ms=86400000){
    const ticket='SSA-'+random();
    db.prepare('INSERT INTO account_invites VALUES(?,?)').run(hash(ticket),Date.now()+ms);
    return ticket;
  }
  async function login(email,invitation,extra={}){
    const pin=await code('emailLogin',email);
    return call('emailLogin',{email,code:pin,invitation,...profile,...extra});
  }
  const enable=()=>db.exec("UPDATE account_policy SET mode='invite'");
  return {opts,call,room,grants,db,code,login,enable,invite,letters,access,transport,
    listen:(port=0)=>app.listen({host:'127.0.0.1',port}),
    idle:async()=>(await app.inject({url:'/internal/idle'})).json().idle,
    restart:async(features)=>{await app.close();Object.assign(opts,features);app=await open()}};
}
