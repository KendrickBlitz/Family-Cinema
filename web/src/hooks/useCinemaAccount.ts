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
  const userRef=useRef<Account|undefined>(user);
  userRef.current=user;
  const queueRef=useRef<Promise<unknown>>(Promise.resolve());
  const pendingCount=useRef(0);
  const started=useRef(false);
  const draft={avatar,teamId:team?.id??null,nickname:user?.profile.nickname||''};
  const dirty=!!user&&!sameAppearance(user.profile,draft);

  function clear(){
    if(userRef.current)apply();
    userRef.current=undefined;
    setRecovery('');setNoticeFailed(false);setUser(undefined);setOffline(false);setBlocked(false);
  }
  function run(action:Action, params:Record<string,unknown>={}, auto=false):Promise<boolean> {
    if(!native)return Promise.resolve(false);
    if(auto&&pendingCount.current>0)return Promise.resolve(false);
    pendingCount.current++;
    const task=queueRef.current.then(async()=>{
      const currentUser=userRef.current;
      setBusy(true);setError('');setSessionError(false);
      try {
        const nextParams={...params};
        if(action==='profile'&&currentUser&&typeof nextParams.revision==='number'&&nextParams.revision<currentUser.revision){
          nextParams.revision=currentUser.revision;
        }
        const useKey=!!currentUser?.passkeys?.length&&['password','link','changeEmail','recoveryKey'].includes(action);
        setVerifying(useKey||action.startsWith('key'));
        const r=await native({...nextParams,action,origin,useKey});
        if(r.signedOut) {
          clear();
          if(currentUser)setError('登录状态已失效，请重新登录。');
          return !currentUser;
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
          userRef.current=next;
          setUser(next);setBlocked(false);
        }else if(action==='profile'){
          userRef.current=next;
          setUser(next);setBlocked(false);
        }else{
          // Changes to sessions and linked devices must not implicitly accept a newer profile revision.
          setUser(prev=>{
            const merged=prev?{...next,profile:prev.profile,revision:prev.revision}:next;
            userRef.current=merged;
            return merged;
          });
        }
        setOffline(false);
        return true;
      }catch(e){
        if(action==='me'||action==='resume'||action==='logout'){
          setSessionError(true);
          if(!currentUser)setOffline(true);
        }
        if(action==='profile')setBlocked(true);
        setError(e instanceof Error?e.message:'账号服务暂时不可用');
        return false;
      }finally{
        pendingCount.current=Math.max(0,pendingCount.current-1);
        setBusy(pendingCount.current>0);setVerifying(false);
      }
    });
    queueRef.current=task.catch(()=>{});
    return task;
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
    const timer=setTimeout(()=>void run('profile',{...draft,revision:user.revision},true),1100);
    return ()=>clearTimeout(timer);
  },[dirty,busy,blocked,user,avatar,team]);
  const cancel=()=>native?.({action:'keyCancel',origin}).catch(()=>{});
  return {sessionError,verifying,cancel,available:!!native,user,busy,error,policy,offline,dirty,blocked,run,draft,recovery,noticeFailed,ackRecovery:()=>setRecovery(''),
    resetError:()=>{if(!blocked&&!offline)setError('')}};
}
