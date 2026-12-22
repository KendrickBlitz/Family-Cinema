import { useEffect, useRef, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import { favoriteTeams, type FavoriteTeam } from '../utils/favoriteTeams';

const byName = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const teamChoices = [...favoriteTeams].sort((a, b) => byName.compare(a.name, b.name));

export function FavoriteTeamDialog({ selected, fromLobby, onSelect, onClose }: {
  selected?: FavoriteTeam;
  fromLobby: boolean;
  onSelect: (team?: FavoriteTeam) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  function dismiss() {
    dialog.current?.close();
    onClose();
  }

  function choose(team?: FavoriteTeam) {
    dialog.current?.close();
    onSelect(team);
  }

  const filter = query.trim().toLowerCase();
  const teams = teamChoices.filter(team => team.name.toLowerCase().includes(filter) || team.id.includes(filter));
  return (
    <dialog ref={dialog} aria-labelledby="favorite-team-title" onCancel={event => { event.preventDefault(); dismiss(); }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.target instanceof HTMLInputElement && query) setQuery('');
        else dismiss();
      }}
      className={`m-auto w-[min(44rem,calc(100vw-2rem))] max-h-[calc(100vh-2rem)] rounded-2xl border border-zinc-700 bg-zinc-950 p-4 text-zinc-100 shadow-2xl backdrop:bg-black/70 sm:p-5 ${fromLobby ? 'favorite-team-dialog--lobby' : ''}`}>
      <header className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h2 id="favorite-team-title" className="text-lg font-semibold">选择主队</h2>
          <p className="mt-1 text-xs text-zinc-400">队服、帽徽和应援棒会随主队一起更换</p>
        </div>
        <button type="button" aria-label="关闭主队选择" onClick={dismiss}
          className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-800 hover:text-white"><X className="h-4 w-4" /></button>
      </header>
      <label className="mb-3 flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-zinc-400">
        <Search className="h-4 w-4" />
        <input type="search" aria-label="搜索战队" placeholder="搜索战队" value={query} onChange={event => setQuery(event.target.value)}
          className="w-full bg-transparent py-2 text-sm text-zinc-100 outline-none" />
      </label>
      <div className="grid max-h-[55vh] grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
        {teams.map(team => (
          <button key={team.id} type="button" onClick={() => choose(team)} aria-pressed={selected?.id === team.id}
            className="flex min-h-14 min-w-0 items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-2.5 py-2 text-left hover:border-zinc-600 aria-pressed:border-sky-500 aria-pressed:bg-sky-950/40">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-zinc-800 p-1.5">
              <img src={team.logoUrl} alt="" width={24} height={24} className="object-contain" />
            </span>
            <span className="min-w-0 flex-1 break-words text-xs font-semibold">{team.name}</span>
            {selected?.id === team.id && <Check className="h-4 w-4 shrink-0 text-sky-400" />}
          </button>
        ))}
      </div>
      {teams.length === 0 && <p className="py-3 text-sm text-zinc-400">没有找到匹配的战队</p>}
      <button type="button" onClick={() => choose()} className="mt-3 rounded-lg px-2 py-1.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-white">
        不设置主队，使用自定义配色
      </button>
    </dialog>
  );
}
