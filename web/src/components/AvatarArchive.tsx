import {useEffect,useRef,useState} from 'react';
import {LockKeyhole,Check,Cloud,Copy,Download,FolderOpen,HardDrive,Plus,RefreshCw,Trash2,Upload,X} from 'lucide-react';
import type {FanAvatar} from '../types';
import {portrait} from '../utils/avatarTones';
import type {AvatarPatch} from '../utils/avatarPreferences';
import {ArchiveConflict,capacity,downloadLook,emptySlot,importLook,labelFor,localShelf,maxFile,
  restoreLook,shelf,shelfKey,snapshot,type Change,type Look,type Shelf,type Slot} from '../utils/avatarArchive';
import {AvatarPreview} from './AvatarPreview';
import {Face} from './FriendPortrait';
import './AvatarArchive.css';

export type ArchiveSession={
  origin:string;viewer?:string;cached:boolean;sessionId?:string;epoch?:string;available:boolean;revision?:number;
  inRoom:boolean;busy:boolean;dirty:boolean;blocked:boolean;reload:()=>Promise<boolean>;
};
type Props={avatar:FanAvatar;identity:string;onAvatar:(patch:AvatarPatch)=>void;session:ArchiveSession;paintPending:boolean};
type Selection={avatar:Look;label:string;row?:Slot;epoch?:string};
type Mode='save'|'rename'|'replace'|'delete'|'reload';
const captions={save:'另存为新造型',rename:'重命名',replace:'用当前造型覆盖',delete:'删除存档',reload:'载入账号最新资料'};
const date=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});

