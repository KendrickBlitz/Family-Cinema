import test from 'node:test';
import assert from 'node:assert/strict';
import {fixedTree,VideoTree,chooseTree} from '../src/utils/videoTree.ts';

test('two volunteers serve at most four viewers, deterministic across join order',()=>{
 const ids=Array.from('BCDEFGH');
 const members=ids.map(id=>[id,{role:'BC'.includes(id)?'branch':'viewer',neighbors:ids}]);
 const routes=[['D','B'],['E','C'],['F','B'],['G','C']];
 assert.deepEqual([...fixedTree(new Map(members))],routes);
 assert.deepEqual([...fixedTree(new Map(members.reverse()))],routes);
});
test('requires a bidirectional link and no implicit volunteers',()=>{
 const a={role:'branch',neighbors:['C']},b={role:'viewer',neighbors:[]};
 const caps=new Map([['B',a],['C',b]]);
 assert.equal(fixedTree(caps).size,0);
 b.neighbors=['B'];
 assert.equal(fixedTree(caps).get('C'),'B');
 a.role='viewer';
 assert.equal(fixedTree(caps).size,0);
});
function network() {
 const ids=['A','B','C'],frames=[],notes=[],state={};
 const peers=Object.fromEntries(ids.map(id=>[id,new VideoTree(id==='B'?'branch':'viewer',s=>state[id]=s,()=>{})]));
 function sync(connected,healthy=true) {
  for(const id of connected)peers[id].sync(connected.filter(to=>id!==to).map(to=>({
   sid:to,note:s=>{notes.push([id,to,s]);return true},
   forward:p=>{frames.push([id,to,p]);return healthy}
  })));
 }
 function flush(){
  while(notes.length){const [from,to,s]=notes.shift();peers[to].control(from,s,from==='A')}
 }
 sync(ids);flush();
 const packet=new Uint8Array(60);new DataView(packet.buffer).setUint32(24,12);
 return {...peers,sync,frames,flush,packet,state};
}
test('only authorized source can assign children and forwarding never recurses',async()=>{
 const {A,B,C,frames,flush,packet}=network();
 B.control('C','tree1:["route",12,["A"]]',false);
 B.forward('C',packet);assert.equal(frames.length,0);
 const leaves=await A.prepare(12,10,packet);
 assert.deepEqual([...leaves],[['C','B']]);flush();
 B.forward('A',packet);C.forward('B',packet);
 assert.equal(frames.length,1);assert.equal(frames[0][2],packet);
 assert.equal(C.origin('B',packet),'A');
 assert.equal(C.origin('A',packet),undefined);
 assert.equal(await C.verify('A',12,10,packet),true);
 C.stopInput('A');assert.equal(C.origin('B',packet),undefined);
});
test('a late proof can arrive after video but tampering fails verification',async()=>{
 const {A,C,flush,packet}=network();
 await A.prepare(12,30,packet);flush();
 const forged=packet.slice();forged[40]=1;
 assert.equal(await C.verify('A',12,30,forged),false);
 await A.prepare(12,31,packet);
 const wait=C.verify('A',12,31,packet);flush();
 assert.equal(await wait,true);
 assert.equal(await C.verify('B',12,31,packet),false);
 assert.equal(await C.verify('A',13,31,packet),false);
});
test('branch loss or backpressure restores the original video route',async()=>{
 const {A,B,sync,flush,packet}=network();
 sync(['A','B','C'],false);flush();
 assert.equal((await A.prepare(12,1,packet)).size,1);flush();
 B.forward('A',packet);flush();
 assert.equal((await A.prepare(12,2,packet)).size,0);
 sync(['A','B','C']);flush();
 assert.equal((await A.prepare(12,3,packet)).size,0,'do not oscillate on a fresh capabilities message');
 A.stop(12);
 assert.equal((await A.prepare(13,1,packet)).size,1,'new stream can try again');
 sync(['A','C']);flush();
 assert.equal((await A.prepare(13,2,packet)).size,0);
});


