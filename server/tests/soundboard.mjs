import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {EventEmitter} from 'node:events';
import {SoundboardStore} from '../dist/soundboard.js';
import {labSounds} from '../dist/labSounds.js';
import {ticketDigest} from '../dist/roomTicket.js';

test('concurrent catalog additions and deletes preserve other uploads and recover after corrupt metadata',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ss-sounds-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const dir=path.join(root,'sounds'),index=path.join(root,'sounds.json');
  await fs.mkdir(dir);
  const store=new SoundboardStore(root);
  const add=async i=>{
    const tempFilePath=path.join(root,String(i));
    await fs.writeFile(tempFilePath,Buffer.alloc(48,i));
    return store.addUploadedAudio({tempFilePath,encrypted:true,category:'meme',uploadedBy:'test'});
  };
  const batch=i=>Array.from({length:12},(_,n)=>add(i+n));
  const entries=await Promise.all(batch(0));
  assert.equal((await store.list()).length,12);
  const second=await Promise.all([...batch(12),...entries.slice(0,6).map(item=>store.remove(item.id))]);
  assert.deepEqual((await store.list()).map(x=>x.id).sort(),
    [...entries.slice(6),...second.slice(0,12)].map(x=>x.id).sort());
  const original=await fs.readFile(index);
  await fs.writeFile(index,'{}');
  await assert.rejects(add(25),/Invalid sound catalog/);
  assert.equal(await fs.readFile(index,'utf8'),'{}');
  assert.equal((await fs.readdir(dir)).length,18);
  await fs.writeFile(index,original);
  await add(26);
  assert.equal((await store.list()).length,19);
});

test('an outstanding guest upload leaves a slot for the host and abort releases the guest slot',async()=>{
  let onRequest;
  const app={get(){},delete(){},addContentTypeParser(){},post(_path,opts){onRequest=opts.onRequest}};
  const sessions=new Map(['a','b','c'].map(id=>[ticketDigest(id.repeat(43)),{activeSocketId:id}]));
  const room={sessions,host:sessions.get(ticketDigest('a'.repeat(43))),state:{getSnapshot:()=>({})}};
  labSounds(app,{},new Map([['test',room]]));
  async function request(id){
    const reply={raw:new EventEmitter(),code(status){this.status=status;return this},send(){}};
    await onRequest({headers:{authorization:'Bearer '+id.repeat(43),'content-type':'application/octet-stream',
      'content-length':'128','x-sound-meta':'e2ee:v1:'+'A'.repeat(16)+':'+'B'.repeat(24)},query:{category:'meme'}},reply);
    return reply;
  }
  const guest=await request('b'),host=await request('a');
  assert.equal(guest.status,undefined);
  assert.equal(host.status,undefined);
  assert.equal((await request('c')).status,429);
  guest.raw.emit('close');
  const next=await request('c');
  assert.equal(next.status,undefined);
  next.raw.emit('finish');
  host.raw.emit('finish');
});
