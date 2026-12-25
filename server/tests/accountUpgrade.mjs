import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {upgradeAccounts} from '../dist/accountUpgrade.js';
import {DeviceAccess} from '../dist/deviceAccess.js';
import {createCoordinator} from '../dist/coordinator.js';

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'ss-schema-')),path=join(dir,'grants.sqlite');
  const device=new DeviceAccess(path);
  device.issue('test');device.close();
  const db=new DatabaseSync(path);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})});
  return {path,db,version:()=>db.prepare('PRAGMA user_version').get().user_version};
}
test('migration takes verified WAL snapshot, pairs ledger, excludes delivery, and commits once',t=>{
  const {path,db,version}=fixture(t);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE account_passkey_site(n,ledger,floor);
    INSERT INTO account_passkey_site VALUES(1,'test',1);
    UPDATE grants SET revoked=17`);
  const ledger=new DatabaseSync(path+'.revocations');
  ledger.exec("CREATE TABLE identity(id);INSERT INTO identity VALUES('test');CREATE TABLE revoked(id);INSERT INTO revoked VALUES('revoked')");
  ledger.close();
  writeFileSync(path+'.messages','excluded');
  upgradeAccounts(db,path,()=>db.exec('CREATE TABLE after_upgrade(id)'));
  assert.equal(version(),1);
  upgradeAccounts(db,path,()=>{});
  const root=path+'.migrations',names=readdirSync(root);
  assert.equal(names.length,1);
  const snapshot=join(root,names[0]);
  assert.deepEqual(readdirSync(snapshot).sort(),['grants.sqlite','grants.sqlite.revocations','manifest.json']);
  const manifest=JSON.parse(readFileSync(join(snapshot,'manifest.json'),'utf8'));
  for(const file of manifest.files)assert.equal(createHash('sha256').update(readFileSync(join(snapshot,file.name))).digest('hex'),file.sha256);
  const before=new DatabaseSync(join(snapshot,'grants.sqlite'),{readOnly:true});
  try{
    assert.equal(before.prepare('SELECT revoked FROM grants').get().revoked,17);
    assert.equal(before.prepare("SELECT 1 FROM sqlite_master WHERE name='after_upgrade'").get(),undefined);
  }finally{before.close()}
});
test('failed main migration rolls back DDL, records and version without replaying backups',t=>{
  const {path,db,version}=fixture(t);
  assert.throws(()=>upgradeAccounts(db,path,()=>{
    db.exec('UPDATE grants SET revoked=5;CREATE TABLE partial(id)');
    throw Error('simulated failure');
  }),/simulated/);
  assert.equal(version(),0);
  assert.equal(db.prepare('SELECT revoked FROM grants').get().revoked,null);
  assert.throws(()=>upgradeAccounts(db,path,()=>{throw Error('repeat')}),/repeat/);
  assert.equal(readdirSync(path+'.migrations').length,1);
  db.exec('UPDATE grants SET revoked=23');
  upgradeAccounts(db,path,()=>db.exec('CREATE TABLE partial(id)'));
  assert.equal(db.prepare('SELECT revoked FROM grants').get().revoked,23);
});
test('unavailable backup or future schema leaves grant data untouched',t=>{
  const {path,db,version}=fixture(t);
  writeFileSync(path+'.migrations','blocked');
  const mutate=()=>db.exec('DELETE FROM grants');
  assert.throws(()=>upgradeAccounts(db,path,mutate));
  assert.equal(version(),0);
  db.exec('PRAGMA user_version=99');
  assert.throws(()=>new DeviceAccess(path),/版本/);
  assert.throws(()=>upgradeAccounts(db,path,mutate),/版本/);
  assert.equal(version(),99);
  assert.equal(db.prepare('SELECT count(*) n FROM grants').get().n,1);
});
test('future mailbox aborts the whole service schema change',async t=>{
  const {path,db,version}=fixture(t);
  const dm=new DatabaseSync(path+'.messages');
  dm.exec('PRAGMA user_version=42');dm.close();
  await assert.rejects(createCoordinator({access:'x'.repeat(64),deviceDb:path,accountMode:'closed',
    friendsMode:'full',privateChat:true}),/版本/);
  assert.equal(version(),0);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='accounts'").get(),undefined);
});
