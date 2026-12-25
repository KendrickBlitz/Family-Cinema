import {needsModernProfile,profileAvatar} from '../utils/avatarPreferences';
import {useEffect, useRef, useState} from 'react';
import {AccountActions} from '../utils/accountActions';
import type {FanAvatar} from '../types';
import {findFavoriteTeam,type FavoriteTeam} from '../utils/favoriteTeams';

export interface Profile {
  signature?:string;
  privacy?:{requests:'anyone'|'none';invites:'friends'|'anyone'|'none';presence:'friends'|'none'};
  nickname:string;
  teamId:string|null;
  avatar:FanAvatar;
}
interface Account {
  wardrobeVersion?:number;
  appearanceEpoch?:string;
  friendsEnabled?:boolean;
  friendActivity?:boolean;
  privateChat?:number;
  logins?:{sid:string;at:number;method:string;label:string;trusted:number;unfamiliar:number}[];
  id:string;handle:string;profile:Profile;revision:number;current:string;
  passkeys?:{id:string;label:string;created:number;used:number|null}[];
  email?:string;hasRecovery?:boolean;hasPassword?:boolean;mailEnabled?:boolean;
  sessions:{trusted?:number;id:string;label:string;created:number;seen:number;expires:number}[];
  links:{id:string;active:number;linked:number;expires?:number|null;revoked?:number|null;source?:'code'|'migration'|'combined'|'admin'}[];
}
type Action='keyAdd'|'keyDelete'|'keyRename'|'keyLogin'|'keyCancel'|'resume'|'sendCode'|'emailLogin'|'changeEmail'|'recoverEmail'|'recoveryKey'|'policy'|'login'|'me'|'profile'|'dismiss'|'dismissOthers'|'logout'|'password'|'link'|'unlink'|'forget';
export interface AccountReply {
  wardrobe?:unknown;
  offline?:boolean;offlineProfile?:Profile;expired?:boolean;
  ticket?:{expires:number;hostDays:number|null}|null;
  passkeys?:boolean;mailEnabled?:boolean;recovery?:string;noticeFailed?:boolean;
  account?:Account;status?:number;error?:string;signedOut?:boolean;registration?:'closed'|'invite';authorized?:boolean;
}
export type AccountRequest={action:Action|'wardrobe';origin:string}&Record<string,unknown>;
export type AccountModel=ReturnType<typeof useCinemaAccount>;

type Appearance=Pick<Profile,'avatar'|'teamId'>;
function sameAppearance(a:Appearance,b:Appearance) {
  return a.teamId===b.teamId && [...new Set([...Object.keys(a.avatar),...Object.keys(b.avatar)])]
    .every(k=>a.avatar[k as keyof FanAvatar]===b.avatar[k as keyof FanAvatar]);
}

