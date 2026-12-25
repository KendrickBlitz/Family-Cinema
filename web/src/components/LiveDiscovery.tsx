import { useRef, useState } from 'react';
import { CalendarDays, ChevronDown, Loader2, Search, X } from 'lucide-react';
import { PLATFORM_LABELS, formatRoomInput } from '../utils/streamSelection';
import { eventChannels, parseMatches, providers, rankResults, titleMatches, type Channel, type Match, type Provider, type Result, type SearchRow } from '../utils/liveDiscovery';
import type { StreamSlot } from '../types';

const chip = 'inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-xs bg-zinc-800 text-zinc-300 hover:bg-zinc-700 aria-pressed:bg-sky-600 aria-pressed:text-white disabled:opacity-50';
const dates = new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
type Props = { busy: boolean; onImport: (choice: Channel, slot: StreamSlot) => Promise<string> };

export function LiveDiscovery({ busy, onImport }: Props) {
  const discover = window.syncstageDesktop?.discoverLive;
  const [tab, setTab] = useState<'schedule'|'search'|null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Provider | ''>('');
  const [rows, setRows] = useState<Result[]>([]);
  const [failures, setFailures] = useState<Provider[]>([]);
  const [pending, setPending] = useState(0);
  const [searched, setSearched] = useState('');
  const [games, setGames] = useState<Match[]>([]);
  const [loading, setLoading] = useState(false);
  const [current, setCurrent] = useState<Match>();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [matched, setMatched] = useState<Result[]>([]);
  const listings = useRef(new Map<Provider, { time: number; data: Promise<Result[]> }>());
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [slot, setSlot] = useState<StreamSlot>('primary');
  const searchId = useRef(0);
  const linksId = useRef(0);
  const results = useRef<HTMLDivElement>(null);
  if (!discover) return null;

  function lookup(provider: Provider, term: string) {
    const cached = listings.current.get(provider);
    if (term === 'CS2' && cached && Date.now() - cached.time < 60_000) return cached.data;
    const data = discover!(provider, term).then(value => {
      if (!Array.isArray(value)) throw Error();
      return (value as SearchRow[]).map((row,rank) => ({...row,platform:provider,rank}));
    });
    if (term === 'CS2') {
      listings.current.set(provider,{time:Date.now(),data});
      void data.catch(() => listings.current.delete(provider));
    }
    return data;
  }

  function search(term: string, platform: Provider | '' = '') {
    const q = term.trim();
    if (!q) return;
    const id = ++searchId.current;
    const sources = platform ? [platform] : providers;
    setTab('search'); setQuery(q); setSearched(q); setFilter(platform); setMessage('');
    setRows([]); setFailures([]); setPending(sources.length);
    results.current?.scrollTo(0,0);
    for (const provider of sources) {
      void lookup(provider, q).then(additions => {
        if (id !== searchId.current) return;
        setRows(old => rankResults([...old, ...additions]));
      }).catch(() => {
        if (id === searchId.current) setFailures(old => [...old, provider]);
      }).finally(() => { if (id === searchId.current) setPending(n => n - 1); });
    }
  }
  async function schedule() {
    setTab('schedule'); setError(''); setLoading(true); setMessage('');
    setCurrent(undefined); ++linksId.current;
    try { setGames(parseMatches(await discover!('schedule'))); }
    catch { setError('赛程暂时不可用，请检查网络或使用直播间搜索。'); }
    finally { setLoading(false); }
  }
  async function expand(game: Match) {
    const id = ++linksId.current;
    if (game === current) { setCurrent(undefined); return; }
    setCurrent(game); setChannels(game.direct); setLoadingLinks(Boolean(game.page));
    setMatched([]);
    if (game.time <= Date.now() + 30*60_000) {
      for (const provider of providers) {
        if (provider === 'twitch') continue;
        void lookup(provider,'CS2').then(rooms => {
          if (id !== linksId.current) return;
          const hits = rooms.filter(r => r.live && titleMatches(game.teams,r.title));
          if (hits.length) setMatched(old => rankResults([...old,...hits]));
        }).catch(() => { /* event channels still work */ });
      }
    }
    setMessage('');
    if (!game.page) return;
    try {
      const data = await discover!('channels', game.page);
      if (id === linksId.current) setChannels([...game.direct,...eventChannels(data)]);
    } catch { /* event search remains available */ }
    finally { if (id === linksId.current) setLoadingLinks(false); }
  }
  async function choose(channel: Channel) {
    const target = slot === 'primary' ? '主画面' : '副路解说';
    setMessage('正在解析' + target + ' · ' + channel.name);
    try {
      const title = await onImport(channel,slot);
      setMessage('已填入' + target + ' · ' + (title || channel.name) + '。确认后点击底部按钮同步。');
      setTab(null);
    } catch (e) { setMessage('解析失败 · ' + (e instanceof Error ? e.message : '请换一个频道')); }
  }
  const visible = filter ? rows.filter(row => row.platform === filter) : rows;
  return <section className="rounded-xl border border-zinc-700/80 bg-zinc-950/80 p-2.5 text-xs text-zinc-300 space-y-2" aria-label="快捷选流">
    <div className="flex flex-wrap items-center gap-1.5">
      <button type="button" className={chip} aria-pressed={tab === 'schedule'} disabled={busy || loading}
        onClick={() => tab === 'schedule' ? setTab(null) : void schedule()}><CalendarDays size={14}/>CS2 赛程</button>
      <button type="button" className={chip} aria-pressed={tab === 'search'} disabled={busy}
        onClick={() => setTab(tab === 'search' ? null : 'search')}><Search size={14}/>直播间搜索</button>
      {tab && <><span className="ml-auto text-zinc-400">导入到</span>
        {(['primary','secondary'] as const).map(s => <button key={s} type="button" className={chip} disabled={busy}
          aria-pressed={slot === s} onClick={() => setSlot(s)}>{s === 'primary' ? '主画面' : '副路解说'}</button>)}
        <button type="button" aria-label="收起快捷选流" disabled={busy} onClick={() => setTab(null)} className="p-1"><X size={14}/></button></>}
    </div>
    {message && <p role="status" className={message.startsWith('解析失败') ? 'text-rose-300' : 'text-sky-300'}>{message}</p>}
    {tab === 'search' && <>
      <div className="flex gap-2">
        <input type="text" maxLength={60} className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-zinc-700 bg-zinc-900 text-white" value={query}
          placeholder="搜索主播、直播间或赛事名称" onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (!e.nativeEvent.isComposing && !busy) search(query,filter); } }}/>
        <button type="button" disabled={!query.trim() || busy} className={chip} aria-pressed onClick={() => search(query,filter)}>搜索</button>
      </div>
      <div className="flex flex-wrap gap-1">
        {(['', ...providers] as const).map(p => <button key={p} type="button" className={chip} aria-pressed={p === filter}
          disabled={busy} onClick={() => {setFilter(p); if(query.trim()) search(query,p);}}>{p ? PLATFORM_LABELS[p] : '全部平台'}</button>)}
      </div>
      <div className="flex flex-wrap items-center gap-1 text-zinc-400" role="status">
        {pending > 0 && <Loader2 size={13} className="animate-spin"/>}
        {searched && ('“' + searched + '” · ' + visible.length + ' 个结果' + (pending ? ' · 仍在搜索' : ''))}
        {failures.length > 0 && <span className="text-amber-300"> · {failures.map(p=>PLATFORM_LABELS[p]).join('、')}暂不可用</span>}
        {failures.includes('twitch') && /^[a-zA-Z0-9_]{3,25}$/.test(searched) &&
          <button type="button" className="text-sky-300" disabled={busy}
            onClick={()=>void choose({platform:'twitch',name:searched,url:formatRoomInput(searched,'twitch',false)})}>按 Twitch 频道名直接解析</button>}
      </div>
      <div ref={results} className="max-h-[34vh] overflow-y-auto divide-y divide-zinc-800">
        {visible.map(r => <button type="button" key={r.platform+r.id} disabled={busy}
          onClick={() => void choose({platform:r.platform, name:r.name, url:formatRoomInput(r.id,r.platform,false)})}
          className="flex w-full items-center gap-2 p-2 rounded-lg text-left hover:bg-zinc-800 disabled:opacity-50">
          <span className="w-14 shrink-0 text-sky-300">{PLATFORM_LABELS[r.platform]}</span>
          <span className="flex-1 min-w-0"><b className="block truncate text-zinc-100">{r.name || r.id}</b><span className="block truncate text-zinc-400">{r.title || r.id}</span></span>
          <span className={r.live ? 'text-emerald-400' : 'text-zinc-500'}>{r.live ? '直播中' : '未开播'}</span><span>导入</span>
        </button>)}
      </div>
    </>}
    {tab === 'schedule' && <>
      <div className="flex items-center justify-between text-zinc-400 gap-2 flex-wrap">
        <button type="button" className="hover:text-sky-300" data-cursor onClick={() => void window.syncstageDesktop?.openExternalUrl?.('https://liquipedia.net/counterstrike/Liquipedia:Matches')}>Liquipedia · CS2 赛程 ↗</button>
        <span>本地时间 · 赛事频道可能有多场比赛</span>
        <button type="button" disabled={loading || busy} onClick={() => void schedule()}>刷新</button>
      </div>
      {loading ? <p>正在获取赛程…</p> : error || !games.length ? <p>{error || '暂无进行中或即将开始的比赛'}</p> :
        <div className="max-h-[38vh] overflow-y-auto divide-y divide-zinc-800">
          {games.map((g,i) => <div key={i}>
            <button type="button" className="flex w-full gap-2 items-center p-2 text-left hover:bg-zinc-800 rounded-lg" disabled={busy}
              aria-expanded={current===g} onClick={() => void expand(g)}>
              <span className="w-24 shrink-0">{dates.format(g.time)}{g.time<=Date.now() && <span className="block text-emerald-400">已到开赛时间</span>}</span>
              <span className="min-w-0 flex-1"><b className="block text-white">{g.teams.join('  vs  ')}</b><span className="text-zinc-400">{g.event}</span></span>
              <ChevronDown size={15} className={current===g ? 'rotate-180' : ''}/>
            </button>
            {current === g && <div className="flex gap-1.5 flex-wrap px-2 pb-2">
              {matched.length > 0 && <div className="w-full space-y-1">
                <p className="text-emerald-300">直播标题匹配双方队名</p>
                {matched.slice(0,4).map(r => <button type="button" disabled={busy} key={r.platform+r.id}
                  className="block w-full truncate text-left rounded-lg bg-emerald-950/50 px-2 py-1.5 hover:bg-emerald-900"
                  onClick={()=>void choose({platform:r.platform,name:r.name,url:formatRoomInput(r.id,r.platform,false)})}>
                  {PLATFORM_LABELS[r.platform]} · {r.name}　{r.title}
                </button>)}
              </div>}
              <p className="w-full text-zinc-400">赛事频道 · 请核对实际场次</p>
              {loadingLinks && <span>查找赛事频道…</span>}
              {!loadingLinks && !channels.length && <span>暂无可用频道</span>}
              {channels.map(c => <button type="button" key={c.url} disabled={busy} className={chip} onClick={()=>void choose(c)}>{PLATFORM_LABELS[c.platform]} · {c.name}</button>)}
              <button type="button" disabled={busy} className="text-sky-300 p-1" onClick={()=>search(g.event.slice(0,60))}>搜同名赛事</button>
            </div>}
          </div>)}
        </div>}
    </>}
  </section>;
}
