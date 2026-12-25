import {useLayoutEffect,useRef,useState,type CSSProperties} from 'react';
import {Check,Search,Shirt,X} from 'lucide-react';
import type {FanAvatar} from '../types';
import {applyFavoriteTeam,searchTeams,teamGames,teamLabel,type FavoriteTeam,type TeamGame} from '../utils/favoriteTeams';
import {AvatarPreview} from './AvatarPreview';
import './FavoriteTeamDialog.css';

const games=['val','lol','cs2'] as const;
const byName=new Intl.Collator('en',{numeric:true,sensitivity:'base'});

type Props={
  selected?:FavoriteTeam;
  avatar:FanAvatar;
  identity:string;
  seat?:number;
  printName?:string;
  motion:boolean;
  fromLobby:boolean;
  onSelect:(team?:FavoriteTeam)=>void;
  onClose:()=>void;
};

export function FavoriteTeamDialog({selected,avatar,identity,seat,printName,motion,fromLobby,onSelect,onClose}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const list=useRef<HTMLDivElement>(null);
  const [query,setQuery]=useState('');
  const [game,setGame]=useState<TeamGame|'all'>('all');
  const [draft,setDraft]=useState(selected);
  const changed=draft?.id!==selected?.id;
  const teams=searchTeams(query,game);
  useLayoutEffect(()=>{
    const element=dialog.current!;
    element.showModal();
    return ()=>element.close();
  },[]);
  useLayoutEffect(()=>{
    const panel=list.current!;
    panel.scrollTop=0;
    if(!query)panel.querySelector('[aria-pressed="true"]')?.scrollIntoView({block:'nearest'});
  },[game,query]);

  function dismiss(){
    dialog.current?.close();
    onClose();
  }
  function apply(){
    if(!changed)return dismiss();
    dialog.current?.close();
    onSelect(draft);
  }
  function reset(){setQuery('');setGame('all')}

  return <dialog ref={dialog} aria-labelledby="favorite-team-title" data-motion={motion}
    className={'md-window md-team'+(fromLobby?' favorite-team-dialog--lobby':'')}
    style={{'--kit-light':draft?.accentColor??avatar.glowstickColor} as CSSProperties}
    onCancel={event=>{event.preventDefault();dismiss()}}
    onKeyDown={event=>{
      if(event.key!=='Escape'||event.defaultPrevented||event.nativeEvent.isComposing)return;
      event.preventDefault();event.stopPropagation();
      if(query)setQuery('');
      else dismiss();
    }}>
    <header className="ft-header">
      <h2 id="favorite-team-title">选择主队</h2>
      <button type="button" aria-label="关闭主队选择" onClick={dismiss}><X size={17}/></button>
    </header>
    <div className="ft-main">
      <div className="ft-browser">
        <div className="ft-games" role="group" aria-label="游戏项目">
          <button type="button" aria-pressed={game==='all'} onClick={()=>setGame('all')}>全部</button>
          {games.map(id=><button type="button" key={id} aria-pressed={game===id}
            onClick={()=>setGame(id)}>{teamGames[id]}</button>)}
        </div>
        <div className="ft-search">
          <Search size={15}/>
          <input type="search" aria-label="搜索战队" placeholder="搜索队名、简称或中文名" value={query}
            onChange={event=>setQuery(event.target.value)}/>
          {query&&<button type="button" aria-label="清空搜索" onClick={()=>setQuery('')}><X size={14}/></button>}
        </div>
        <div className="ft-list" ref={list}>
          {games.map(id=>{
            const entries=teams.filter(team=>team.game===id).sort((a,b)=>byName.compare(a.name,b.name));
            if(!entries.length)return null;
            return <section key={id} aria-label={teamGames[id]}>
              <h3>{teamGames[id]} <span>{entries.length}</span></h3>
              <div className="ft-grid">
                {entries.map(team=><button type="button" className="ft-team" key={team.id}
                  aria-label={teamLabel(team)} aria-pressed={team.id===draft?.id}
                  style={{'--club':team.accentColor} as CSSProperties} onClick={()=>setDraft(team)}>
                  <img src={team.logoUrl} width={36} height={36} alt=""/>
                  <span>{team.name}</span>
                  {team.id===draft?.id&&<Check size={15}/>}
                </button>)}
              </div>
            </section>;
          })}
          {!teams.length&&<div className="ft-empty" role="status">没有找到匹配的战队
            <button type="button" onClick={reset}>显示全部战队</button></div>}
        </div>
      </div>
      <div className="ft-fitting">
        <AvatarPreview kitView portrait avatar={applyFavoriteTeam(avatar,draft)} identity={identity}
          seat={seat} printName={printName}/>
        <div className="ft-name" aria-live="polite">
          {draft?<img src={draft.logoUrl} alt=""/>:<Shirt size={26}/>}
          <div><strong>{draft?.name??'自定义配色'}</strong>
            <small>{draft?teamGames[draft.game]:'个人造型'} · {changed?'试穿中':draft?'当前主队':'当前造型'}</small>
          </div>
        </div>
      </div>
    </div>
    <footer className="ft-actions">
      <button type="button" disabled={!draft} onClick={()=>setDraft(undefined)}>恢复自定义配色</button>
      <button type="button" className="ft-apply" onClick={apply}>{changed?(draft?'设为主队':'取消主队'):'完成'}</button>
    </footer>
  </dialog>;
}