// Only the selected appearance lives in React. A signed-in person never changes the guest defaults.
export function useCinemaAccount(origin:string,avatar:FanAvatar,team:FavoriteTeam|undefined,apply:(profile?:Profile)=>void) {
  const native=window.syncstageDesktop?.cinemaAccount;
  const [user,setUser]=useState<Account>();
  const [sessionError,setSessionError]=useState(false);
  const [verifying,setVerifying]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [recovery,setRecovery]=useState('');
  const [noticeFailed,setNoticeFailed]=useState(false);
  const [policy,setPolicy]=useState<AccountReply>();
  const [blocked,setBlocked]=useState(false);
  const [offline,setOffline]=useState(false);
  const [actions]=useState(()=>new AccountActions());
  const live=useRef<Account>();
  const generation=useRef(0);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false}},[]);
  function commit(next?:Account){
    if(live.current?.id!==next?.id)generation.current++;
    live.current=next;
    setUser(next);
  }
  const started=useRef(false);
  const [cached,setCached]=useState<Profile>();
  const [failures,setFailures]=useState(0);
  const rotateAfter=useRef(0);
  const [expired,setExpired]=useState(false);
  const storedTeam=user?.profile.teamId;
  // A client without a newer team's badge must not clear that selection on login.
  const unknownTeam=storedTeam&&!findFavoriteTeam(storedTeam)?storedTeam:null;
  const draft={avatar,teamId:team?.id??unknownTeam,nickname:user?.profile.nickname||''};
  const dirty=!!user&&!sameAppearance(user.profile,draft);

  function clear(){
    if(live.current||cached)apply();
    setCached(undefined);setFailures(0);setExpired(false);
    setRecovery('');setNoticeFailed(false);commit();setOffline(false);setBlocked(false);
  }
  function run(action:Action, params:Record<string,unknown>={},background=false,autoSave=false) {
    if(!native)return Promise.resolve(false);
    const expected=generation.current;
    const current=()=>mounted.current&&generation.current===expected;
    const result=actions.enqueue(action,background||autoSave,current,async()=>{
      const user=live.current;
      return execute(user,action,params,background,current);
    });
    setBusy(actions.busy);
    return result.finally(()=>{if(mounted.current)setBusy(actions.busy)});
  }
  async function execute(user:Account|undefined,action:Action,params:Record<string,unknown>,background:boolean,current:()=>boolean){
    if(!native)return false;
    if(!background){setError('');setSessionError(false)}
    try {
      const useKey=!!user?.passkeys?.length&&['password','link','changeEmail','recoveryKey'].includes(action);
      setVerifying(useKey||action.startsWith('key'));
      // Keep the version inside avatar so existing native bridges forward it.
      const submitted=action==='profile'?{avatar:params.avatar as FanAvatar,teamId:params.teamId as string|null}:undefined;
      if(submitted&&!submitted.avatar)throw new Error('缺少人物造型，请重新载入资料。');
      if(submitted&&user?.wardrobeVersion!==1&&needsModernProfile(submitted.avatar,submitted.teamId)){
        throw new Error('此服务无法确认完整保存新造型，已暂停写入。请先导出造型，待服务更新后再同步。');
      }
      const payload=submitted?{...params,avatar:profileAvatar(submitted.avatar),
        guarded:!!user?.appearanceEpoch,epoch:user?.appearanceEpoch,viewer:user?.id}:params;
      const r=await native({...payload,action,origin,useKey});
      if(!current())return false;
      if(r.offline){
        if(action==='profile')setBlocked(true);
        if(!user&&r.offlineProfile&&!cached){setCached(r.offlineProfile);apply(r.offlineProfile)}
        if(user||action==='resume'){
          setOffline(true);setFailures(n=>Math.min(6,n+1));
        }
        if(!background&&action!=='resume')setError('网络中断，请恢复连接后核对操作结果。');
        return false;
      }
      if(r.signedOut) {
        clear();
        setExpired(!!r.expired||!!user);
        if(user||r.expired)setError('登录状态已失效，请重新登录。');
        return !user;
      }
      if(r.error)throw new Error(r.error);
      if(action==='sendCode')return true;
      if(action==='policy'){setPolicy(r);return true}
      if(action==='logout'||action==='forget'){clear();return true}
      const next=r.account;
      if(!next)throw new Error('未收到完整个人资料');
      if(action==='resume'||!user)rotateAfter.current=Date.now()+12*3600000;
      setCached(undefined);setExpired(false);setFailures(0);
      if(r.recovery)setRecovery(r.recovery);
      if(r.noticeFailed!=null)setNoticeFailed(!!r.noticeFailed);
      if(background&&user&&next.id===user.id){
        commit({...next,profile:user.profile,revision:user.revision,appearanceEpoch:user.appearanceEpoch});
      }else if(['resume','me','login','keyLogin','emailLogin','recoverEmail'].includes(action)){
        apply(next.profile);
        commit(next);setBlocked(false);
      }else if(submitted){
        commit(next);
        // Compare against the submitted snapshot, never edits made in flight.
        // Older coordinators may accept a write while dropping newer fields.
        if(!sameAppearance(next.profile,submitted)){
          setBlocked(true);
          setError('服务器未完整保存造型。未同步的修改只在本次登录期间保留，请在服务更新后重新保存。');
          return false;
        }
        setBlocked(false);
      }else{
        // Unrelated account changes must not accept a conflicting remote profile.
        commit(user?{...next,profile:user.profile,revision:user.revision,appearanceEpoch:user.appearanceEpoch}:next);
      }
      setOffline(false);
      return true;
    }catch(e){
      if(!current())return false;
      if(action==='me'||action==='resume'||action==='logout'){
        setSessionError(true);
        if(!user&&action==='resume')setOffline(false);
      }
      if(action==='profile')setBlocked(true);
      setError(e instanceof Error?e.message:'账号服务暂时不可用');
      return false;
    }finally{
      setVerifying(false);
    }
  }
  useEffect(()=>{
    if(!started.current&&native){
      started.current=true;
      void run('resume');
      // Policy contains no credentials. Entry as a guest need not wait on a network request.
      void native({action:'policy',origin}).then(r=>{if(!r.error)setPolicy(r)}).catch(()=>{});
    }
  },[native]);
  // Never retry writes. Only probe the session after an ambiguous network failure.
  const reconnect=()=>run(!user||Date.now()>=rotateAfter.current?'resume':'me',{},true);
  useEffect(()=>{
    if(!native||busy||recovery||(!user&&!offline))return;
    const retry=()=>{if(navigator.onLine!==false)void reconnect()};
    const delay=offline?Math.min(60000,1500*2**Math.max(0,failures-1)):300000;
    const timer=setTimeout(retry,delay);
    window.addEventListener('online',retry);
    return ()=>{clearTimeout(timer);window.removeEventListener('online',retry)};
  },[native,user,busy,recovery,offline,failures]);
  useEffect(()=>{
    if(!native||policy)return;
    const refresh=()=>{void native({action:'policy',origin}).then(r=>{if(!r.error)setPolicy(r)}).catch(()=>{})};
    const timer=setInterval(refresh,60000);
    window.addEventListener('online',refresh);
    return ()=>{clearInterval(timer);window.removeEventListener('online',refresh)};
  },[native,policy,origin]);
  // Merge a burst of face/accessory edits into one optimistic update.
  useEffect(()=>{
    if(!dirty||busy||blocked||offline||!user)return;
    const timer=setTimeout(()=>void run('profile',{...draft,revision:user.revision},false,true),1100);
    return ()=>clearTimeout(timer);
  },[dirty,busy,blocked,offline,user,avatar,team]);
  const inspectInvite=(invitation:string)=>native?.({action:'policy',origin,invitation});
  const cancel=()=>native?.({action:'keyCancel',origin}).catch(()=>{});
  return {origin,reconnect,cached,expired,sessionError,verifying,inspectInvite,cancel,available:!!native,user,busy,error,policy,offline,dirty,blocked,run,draft,recovery,noticeFailed,ackRecovery:()=>setRecovery(''),
    resetError:()=>{if(!blocked&&!offline)setError('')}};
}
