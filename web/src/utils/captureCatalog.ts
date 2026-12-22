import type { CaptureSourceItem } from '../types';

export function filterSources(items:CaptureSourceItem[],kind:'all'|'screen'|'window',query:string,more:boolean){
  const words=query.toLowerCase().trim().split(/\s+/);
  return items.filter(s=>{
    if(kind!=='all' && s.kind!==kind)return false;
    if(s.extra && !more && !query.trim())return false;
    const index=[s.name,s.process,s.className].join(' ').toLowerCase();
    return words.every(w=>index.includes(w));
  });
}

// Never silently retarget a selection by title or executable, even after a game restarts.
export function selectionState(previous:CaptureSourceItem|null,items:CaptureSourceItem[]){
  if(!previous || previous.kind==='picked')return {source:previous,message:''};
  const source=items.find(s=>s.id===previous.id)??null;
  if(source)return {source,message:''};
  const same=previous.process && items.some(s=>s.process===previous.process);
  return {source:null,message:same?'检测到同一应用的新窗口，请重新选择。':'所选来源已关闭或暂时不可见，请重新选择。'};
}