export function AvatarArchive({avatar,identity,session,onAvatar,paintPending}:Props){
  const {origin,viewer,cached,available}=session;
  const remote=!!viewer||cached;
  const [data,show]=useState<Shelf>(),latest=useRef<Shelf>();
  const [chosen,choose]=useState<Selection>();
  const [mode,edit]=useState<Mode>(),[name,rename]=useState('');
  const [notice,tell]=useState(''),[error,warn]=useState(''),[syncing,setBusy]=useState(false);
  const [reading,setReading]=useState(false);
  const [connection,setConnection]=useState('');
  const busy=reading||syncing;
  const file=useRef<HTMLInputElement>(null),lock=useRef(false),alive=useRef(false);
  const source=chosen?.avatar??avatar,row=chosen?.row;
  const selected=row&&data?.rows.find(r=>r.slot===row.slot);
  const outdated=!!row&&(!selected?.avatar||selected.revision!==row.revision||chosen?.epoch!==data?.epoch);
  const writable=!!data&&!connection&&(!remote||!!viewer&&available);
  const free=writable?emptySlot(data):undefined;
  const rows=data?.rows.filter(s=>s.avatar||s.locked).sort((a,b)=>b.updated-a.updated||a.slot-b.slot)??[];
  const restored=!!data?.epoch&&data.epoch!==session.epoch;
  const latestProfile=restored||(data?.profileRevision??0)>(session.revision??0);
  function select(value?:Selection){
    choose(value);edit(undefined);tell('');warn('');
  }
  function begin(action:Mode){
    edit(action);warn('');tell('');
    rename(action==='save'?(chosen?.row?(chosen.label.slice(0,20)+' 副本'):'造型 '+(free?.slot??1)):(row?.label??''));
  }
  async function query(change?:Change){
    if(!remote){
      const run=()=>localShelf(localStorage,change);
      return change&&navigator.locks?navigator.locks.request(shelfKey,run):run();
    }
    if(!viewer)throw new Error('重新登录后可读取账号存档，仍可导出当前造型。');
    const native=window.syncstageDesktop?.cinemaAccount;
    if(!native||!available)throw new Error('此服务尚未支持存档同步，仍可导入和导出文件。');
    const base=latest.current;
    const guarded=!!(session.epoch||base?.epoch);
    const reply=await native({action:'wardrobe',origin,viewer,guarded,epoch:base?.epoch,
      ...(change??{op:'list',since:base?.version})});
    if(reply.status===409)throw new ArchiveConflict();
    if(reply.signedOut){
      if(alive.current){select();void session.reload()}
      throw new Error('登录已失效，请重新登录。');
    }
    if(reply.offline)throw new Error(change?'连接中断，保存结果未知。请先刷新核对，预览仍可导出。':'账号服务暂时离线，请恢复连接后刷新核对。');
    if(reply.error)throw new Error(reply.error);
    const next=shelf(reply.wardrobe,base);
    if(guarded&&(!next.epoch||!next.profileRevision))throw new Error('服务版本已变化，请重新登录后核对存档。');
    if(change&&next.epoch!==base?.epoch)throw new ArchiveConflict();
    return next;
  }
  function accept(next:Shelf){
    if(!alive.current)return;
    latest.current=next;show(next);setConnection('');
  }
  async function sync(change?:Change,quiet=false){
    if(lock.current)return;
    lock.current=true;
    setBusy(true);
    if(!quiet){warn('');tell('')}
    try{
      const next=await query(change);
      if(!alive.current)return;
      if(change){
        const result=next.rows.find(r=>r.slot===change.slot);
        if(!result||result.revision!==change.revision+1||change.op==='save'&&
          (result.label!==change.label||!result.avatar||JSON.stringify(snapshot(result.avatar))!==JSON.stringify(snapshot(change.avatar)))||
          change.op==='delete'&&result.avatar!==null)throw new Error('保存结果与提交不一致，请刷新核对。');
        accept(next);
        select(result.avatar?{avatar:result.avatar,label:result.label!,row:result,epoch:next.epoch}:undefined);
        tell(change.op==='delete'?'存档已删除，当前穿着不变。':remote?'已保存到账号，其他设备可刷新查看。':'已保存到本机。');
      }else{accept(next);if(!quiet)tell(remote?'已读取账号存档。':'已读取本机存档。')}
    }catch(e){
      if(!alive.current)return;
      // A reply may have been lost after commit. Never replay without a
      // fresh list. Preserve the selected preview for exporting or copying.
      latest.current=undefined;
      if(change)edit(undefined);
      if(e instanceof ArchiveConflict){
        try{accept(await query())}catch{show(undefined);setConnection('刷新失败，请恢复连接后重试。')}
      }else show(undefined);
      const reason=e instanceof Error&&(remote||e instanceof ArchiveConflict)?e.message:
        '无法读写本机存档，请检查可用空间。仍可导出文件。';
      if(alive.current)(change?warn:setConnection)(reason);
    }finally{lock.current=false;if(alive.current)setBusy(false)}
  }
  useEffect(()=>{
    alive.current=true;void sync(undefined,true);
    const refresh=()=>{if(document.visibilityState==='visible')void sync(undefined,true)};
    const storage=(e:StorageEvent)=>{if(e.key===shelfKey||e.key===null)refresh()};
    const timer=remote&&available?window.setInterval(refresh,30000):undefined;
    if(remote){window.addEventListener('online',refresh);window.addEventListener('focus',refresh)}
    else window.addEventListener('storage',storage);
    return ()=>{
      alive.current=false;clearInterval(timer);
      window.removeEventListener('online',refresh);window.removeEventListener('focus',refresh);
      window.removeEventListener('storage',storage);
    };
  },[origin,viewer,cached,available,session.epoch]);
  async function submit(){
    if(!mode||busy)return;
    if(mode==='reload'){
      if(session.inRoom||paintPending||session.busy)return;
      edit(undefined);
      if(!await session.reload())warn('资料载入失败，请在账号中心核对。');
      else{select();tell('已载入账号最新资料。')}
      return;
    }
    const target=mode==='save'?free:row;
    if(!writable||!target||mode!=='save'&&outdated)return;
    const {slot,revision}=target;
    try{
      await sync(mode==='delete'?{op:'delete',slot,revision}:
        {op:'save',slot,revision,label:labelFor(name),avatar:snapshot(mode==='replace'?avatar:source)});
    }catch(e){warn((e as Error).message)}
  }
  async function open(input:File){
    setReading(true);warn('');tell('');
    try{
      if(input.size>maxFile)throw new Error('请选择不超过 12 KiB 的造型 JSON 文件。');
      const value=importLook(await input.text());
      if(alive.current)select({avatar:value,label:'导入预览'});
    }catch(e){if(alive.current)warn((e as Error).message||'无法读取此文件。')}
    finally{if(alive.current)setReading(false)}
  }
  async function download(){
    warn('');tell('');
    try{const msg=await downloadLook(snapshot(source));if(alive.current)tell(msg)}
    catch(e){if((e as Error).name!=='AbortError')warn('无法保存造型文件，请检查目录权限或更换保存位置。')}
  }
  function status(){
    if(paintPending)return '彩绘尚有草稿。请先返回涂鸦应用或放弃，再切换造型。';
    if(outdated&&error)return '';
    if(outdated)return '所选存档已更新或删除。预览保留原版，重新选择可看最新版。';
    if(chosen)return '仅预览。应用后替换便装、五官和已应用的彩绘，保留当前主队。';
    return '保存便装、五官和已应用的彩绘。文件不含昵称、账号或主队。';
  }
  return <section className="wardrobe" aria-label="造型存档">
    <div className="wa-head">
      <span>{remote?<Cloud/>:<HardDrive/>}{remote?'账号存档':'本机存档'}<small>{data?rows.length+' / '+capacity:'—'}</small></span>
      <button type="button" onClick={()=>void sync()} disabled={busy} aria-label="刷新存档"><RefreshCw/>刷新</button>
    </div>
    <div className="av-studio">
      <div className="wa-preview">
        <AvatarPreview avatar={{...source,badgeText:''}} identity={identity} portrait/>
        <div className="wa-title"><strong>{chosen?.label??'当前造型'}</strong>
          {chosen&&<button type="button" disabled={busy} onClick={()=>select()}><X/>回到当前</button>}</div>
        <div className="wa-line">
          <button type="button" disabled={busy||!!mode} onClick={()=>file.current?.click()}><Upload/>导入</button>
          <button type="button" disabled={busy||!!mode} onClick={()=>void download()}><Download/>导出</button>
          <input ref={file} hidden type="file" accept=".json,application/json" aria-label="选择造型文件"
            onChange={e=>{const first=e.target.files?.[0];e.target.value='';if(first)void open(first)}}/>
        </div>
      </div>
      <div className="wa-library">
        {mode?<form onSubmit={e=>{e.preventDefault();void submit()}}>
          <strong>{captions[mode]}</strong>
          {mode==='reload'?<p>这会载入账号最新资料，包括昵称、主队和造型。请先另存需要保留的本机修改。</p>:
            mode==='delete'?<p>删除「{row?.label}」后无法撤销。{remote?'同一账号的其他设备也将同步删除。':''}</p>:<>
            {mode==='replace'&&<p>将用当前穿着的便装替换「{row?.label}」，原存档无法恢复。</p>}
            <input type="text" autoFocus maxLength={24} aria-label="存档名称" value={name} placeholder="给造型起个名字"
              onChange={e=>rename(e.target.value)} disabled={busy}/>
          </>}
          <div className="wa-line">
            <button type="button" disabled={busy} onClick={()=>{edit(undefined);warn('')}}>取消</button>
            <button type="submit" className={mode==='delete'?'wa-danger':'wa-main'} disabled={busy||
              (mode==='reload'?session.busy||paintPending||session.inRoom:!writable||(mode==='save'?!free:outdated))}>
              {mode==='delete'?'确认删除':mode==='replace'?'确认覆盖':mode==='reload'?'确认载入':'保存'}</button>
          </div>
        </form>:<>
          <div className="wa-line">
            {chosen&&<button type="button" className="wa-main" disabled={busy||paintPending||session.busy} onClick={()=>{
              onAvatar(restoreLook(chosen.avatar));select();tell('已应用造型，主队保持不变。');
            }}><Check/>应用造型</button>}
            <button type="button" className={!chosen?'wa-main':''} onClick={()=>begin('save')} disabled={!free||busy}>
              {row?<Copy/>:<Plus/>}{row?'复制存档':chosen?'另存为新造型':'保存当前造型'}</button>
          </div>
          {row&&!outdated&&<div className="wa-line wa-edit">
            <button type="button" onClick={()=>begin('rename')} disabled={busy}>重命名</button>
            <button type="button" onClick={()=>begin('replace')} disabled={busy}>用当前覆盖</button>
            <button type="button" onClick={()=>begin('delete')} disabled={busy}><Trash2/>删除</button>
          </div>}
        </>}
        <p>{status()}</p>
        {connection&&<p role="alert">{connection}</p>}
        {writable&&!free&&<p>存档已满，请先导出备份，再覆盖或删除可用存档。</p>}
        {(latestProfile||session.blocked)&&<div className="wa-attention">
          <p>{restored?'服务已重启，请核对最新账号资料。':latestProfile?'其他设备更新了账号资料。':'当前造型尚未完整同步。'}{session.dirty?'本机有未同步的修改，建议先另存。':''}
          {session.inRoom?'请回大厅后再载入。':''}</p>
          {!session.inRoom&&!mode&&<button type="button" onClick={()=>begin('reload')} disabled={session.busy||busy||paintPending}>载入最新资料</button>}
        </div>}
        {error?<p role="alert">{error}</p>:<p role="status">{busy?'正在读取或保存造型…':notice}</p>}
        {!rows.length&&data?<div className="wa-empty">
          <FolderOpen/><strong>还没有存档</strong><p>{remote?'保存后可在同一账号的其他设备查看。':'游客存档只保存在这台设备，可导出文件带走。'}</p>
        </div>:<div className="wa-grid">{rows.map(r=>{
          if(!r.avatar)return <button type="button" key={r.slot} className="wa-locked" disabled>
            <LockKeyhole size={17}/><span><strong>存档 {r.slot} · 已保护</strong>
              <small>{r.locked==='unsupported'?'需更新客户端':'内容异常'}</small></span>
          </button>;
          const a=r.avatar;
          return <button type="button" key={r.slot} data-slot={r.slot} title={r.label!}
            disabled={!!mode||busy} aria-pressed={r.slot===row?.slot&&!outdated} onClick={()=>select({row:r,avatar:a,label:r.label!,epoch:data?.epoch})}>
            <Face {...portrait(a)} jacket={a.jacketColor} accent={a.glowstickColor} art={a.art} doodle={a.doodle}/>
            <span><strong>{r.label}</strong><small>{date.format(r.updated)}</small></span>
          </button>;
        })}</div>}
      </div>
    </div>
  </section>;
}
