import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {mkdtempSync,rmSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync,backup} from 'node:sqlite';
import {createCoordinator} from '../dist/coordinator.js';
const rand=()=>randomBytes(32).toString('hex');
const digest=s=>createHash('sha256').update(s).digest('hex');
export async function setup(t,site='http://localhost:3407',social={}){
  const root=mkdtempSync(join(tmpdir(),'cinema-keys-')),path=join(root,'accounts.sqlite');
  const letters=[],params={...social,deviceDb:path,passkeyOrigin:site,access:rand(),accountMode:'closed',
    accountMail:{key:randomBytes(32),send:async m=>{letters.push(m)}}};
  let app=await createCoordinator(params);
  let db=new DatabaseSync(path);
  t.after(async()=>{await app.close();if(db.isOpen)db.close();rmSync(root,{recursive:true,force:true,maxRetries:4})});
  const call=(action,p={},token)=>app.inject({method:'POST',url:'/api/account',payload:{action,...p},headers:{'x-syncstage-version':'5.3.0',...(token?{authorization:'Bearer '+token}:{})}});
  const browser=(action,id,p={},origin=site)=>app.inject({method:'POST',url:'/passkey/browser',payload:{action,id,...p},headers:{origin}});
  const code=async(purpose,token,email='movie@example.test')=>{
    db.exec('UPDATE account_mail_usage SET at=at-61000');
    const res=await call('sendCode',{purpose,email},token);
    assert.equal(res.statusCode,200);
    return letters.at(-1).text.match(/[0-9]{6}/)[0];
  };
  const invitation='SSA-'+rand();
  db.exec("UPDATE account_policy SET mode='invite'");
  db.prepare('INSERT INTO account_invites VALUES(?,?)').run(digest(invitation),Date.now()+60000);
  const user=(await call('emailLogin',{email:'movie@example.test',invitation,code:await code('emailLogin')})).json();
  assert.ok(user.token);
  return {call,params,user,letters,code,db,app,browser,async restore(){
    const copy=join(root,'snapshot.sqlite');
    await backup(db,copy);
    return async()=>{
      await app.close();db.close();
      copyFileSync(copy,path);
      app=await createCoordinator(params);
      db=new DatabaseSync(path);
    };
  }};
}
