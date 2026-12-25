import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AudienceBudget,sameLook} from '../src/utils/audienceBudget.ts';

test('new room snapshots avoid rebuilding unchanged faces but detect clears and zero',()=>{
  const look={hairStyle:0,art:'art',brows:1};
  assert.ok(sameLook(look,{...look,chin:undefined}));
  assert.ok(!sameLook(look,{...look,chin:0}));
  assert.ok(!sameLook(look,{...look,art:undefined}));
  assert.ok(!sameLook(look,{art:'art',brows:1}));
});

test('crowd budget rotates through a full room with no starvation or retained snapshots',()=>{
  const queue=new AudienceBudget(),applied=[],look={art:'ink'};
  for(let frame=0;frame<21;frame++){
    const first=queue.begin(21);
    for(let i=0;i<21;i++){
      const seat=(first+i)%21;
      if(queue.allow(seat,undefined,look,false,0))applied.push(seat);
    }
  }
  assert.deepEqual(applied,Array.from({length:21},(_,i)=>i));
  assert.equal(queue.begin(0),0);
});

test('time cap yields to the next frame but never delays hiding art, removing doodles or priority changes',()=>{
  const queue=new AudienceBudget();
  queue.begin(10);
  assert.ok(queue.allow(0,undefined,{},false,20));
  assert.ok(!queue.allow(1,undefined,{},false,22));
  assert.ok(queue.allow(2,{art:'old'},{},false,23));
  assert.ok(queue.allow(3,{doodle:'old'},{},false,24));
  assert.ok(queue.allow(4,undefined,{art:'new'},true,25));
  assert.equal(queue.begin(10),1);
  assert.ok(queue.allow(1,undefined,{},false,30));
  assert.ok(queue.allow(2,undefined,{},false,31));
  assert.ok(!queue.allow(3,undefined,{},false,31));
  assert.equal(queue.begin(2),0);
});