function pool() {
 const ids=[...'BCDEFG'];
 const caps=new Map(ids.map(id=>[id,{modern:true,role:'BCD'.includes(id)?'auto':'viewer',neighbors:ids}]));
 const metrics=new Map(ids.slice(0,3).map(id=>[id,{at:5000,budget:24e6,lag:0,
   links:new Map(['A',...ids].map(other=>[other,{rtt:id==='B'?95:id==='C'?20:35,queue:0}]))}]));
 const blocked=new Map();
 const pick=(prev=new Map())=>chooseTree(caps,metrics,prev,'A',8e6,5200,blocked);
 return {metrics,caps,pick,blocked};
}
test('automatic election ranks real paths ahead of SID order and enforces consent and budget',()=>{
 const {caps,metrics,pick}=pool();
 const plan=pick();
 assert.deepEqual(new Set(plan.values()),new Set(['C','D']));
 assert.equal(plan.size,4);
 for(const root of plan.values())assert(!plan.has(root));
 metrics.get('B').budget=6e6;
 metrics.get('C').budget=12e6;
 caps.get('D').role='viewer';
 assert.deepEqual([...pick().values()],['C']);
 metrics.get('C').budget=8e6;
 assert.equal(pick().size,0);
});
test('stale, lagging or congested volunteers are not selected; a weak link cannot take down other pairs',()=>{
 const {caps,metrics,pick}=pool();
 metrics.get('B').at=1000;
 metrics.get('C').lag=300;
 for(const id of 'BCEF')metrics.get('D').links.get(id).queue=250000;
 assert.deepEqual([...pick()],[['G','D']]);
 caps.get('G').neighbors=['B'];
 assert.equal(pick().size,0);
});
test('hysteresis keeps healthy edges and replaces a failed volunteer without moving the other subtree',()=>{
 const {pick,blocked,metrics}=pool();
 const before=pick();
 for(const sample of metrics.get('B').links.values())sample.rtt=15;
 assert.deepEqual(pick(before),before);
 blocked.set('C',26000);
 const after=pick(before);
 assert(![...after.values()].includes('C'));
 assert.equal(after.size,4);
 for(const [id,via] of before)if(via==='D')assert.equal(after.get(id),'D');
});
test('direct media fault uses a stream-scoped fallback without accepting forged assignments',async()=>{
 const tree=new VideoTree('viewer',()=>{},()=>{});
 const messages=[];
 tree.sync([{sid:'B',note:s=>{messages.push(s);return true},forward:()=>true}],'A');
 try{
  tree.control('B','tree1:["ready","auto",["A"],2]',false);
  tree.start(91,8e6);
  tree.control('B','tree1:["fault",92,"",0]',false);
  assert.equal(tree.usesServer('B'),false);
  tree.control('B','tree1:["fault",91,"",0]',false);
  assert.equal(tree.usesServer('B'),true);
  await tree.prepare(91,1,new Uint8Array(32));
  const s=messages.find(m=>m.startsWith('tree1:["route"'));
  const receiver=new VideoTree('viewer',()=>{},()=>{});
  receiver.sync([{sid:'A',note:()=>true,forward:()=>true}],'B');
  receiver.control('A',s,false);
  assert(!receiver.acceptsServer('A',91));
  receiver.control('A',s,true);
  assert(receiver.acceptsServer('A',91));
  assert(!receiver.acceptsServer('A',92));
  tree.stop(91);
  assert(!tree.usesServer('B'));
 }finally{tree.sync([])}
});

test('pausing the source does not report a fault; a live source with a stalled branch does',t=>{
 let clock=500;
 t.mock.method(performance,'now',()=>clock);
 const notes=[];
 const tree=new VideoTree('viewer',()=>{},()=>{});
 tree.sync(['A','B'].map(sid=>({sid,note:m=>{notes.push([sid,JSON.parse(m.slice(6))]);return true},forward:()=>false})),'C');
 t.after(()=>tree.sync([]));
 const control=(...args)=>tree.control('A','tree1:'+JSON.stringify(args),true);
 const faults=()=>notes.filter(([,m])=>m[0]==='fault');
 control('route',5,['B'],'leaf',3,false);
 control('pulse',5,1,3);
 clock+=1500;
 control('pulse',5,2,3);
 assert.equal(faults().length,0);
 for(let i=1;i<=3;i++){
  clock+=240;
  control('pulse',5,2+i*14,3);
 }
 assert.deepEqual(faults(),[['A',['fault',5,'B',3]]]);
 control('route',5,[],'root',4,false);
 for(let i=1;i<=8;i++){
  clock+=240;
  for(let j=0;j<14;j++)tree.received('A',5);
  control('pulse',5,44+i*14,4);
 }
 assert.equal(faults().length,1);
});
test('quality reports require mutual reachability and expire even if the last score was good',()=>{
 const {caps,metrics,pick}=pool();
 for(const [sid,h] of metrics){
  if(sid==='C')h.links.get('A').rtt=500;
  if(sid==='B')caps.get(sid).neighbors=[];
  if(sid==='D')h.at=0;
 }
 assert.equal(pick().size,0);
});

