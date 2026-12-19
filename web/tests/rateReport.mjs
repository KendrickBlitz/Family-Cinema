// node web/tests/rateReport.mjs data/tree-bench 24
import fs from 'node:fs';
import path from 'node:path';
const [dir='data/tree-bench',duration='24']=process.argv.slice(2);
const pct=(xs,f=.95)=>{
 const a=xs.filter(Number.isFinite).sort((a,b)=>a-b);
 return a.length?+a[Math.floor((a.length-1)*f)].toFixed(2):null;
};
const results=[];
for(const file of fs.readdirSync(dir).sort()){
 if(!/^(av1|h265)-rate[A-Za-z]+-\d+-\d+\.json$/.test(file)||!file.includes('-'+duration+'-'))continue;
 const {codec,mode,seconds,data,fault}=JSON.parse(fs.readFileSync(path.join(dir,file)));
 const {A,...others}=data;
 const vs=Object.values(others);
 const changes=A.changes.map(([t,v])=>[Math.round(t),v]);
 const mbps=(start,end)=>+(A.live.slice(start*60,end*60).reduce((n,v)=>n+v[2],0)*8/1e6/(end-start)).toFixed(3);
 const spread=A.tx.map((_,i)=>{
   const t=vs.map(r=>r.draw[i]);
   return t.every(Number.isFinite)?Math.max(...t)-Math.min(...t):NaN;
 });
 const gaps=vs.flatMap(v=>{
   const times=v.draw.filter(Number.isFinite);
   return times.slice(1).map((t,i)=>t-times[i]);
 });
 const latency=vs.flatMap(v=>v.draw.map((t,i)=>t?t-A.tx[i]:NaN));
 const low=A.live.find(v=>v[1]<8e6);
 const high=A.live.find(v=>v[0]>=9000&&v[1]===8e6);
 const result={file,codec,mode,seconds,changes,
   actualMbps:Array.from({length:seconds},(_,i)=>mbps(i,i+1)),
   initial:mbps(0,3),constrained:mbps(4,9),final:mbps(seconds-3,seconds),
   lowMs:low?Math.round(low[0]-3000):null,highMs:low&&high?Math.round(high[0]-9000):null,
   queueBytesMax:Math.max(...A.live.map(v=>v[4])),
   encodeP95:pct(A.live.map(v=>v[3]/1000)),publishP95:pct(A.done.map((t,i)=>t-A.ready[i])),
   drawn:vs.map(v=>v.draw.filter(Number.isFinite).length),expected:seconds*60,
   common:spread.filter(Number.isFinite).length,skewP95:pct(spread),
   latencyP95:pct(latency),gapMax:pct(gaps,1),gapP95:pct(gaps),
   last120:Math.min(...vs.map(v=>v.draw.slice(-120).filter(Number.isFinite).length)),
   affected:fault?.affected,plans:A.routes.map(r=>r.id)};
 results.push(result);
}
console.log(JSON.stringify(results,null,2));
