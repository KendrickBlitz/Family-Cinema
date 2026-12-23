import {createDecipheriv} from 'node:crypto';
import {constants,openSync,closeSync,fstatSync,readFileSync,lstatSync} from 'node:fs';
import {check,DeliveryError,type MailDelivery} from './accountMail.js';
import {directMail} from './directMail.js';

// Optional, read-only mounts. Neither the admin identity nor the staging area is mounted.
const store='/run/syncstage-mail';
const keys='/run/syncstage-mail-keys';
export function readPrivate(dir:string,file:string){
  const owner=process.getuid?.();
  const folder=lstatSync(dir);
  check(folder.isDirectory() && folder.uid===owner && !(folder.mode&0o077),'Unsafe mail directory');
  const fd=openSync(dir+'/'+file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=fstatSync(fd);
    check(stat.isFile() && stat.uid===owner && !(stat.mode&0o077) && stat.nlink===1
      && stat.size>0 && stat.size<=4096,'Unsafe mail configuration');
    return readFileSync(fd);
  }finally{closeSync(fd)}
}

export function managedMail(env:NodeJS.ProcessEnv):MailDelivery{
  check(env.LAB_MAIL_PROVIDER==='managed' && !env.LAB_DM_ACCESS_ID && !env.LAB_DM_ACCESS_SECRET &&
    !env.LAB_DM_FROM && !env.LAB_MAIL_KEY,'Conflicting mail sources');
  const quota=readPrivate(keys,'quota.key');
  check(quota.length===32,'Missing quota key');
  const settings={LAB_MAIL_PROVIDER:'directmail',LAB_DM_STAGE:env.LAB_DM_STAGE,
    LAB_DM_PILOT_TO:env.LAB_DM_PILOT_TO,LAB_MAIL_KEY:quota.toString('hex')};
  function current(){
    try{
      const data=readPrivate(store,'active.bin');
      const key=readPrivate(keys,'delivery.key');
      try{
        check(data.length>28 && key.length===32 && !key.equals(quota),'Invalid mail configuration');
        const open=createDecipheriv('aes-256-gcm',key,data.subarray(0,12),{authTagLength:16});
        open.setAAD(Buffer.from('SyncStage/mail/v1'));
        open.setAuthTag(data.subarray(-16));
        const plain=Buffer.concat([open.update(data.subarray(12,-16)),open.final()]);
        try{
          const profile=JSON.parse(plain.toString('utf8'));
          check(typeof profile.id==='string' && typeof profile.secret==='string' &&
            typeof profile.sender==='string','Missing mail settings');
          return directMail({...settings,LAB_DM_FROM:profile.sender,
            LAB_DM_ACCESS_ID:profile.id,LAB_DM_ACCESS_SECRET:profile.secret})!;
        }finally{plain.fill(0)}
      }finally{key.fill(0)}
    }catch{throw Error('Managed mail configuration unavailable')}
  }
  const {accepts,budgetWarning}=current();
  // Rotation takes effect on the next delivery without restarting media or account sessions.
  function paused(){
    try{
      const dir=lstatSync(store);
      if(!dir.isDirectory() || dir.uid!==process.getuid?.() || dir.mode&0o077)return true;
      try{lstatSync(store+'/paused');return true}
      catch(e){return (e as NodeJS.ErrnoException).code!=='ENOENT'}
    }catch{return true}
  }
  return {accepts,budgetWarning,key:quota,paused,async send(letter){
    if(paused())throw new DeliveryError('paused');
    await current().send(letter);
  }};
}