test('a non-watching branch passes ciphertext through until the last downstream viewer stops',async()=>{
 const {A,B,C,frames,flush,packet,state}=network();
 await A.prepare(12,1,packet);flush();
 B.setLocalPolicy(false,true);
 A.setWatching('B',false);flush();
 assert.equal(A.feedsChildren('B'),true);
 assert.match(state.B,/仅转发/);
 B.forward('A',packet);
 assert.deepEqual(frames,[['B','C',packet]]);
 assert.equal(C.origin('B',packet),'A');
 A.setWatching('C',false);flush();
 assert.equal(A.feedsChildren('B'),false);
 B.forward('A',packet);
 assert.equal(frames.length,1);
 assert.equal(state.B,'');
 A.setWatching('C',true);
 assert.equal((await A.prepare(12,2,packet)).size,0,'idle node cannot be newly elected');
 A.setWatching('B',true);B.setLocalPolicy(true,true);
 assert.equal((await A.prepare(12,3,packet)).get('C'),'B');
});

test('withdrawing consent keeps the old branch until handover and allows rejoining',async()=>{
 const {A,B,C,frames,flush,packet}=network();
 await A.prepare(12,1,packet);flush();
 B.setLocalPolicy(false,false);
 B.forward('A',packet);
 assert.equal(frames.length,1);
 flush();
 assert.equal(A.feedsChildren('B'),false);
 assert.equal(C.origin('B',packet),undefined);
 B.forward('A',packet);
 assert.equal(frames.length,1);
 B.setLocalPolicy(true,true);flush();
 assert.equal((await A.prepare(12,2,packet)).get('C'),'B');
});

test('an auto branch with no local decoder ignores pulses and still forwards to both viewers',t=>{
 let now=100;
 t.mock.method(performance,'now',()=>now);
 const notes=[],frames=[];
 const node=new VideoTree('auto',()=>{},()=>{});
 node.sync(['A','C','D'].map(sid=>({
  sid,note:m=>{notes.push(JSON.parse(m.slice(6)));return true},
  forward:()=>{frames.push(sid);return true}
 })),'B');
 t.after(()=>node.sync([]));
 for(const id of ['A','C','D'])node.control(id,'tree1:["ready","viewer",["B"],2]',false);
 node.control('A','tree1:["route",12,["C","D"],"root",1,false]',true);
 node.setLocalPolicy(false,true);
 const packet=new Uint8Array(60);
 new DataView(packet.buffer).setUint32(24,12);
 for(let i=0;i<11;i++){
  node.control('A','tree1:'+JSON.stringify(['pulse',12,1+i*15,1]),true);
  node.forward('A',packet);
  now+=250;
 }
 assert.deepEqual(frames,Array(11).fill(['C','D']).flat());
 assert.equal(notes.filter(n=>n[0]==='fault').length,0);
});

test('a legacy sender cannot restart forwarding after consent expires',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {A,B,packet,flush,frames}=network();
 await A.prepare(12,1,packet);flush();
 B.setLocalPolicy(false,false);
 t.mock.timers.tick(1201);
 B.control('A','tree1:["route",12,["C"]]',true);
 B.forward('A',packet);
 assert.equal(frames.length,0);
});

test('video-only relay recovery requires a stable streak and ignores a retired stream',()=>{
 const tree=new VideoTree('viewer',()=>{},()=>{});
 tree.sync([{sid:'B',note:()=>true,forward:()=>true}],'A');
 try{
  tree.control('B','tree1:["ready","auto",["A"],2]',false);
  tree.start(70,8e6);
  tree.relayVideo('B');
  const end=tree.cooldown.get('B').until;
  for(const t of [end-11000,end-8000,end-2000,end,end+2000])tree.tryDirect('B',t,true);
  assert(tree.usesServer('B'));
  tree.tryDirect('B',end+4000,false);
  for(const t of [end+6000,end+8000])tree.tryDirect('B',t,true);
  assert(tree.usesServer('B'));
  tree.tryDirect('B',end+10000,true);
  assert(!tree.usesServer('B'));
  tree.relayVideo('B');
  assert.equal(tree.cooldown.get('B').strikes,1);
  tree.stop(70);
  assert.equal(tree.cooldown.size,0);
 }finally{tree.sync([])}
});

test('video-only handover is available with default viewers and never grants forwarding',async()=>{
 const sent=[];
 const tree=new VideoTree('viewer',()=>{},()=>{});
 tree.sync([{sid:'B',note:v=>{sent.push(v);return true},forward:()=>true}],'A');
 try{
  tree.control('B','tree1:["ready","viewer",["A"],2]',false);
  tree.start(87,8e6);
  assert.equal(tree.relayVideo('B'),true);
  await tree.prepare(87,1,new Uint8Array(32));
  assert(sent.some(s=>s.startsWith('tree1:["route",87,[],"root"')&&s.endsWith('true]')));
  assert.equal(tree.feedsChildren('B'),false);
  assert.equal(tree.topology(v=>v).parents.length,0);
 }finally{tree.sync([])}
});
