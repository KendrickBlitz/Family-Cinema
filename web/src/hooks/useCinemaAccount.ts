import {useEffect, useRef, useState} from 'react';
import type {FanAvatar} from '../types';
import type {FavoriteTeam} from '../utils/favoriteTeams';

export interface Profile {
  nickname:string;
  teamId:string|null;
  avatar:FanAvatar;
}
interface Account {
  id:string;handle:string;profile:Profile;revision:number;current:string;
  passkeys?:{id:string;label:string;created:number;used:number|null}[];
  email?:string;hasRecovery?:boolean;hasPassword?:boolean;mailEnabled?:boolean;
  sessions:{trusted?:number;id:string;label:string;created:number;seen:number;expires:number}[];
  links:{id:string;active:number;linked:number}[];
}
type Action='keyAdd'|'keyDelete'|'keyRename'|'keyLogin'|'keyCancel'|'resume'|'sendCode'|'emailLogin'|'changeEmail'|'recoverEmail'|'recoveryKey'|'policy'|'login'|'me'|'profile'|'dismiss'|'logout'|'password'|'link'|'unlink'|'forget';
export interface AccountReply {
  passkeys?:boolean;mailEnabled?:boolean;recovery?:string;noticeFailed?:boolean;
  account?:Account;status?:number;error?:string;signedOut?:boolean;registration?:'closed'|'invite';authorized?:boolean;
}
export type AccountRequest={action:Action;origin:string}&Record<string,unknown>;
export type AccountModel=ReturnType<typeof useCinemaAccount>;

function sameAppearance(a:Profile,b:Profile) {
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
  const inFlight=useRef(false);
  const started=useRef(false);
  const draft={avatar,teamId:team?.id??null,nickname:user?.profile.nickname||''};
  const dirty=!!user&&!sameAppearance(user.profile,draft);

  function clear(){
    if(user)apply();
    setRecovery('');setNoticeFailed(false);setUser(undefined);setOffline(false);setBlocked(false);
  }
  async function run(action:Action, params:Record<string,unknown>={}) {
    if(!native||inFlight.current)return false;
    inFlight.current=true;setBusy(true);setError('');setSessionError(false);
    try {
      const useKey=!!user?.passkeys?.length&&['password','link','changeEmail','recoveryKey'].includes(action);
      setVerifying(useKey||action.startsWith('key'));
      const r=await native({...params,action,origin,useKey});
      if(r.signedOut) {
        clear();
        if(user)setError('登录状态已失效，请重新登录。');
        return !user;
      }
      if(r.error)throw new Error(r.error);
      if(action==='sendCode')return true;
      if(action==='policy'){setPolicy(r);return true}
      if(action==='logout'||action==='forget'){clear();return true}
      const next=r.account;
      if(!next)throw new Error('未收到完整个人资料');
      if(r.recovery)setRecovery(r.recovery);
      if(r.noticeFailed!=null)setNoticeFailed(!!r.noticeFailed);
      if(['resume','me','login','keyLogin','emailLogin','recoverEmail'].includes(action)){
        apply(next.profile);
        setUser(next);setBlocked(false);
      }else if(action==='profile'){
        setUser(next);setBlocked(false);
      }else{
        // Changes to sessions and linked devices must not implicitly accept a newer profile revision.
        setUser(prev=>prev?{...next,profile:prev.profile,revision:prev.revision}:next);
      }
      setOffline(false);
      return true;
    }catch(e){
      if(action==='me'||action==='resume'||action==='logout'){
        setSessionError(true);
        if(!user)setOffline(true);
      }
      if(action==='profile')setBlocked(true);
      setError(e instanceof Error?e.message:'账号服务暂时不可用');
      return false;
    }finally{
      inFlight.current=false;setBusy(false);setVerifying(false);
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
  // No polling. Merge a burst of face/accessory edits into one optimistic update.
  useEffect(()=>{
    if(!dirty||busy||blocked||!user)return;
    const timer=setTimeout(()=>void run('profile',{...draft,revision:user.revision}),1100);
    return ()=>clearTimeout(timer);
  },[dirty,busy,blocked,user,avatar,team]);
  const cancel=()=>native?.({action:'keyCancel',origin}).catch(()=>{});
  return {sessionError,verifying,cancel,available:!!native,user,busy,error,policy,offline,dirty,blocked,run,draft,recovery,noticeFailed,ackRecovery:()=>setRecovery(''),
    resetError:()=>{if(!blocked&&!offline)setError('')}};
}
