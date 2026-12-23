// A10 is an explicit, separate entry point. No production env file, HTTP admin
// endpoints, mock delivery transport or shared media credentials are used.
import {randomBytes} from 'node:crypto';
import {lstatSync,readdirSync} from 'node:fs';
import {DatabaseSync,backup} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {address,check} from './accountMail.js';
import {managedMail,readPrivate} from './managedMail.js';
import {Passkeys} from './passkeys.js';

const root='/pilot', file=root+'/grants.sqlite';
const refuse='Invalid account pilot configuration';
const secret=()=>randomBytes(32).toString('hex');
const count=(db:DatabaseSync,sql:string)=>Number(db.prepare(sql).get()!.n);

export function validatePilotOrigin(origin:string|undefined){
  check(origin&&/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]+(?::[0-9]+)?$/.test(origin)
    &&origin.startsWith('https://pilot.')&&new URL(origin).origin===origin,refuse);
  return origin;
}
export function pilotSettings(env:NodeJS.ProcessEnv,raw:string){
  const origin=validatePilotOrigin(env.LAB_PASSKEY_ORIGIN);
  check(env.LAB_MAIL_PROVIDER==='managed' && env.LAB_DM_STAGE==='pilot' &&
    !['LAB_DM_PILOT_TO','LAB_DEVICE_DB','LAB_ACCESS','LAB_DM_ACCESS_ID','LAB_DM_ACCESS_SECRET',
      'LAB_DM_FROM','LAB_MAIL_KEY','LAB_LIVEKIT_URL','SYNCSTAGE_LAB_WEB_ROOT'].some(k=>env[k]!==undefined),refuse);
  const list=raw.trim().split(/\r?\n/).map(address);
  check(list.length>=1&&list.length<=10&&new Set(list).size===list.length,refuse);
  return {origin,list};
}

export function privatePath(path:string,dir=false){
  const stat=lstatSync(path);
  check(stat.uid===process.getuid?.()&&!(stat.mode&0o077)&&
    (dir?stat.isDirectory():stat.isFile()&&stat.nlink===1),refuse);
}
export function marked(path:string,origin:string,readOnly=false){
  privatePath(path);
  const db=new DatabaseSync(path,{readOnly});
  try{
    check(db.prepare('SELECT site FROM account_pilot WHERE version=1').get()?.site===origin,refuse);
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2000');
    return db;
  }catch(e){db.close();throw e}
}
async function serve(env:NodeJS.ProcessEnv,enroll:boolean){
  const {origin,list}=pilotSettings(env,readPrivate('/run/syncstage-pilot','recipients.txt').toString('utf8'));
  const db=marked(file,origin);
  try{
    const ready=db.prepare('SELECT ready FROM account_pilot').get()?.ready;
    const {createCoordinator}=await import('./coordinator.js');
    if(enroll){
      // The optional legacy rehearsal runs only before the first account startup.
      check(ready===0&&!db.prepare("SELECT 1 FROM sqlite_master WHERE name='account_policy'").get(),refuse);
      const app=await createCoordinator({deviceDb:file,accountPilot:'enroll',access:secret(),limit:2,capacity:6});
      await app.listen({host:'0.0.0.0',port:3407});
      return;
    }
    if(ready){
      privatePath(file+'.revocations');
      check(db.prepare('SELECT origin FROM account_passkey_site').get()?.origin===origin,refuse);
      check(db.prepare('SELECT 1 FROM account_policy WHERE singleton=1 AND budget BETWEEN 10 AND 20').get(),refuse);
      // Removing an address cannot silently leave a trusted session without alerts.
      for(const row of db.prepare('SELECT email FROM accounts').iterate())check(list.includes(String(row.email)),refuse);
    }
    const accountMail=managedMail({...env,LAB_DM_PILOT_TO:list.join(',')});
    check(!accountMail.paused?.(),'Mail paused');
    const app=await createCoordinator({deviceDb:file,accountPilot:'accounts',accountMode:'closed',
      accountMail,accountProxy:true,accountLimit:10,access:secret(),limit:2,capacity:6,passkeyOrigin:origin});
    if(!ready)db.exec("BEGIN IMMEDIATE; UPDATE account_policy SET mode='closed',budget=20; UPDATE account_pilot SET ready=1; COMMIT");
    await app.listen({host:'0.0.0.0',port:3407});
  }finally{db.close()}
}

// Only an offline container with a read-only snapshot and the most recent
// revocation ledger can run this drill. Never promote its output.
async function drill(origin:string){
  const dest='/drill/grants.sqlite';
  privatePath('/drill',true);
  check(!readdirSync('/drill').length,refuse);
  const source=marked('/snapshot/grants.sqlite',origin,true);
  try{
    check(source.prepare('SELECT ready FROM account_pilot').get()?.ready,refuse);
    await backup(source,dest);
  }finally{source.close()}
  privatePath('/latest/grants.sqlite.revocations');
  const ledger=new DatabaseSync('/latest/grants.sqlite.revocations',{readOnly:true});
  try{
    check(ledger.prepare('PRAGMA integrity_check').get()?.integrity_check==='ok',refuse);
    await backup(ledger,dest+'.revocations');
  }finally{ledger.close()}
  const db=marked(dest,origin);
  try{
    check(db.prepare('PRAGMA integrity_check').get()?.integrity_check==='ok'&&
      !db.prepare('PRAGMA foreign_key_check').get(),refuse);
    db.exec("BEGIN IMMEDIATE; UPDATE account_policy SET mode='closed'; DELETE FROM account_invites; DELETE FROM account_sessions; UPDATE grants SET invite=NULL,device=NULL,revoked=COALESCE(revoked,0); COMMIT");
    const keys=new Passkeys(db,dest,origin);
    try{
      let blocked=0;
      for(const row of db.prepare('SELECT id,recovery FROM accounts').iterate()){
        try{keys.checkAccount(String(row.id),row.recovery as string|null)}
        catch(e){if((e as {status?:number}).status!==403)throw e;blocked++}
      }
      check(!db.prepare('SELECT 1 FROM account_trust').get()&&!db.prepare('PRAGMA foreign_key_check').get(),refuse);
      console.info(JSON.stringify({isolated:true,accounts:count(db,'SELECT count(*) n FROM accounts'),blocked}));
      if(blocked)process.exitCode=2;
    }finally{keys.close()}
  }finally{db.close()}
}

async function main(){
  process.umask(0o077);
  const op=process.argv[2];
  const env=process.env;
  if(op==='drill')return drill(validatePilotOrigin(env.LAB_PASSKEY_ORIGIN));
  check(op==='serve'||op==='enroll',refuse);
  privatePath(root,true);
  return serve(env,op==='enroll');
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  main().catch(()=>{
    console.error('Account pilot refused operation. Check command, isolated files, origin and mail settings.');
    process.exit(1);
  });
}
