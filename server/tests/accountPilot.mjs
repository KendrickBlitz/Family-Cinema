import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {pilotSettings} from '../dist/accountPilot.js';
import {DeviceAccess} from '../dist/deviceAccess.js';

const env={LAB_PASSKEY_ORIGIN:'https://pilot.example.test:12443',LAB_DM_STAGE:'pilot',LAB_MAIL_PROVIDER:'managed'};
test('pilot requires a separate site, managed mail and a bounded private list',()=>{
  assert.deepEqual(pilotSettings(env,'First@example.test\r\nsecond@example.test\n').list,
    ['first@example.test','second@example.test']);
  for(const list of ['', 'a@b.test\na@B.test','a@b.test,c@d.test','*',Array.from({length:11},(_,i)=>i+'@b.test').join('\n')]){
    assert.throws(()=>pilotSettings(env,list));
  }
  for(const override of [{LAB_PASSKEY_ORIGIN:'https://production.example.test'},
    {LAB_PASSKEY_ORIGIN:'https://pilot.example.test/lab'},{LAB_PASSKEY_ORIGIN:'http://pilot.example.test'},
    {LAB_DM_STAGE:'live'},{LAB_MAIL_PROVIDER:'mock'},{LAB_MAIL_PROVIDER:'directmail'},
    {LAB_DEVICE_DB:'/devices/grants.sqlite'},{LAB_DM_PILOT_TO:'user@example.test'},{LAB_ACCESS:'conflict'}]){
    assert.throws(()=>pilotSettings({...env,...override},'first@example.test'));
  }
});

test('ordinary coordinator and rehearsal refuse each other’s databases',t=>{
  const dir=mkdtempSync(join(tmpdir(),'cinema-a10-'));
  const file=join(dir,'grants.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const db=new DatabaseSync(file);
  try{
    assert.throws(()=>new DeviceAccess(file,true));
    db.exec('CREATE TABLE account_pilot(ready INTEGER); INSERT INTO account_pilot VALUES(0)');
    assert.throws(()=>new DeviceAccess(file));
    const devices=new DeviceAccess(file,true);
    try{
      assert.equal(devices.canEnrollPilotDevice(),true);
      db.exec('CREATE TABLE account_policy(mode TEXT)');
      assert.equal(devices.canEnrollPilotDevice(),false);
      db.exec('DROP TABLE account_policy; UPDATE account_pilot SET ready=1');
      assert.equal(devices.canEnrollPilotDevice(),false);
    }finally{devices.close()}
  }finally{db.close()}
});
