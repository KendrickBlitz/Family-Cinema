// node web/tests/recoveryReport.mjs data/tree-bench 10
// Use per-frame observed hops: the highest-volume link may have already left.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const [, ,dir='data/tree-bench',duration='10']=process.argv;
const results=[];
for(const name of fs.readdirSync(dir).sort()){
 if(!name.match(/^(h265|av1)-(stall|quit|loss|queue|auto)-/)||!name.includes('-'+duration+'-')||!name.endsWith('.json'))continue;
 const {codec,mode,seconds,data,fault}=JSON.parse(fs.readFileSync(path.join(dir,name)));
 const {A}=data;
 const ids=Object.keys(data).filter(id=>id!=='A');
 const rows={};
 const summary={codec,mode,name,rows};
 if(!fault){
  const wire=Object.values(A.counters).reduce((n,c)=>n+c[0],0);
  const tx=Object.values(A.counters).reduce((n,c)=>n+c[2],0);
  summary.sourceMbps=+(wire*8/1e6/seconds).toFixed(3);
  summary.sourceVideoMbps=+(tx*8/1e6/seconds).toFixed(3);
  const sorted=A.done.map((t,i)=>t-A.ready[i]).sort((a,b)=>a-b);
  summary.enqueueP95=+sorted[Math.floor(.95*(sorted.length-1))].toFixed(2);
  for(const id of ids)rows[id]={draw:data[id].draw.filter(Boolean).length};
  assert(ids.every(id=>rows[id].draw===seconds*60));
 }else{
  const {t,branch,affected}=fault;
  const move=A.routes.find(r=>r.t>=t&&affected.every(id=>r.parents[id]!==branch));
  assert(move,'Missing route change');
  summary.moveMs=Math.round(move.t-t);
  for(const id of ids){
   const {hops,draw}=data[id];
   const after=draw.filter(v=>v>t-100);
   const first=hops.findIndex((from,i)=>from&&from!==branch&&A.tx[i]>=t&&draw[i]);
   const row=rows[id]={affected:affected.includes(id),from:fault.before[id]||'A',to:move.parents[id]||'A',
    draw:draw.filter(Boolean).length,final120:draw.slice(-120).filter(Boolean).length,
    maxGapMs:Math.round(Math.max(...after.slice(1).map((v,i)=>v-after[i])))};
   if(row.affected){
    assert(first>=0,'No decoded frame after handover');
    row.recoveryMs=Math.round(draw[first]-t);
   }
   assert(row.final120>=115);
  }
 }
 results.push(summary);
}
console.log(JSON.stringify(results,null,2));
