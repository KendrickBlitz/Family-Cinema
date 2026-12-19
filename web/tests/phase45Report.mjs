// node web/tests/phase45Report.mjs data/tree-bench 10
// Compare by frame ID. Missing frames never count as zero-latency samples.
import fs from 'node:fs';
import path from 'node:path';
const [, ,dir='data/tree-bench',seconds='10',cloud='sync45']=process.argv;
function quantiles(values){
 const a=values.filter(Number.isFinite).sort((a,b)=>a-b);
 const q=f=>a.length?Number(a[Math.floor(f*(a.length-1))].toFixed(2)):null;
 return {n:a.length,p50:q(.5),p95:q(.95),p99:q(.99),max:q(1)};
}
function spread(rows,field,n) {
 const values=[];
 for(let i=0;i<n;i++){
  const times=rows.map(r=>r[field][i]);
  if(times.every(Number.isFinite))values.push(Math.max(...times)-Math.min(...times));
 }
 return quantiles(values);
}
const output={tests:[],cloud:[]};
for(const file of fs.readdirSync(dir).sort()){
 if(!file.endsWith('.json'))continue;
 const load=()=>JSON.parse(fs.readFileSync(path.join(dir,file)));
 if(file.startsWith(cloud+'-')){
  const {one,two,at,tones,diffs}=load();
  const skew=quantiles(Object.keys(one.shots).filter(t=>one.shots[t]>=at&&two.shots[t])
    .map(t=>Math.abs(one.shots[t]-two.shots[t])));
  const compare=(p,key)=>p.keyTimes.filter(t=>t>=at&&t<at+6800).map(t=>{
    const signal=p[key].find(m=>Math.abs(m-t)<350);
    if(signal!==undefined && tones.some(m=>Math.abs(m-t)<400))return signal-t;
    return NaN;
  });
  const raw=[one,two].flatMap(p=>compare(p,'inMarks'));
  const shifted=[one,two].flatMap(p=>compare(p,'audioMarks'));
  output.cloud.push({file,skew,videoBytes:diffs,before:quantiles(raw.map(Math.abs)),
    adjusted:quantiles(shifted.map(Math.abs)),signed:quantiles(shifted),total:shifted.length});
 }else if(/^(av1|h265)-(steady|unsynced|jitter|burst|syncLoss|shaped)-/.test(file) && file.includes('-'+seconds+'-')){
  const {mode,codec,data,fault}=load();
  const {A,...remote}=data;
  const viewers=Object.values(remote);
  const expected=Number(seconds)*60;
  const delivered=Object.fromEntries(Object.entries(remote).map(([id,r])=>[id,r.draw.filter(Number.isFinite).length]));
  const endToEnd=quantiles(viewers.flatMap(r=>r.draw.map((t,i)=>Number.isFinite(t)?t-A.tx[i]:NaN)));
  const result={file,mode,codec,delivered,expected,rx:spread(viewers,'rx',expected),draw:spread(viewers,'draw',expected),
    relayTarget:quantiles(A.targets),enqueue:quantiles(A.done.map((t,i)=>t-A.ready[i])),
    videoMbps:+(Object.values(A.counters).reduce((n,v)=>n+v[2],0)*8/1e6/Number(seconds)).toFixed(3),endToEnd};
  if(fault){
    const {t,affected,branch}=fault;
    const move=A.routes.find(r=>r.t>=t&&affected.every(id=>r.parents[id]!==branch));
    const restored=affected.map(id=>{
      const {draw,hops}=remote[id];
      return draw.find((v,i)=>v&&A.tx[i]>=t&&hops[i]&&hops[i]!==branch)-t;
    });
    result.fault={affected,routeMs:move?Math.round(move.t-t):null,
      recoveredMs:restored.map(Math.round),last120:Math.min(...viewers.map(v=>v.draw.slice(-120).filter(Boolean).length))};
  }
  output.tests.push(result);
 }
}
console.log(JSON.stringify(output,null,2));
