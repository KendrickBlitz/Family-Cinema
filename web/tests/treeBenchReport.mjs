const round=x=>Number(x.toFixed(3));
const quantiles=a=>{
 const v=a.filter(Number.isFinite).sort((a,b)=>a-b);
 return [v.length,...[0.5,0.95,0.99].map(q=>v.length?round(v[Math.floor((v.length-1)*q)]):null)];
};
export function summarize({mode,data}){
 const {A}=data;
 const duration=(A.tx.at(-1)-A.tx.find(Number.isFinite)+1000/60)/1000;
 const rate=(p,i)=>{
  const counters=Object.values(p.counters);
  // Chromium may nominate multiple ICE pairs during a run. A snapshot of a
  // single pair can miss traffic. Keep that sample out of aggregate rates.
  if(i===0 && counters.some(c=>c[0]<c[2]))return null;
  return round(counters.reduce((s,c)=>s+c[i],0)*8/1e6/duration);
 };
 const extra=[],arrival=[],latency=[];
 const edges={};
 for(const [id,p] of Object.entries(data)){
  if(id==='A') continue;
  const parent=Object.keys(p.counters).sort((a,b)=>p.counters[b][3]-p.counters[a][3])[0];
  const parentData=data[parent];
  const delta=p.rx.map((t,i)=>t && parentData.rx[i] ? t-parentData.rx[i] : NaN);
  if(parent!=='A'){
   extra.push(...delta);
   arrival.push(...p.draw.map((t,i)=>t && parentData.draw[i] ? t-parentData.draw[i] : NaN));
  }
  latency.push(...p.draw.map((t,i)=>t && A.tx[i] ? t-A.tx[i] : NaN));
  edges[id]=[parent,p.rx.filter(Boolean).length,p.draw.filter(Boolean).length,p.forwarded,p.pli,p.errors.length];
 }
 return {duration:round(duration),mbps:Object.values(data).map(p=>rate(p,0)),video:Object.values(data).map(p=>rate(p,2)),
  encodeMs:quantiles((A.live||[]).map(row=>row[3]/1000)),
  decodeMs:quantiles(Object.values(data).slice(1).flatMap(v=>v.decodeMs||[])),
  edges,extraHop:quantiles(extra),drawDelta:quantiles(arrival),senderMs:quantiles(A.done.map((t,i)=>t-A.ready[i])),latency:quantiles(latency)};
}
