import {DatabaseSync} from 'node:sqlite';
import {chmodSync,closeSync,existsSync,lstatSync,mkdirSync,openSync,readFileSync,readSync,renameSync,rmSync,statfsSync,writeFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';

// Schema versions are independent of the player and the optional service flags.
export function supportedSchema(db:DatabaseSync, schema:'main'|'dm'='main'){
  const version=db.prepare('PRAGMA '+schema+'.user_version').get()!.user_version;
  if(version!==0 && version!==1)throw Error('数据库格式不受支持，请使用匹配的服务版本');
  return version;
}

function verify(db:DatabaseSync){
  if(db.prepare('PRAGMA quick_check(1)').get()?.quick_check!=='ok' ||
    db.prepare('PRAGMA foreign_key_check').get())throw Error('账号数据完整性检查失败');
}
function digest(file:string){
  const hash=createHash('sha256'), block=Buffer.alloc(65536), fd=openSync(file,'r');
  try{
    for(let n;(n=readSync(fd,block,0,block.length,null));)hash.update(block.subarray(0,n));
    return hash.digest('hex');
  }finally{closeSync(fd)}
}

// SQLite materializes a committed image (including WAL). Never copy live DB
// files or include the attached delivery store. Recovery is offline only.
function snapshot(db:DatabaseSync,path:string){
  const root=path+'.migrations';
  mkdirSync(root,{recursive:true,mode:0o700});
  const stat=lstatSync(root);
  if(!stat.isDirectory()||stat.isSymbolicLink()||
    (process.platform!=='win32' && ((stat.mode&0o077)!==0||stat.uid!==process.getuid?.())))
    throw Error('迁移备份目录权限无效');
  const id=randomUUID(),stage=join(root,'.pending-'+id);
  const site=db.prepare("SELECT 1 FROM sqlite_master WHERE name='account_passkey_site'").get()
    ? db.prepare('SELECT * FROM account_passkey_site').get():undefined;
  const ledgerPath=path+'.revocations';
  if(site && !existsSync(ledgerPath))throw Error('Passkey site or revocation ledger mismatch');
  if(!site && existsSync(ledgerPath))throw Error('Unpaired passkey revocation ledger');
  const ledger=site?new DatabaseSync(ledgerPath,{readOnly:true}):undefined;
  try{
    const bytes=(conn:DatabaseSync)=>Number(conn.prepare('PRAGMA page_size').get()!.page_size)*
      Number(conn.prepare('PRAGMA page_count').get()!.page_count);
    const space=statfsSync(root);
    if(space.bavail*space.bsize<3*bytes(db)+(ledger?bytes(ledger):0)+1048576)
      throw Error('账号迁移备份空间不足');
    mkdirSync(stage,{mode:0o700});
    const copy=(source:DatabaseSync,name:string)=>{
      const file=join(stage,name);
      source.prepare('VACUUM main INTO ?').run(file);
      chmodSync(file,0o600);
      const check=new DatabaseSync(file,{readOnly:true});
      try{
        verify(check);
        if(source===ledger){
          if(check.prepare('SELECT id FROM identity').get()?.id!==site!.ledger)throw Error('Wrong passkey revocation ledger');
          if(Number(check.prepare('SELECT count(*) n FROM revoked').get()?.n)<Number(site!.floor??0))
            throw Error('Stale passkey revocation ledger');
        }
      }finally{check.close()}
      return {name,sha256:digest(file)};
    };
    const files=[copy(db,'grants.sqlite')];
    if(ledger)files.push(copy(ledger,'grants.sqlite.revocations'));
    writeFileSync(join(stage,'manifest.json'),JSON.stringify({format:1,from:0,to:1,created:Date.now(),files}),
      {mode:0o600,flag:'wx',flush:true});
    const target=join(root,'v0-'+createHash('sha256').update(JSON.stringify(files)).digest('hex'));
    if(existsSync(target)){
      // Startup can retry a failed migration. Reuse only a complete, verified pair.
      const info=JSON.parse(readFileSync(join(target,'manifest.json'),'utf8'));
      if(info.format!==1 || info.from!==0 || info.to!==1 || JSON.stringify(info.files)!==JSON.stringify(files) ||
        files.some(file=>digest(join(target,file.name))!==file.sha256))throw Error('上一次迁移备份校验失败，请隔离检查');
      rmSync(stage,{recursive:true});
    }else renameSync(stage,target);
  }catch(error){
    rmSync(stage,{recursive:true,force:true});
    throw error;
  }finally{ledger?.close()}
}

export function upgradeAccounts(db:DatabaseSync,path:string,initialize:()=>void){
  const change=()=>db.prepare('PRAGMA data_version').get()!.data_version;
  const before=change(), legacy=supportedSchema(db)===0;
  if(legacy){
    const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    const existing=tables.some(t=>t.name!=='grants') || !!db.prepare('SELECT 1 FROM grants LIMIT 1').get();
    if(existing){
      verify(db);
      snapshot(db,path);
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try{
    if(change()!==before)throw Error('备份期间账号库已变化，请重新启动服务');
    initialize();
    if(legacy){
      verify(db);
      db.exec('PRAGMA main.user_version=1');
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error}
}
