// Recreate data written before invite-only enrolment without a public signup route.
import {randomBytes,scryptSync} from 'node:crypto';
import {applyAvatar,createDefaultAvatar} from '../dist/roomStore.js';

export function seedLegacy(db,p,grant=null){
  const id=randomBytes(16).toString('hex'),salt=randomBytes(16);
  const verifier=scryptSync(p.password,salt,32,{N:32768,r:8,p:3,maxmem:48*1024*1024});
  const avatar=applyAvatar(createDefaultAvatar(p.nickname),p.avatar);
  const profile=JSON.stringify({nickname:p.nickname,teamId:p.teamId,avatar});
  db.prepare('INSERT INTO accounts(id,handle,salt,verifier,profile,created,registered_by) VALUES(?,?,?,?,?,?,?)')
    .run(id,p.handle.toLowerCase(),salt.toString('hex'),verifier.toString('hex'),profile,Date.now(),grant);
  if(grant)db.prepare('INSERT INTO account_links VALUES(?,?,?)').run(grant,id,Date.now());
}
