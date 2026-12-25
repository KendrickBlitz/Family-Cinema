import React from 'react';
import {createRoot} from 'react-dom/client';
import {useDesktopUpdates} from '../src/hooks/useDesktopUpdates';
import {UpdateCountdown, UpdateModal} from '../src/components/UpdateModal';

// Disposable browser profile. Run the real effects and dialogs with a fake native
// bridge and a controlled foreground clock, without touching an installed player.
export async function verifyUpdates() {
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const settle = () => new Promise(resolve => setTimeout(resolve, 35));
  const target = { ok:true, available:true, latestVersion:'99.0.0', minSupportedVersion:'5.3.0',
    currentVersion:'5.3.0', automatic:true, packageId:'a'.repeat(64), downloadSize:1_000_000,
    packageKind:'patch', notes:'离线模拟'.repeat(180) };
  const originalTimeout = window.setTimeout;
  let now=0, focus=true, nextId=0, initial, periodic, countdown, state, root, count=0;
  window.setTimeout = (fn,ms,...args) => {
    if(ms===5000) { initial=fn; return -1; }
    return originalTimeout(fn,ms,...args);
  };
  window.setInterval = (fn,ms) => {
    const id=++nextId;
    if(ms===1000) countdown={fn,id};
    else periodic=fn;
    return id;
  };
  window.clearInterval = id=>{ if(id===countdown?.id) countdown=null; };
  performance.now=()=>now;
  Date.now=()=>now;
  document.hasFocus=()=>focus;
  const tick=async (seconds=30)=>{
    for(let i=0;i<seconds;i++){now+=1000;countdown?.fn();}
    await settle();
  };
  const noop=()=>{};
  function Harness({room,entering,editing}) {
    state=useDesktopUpdates(room,entering,editing,noop);
    return <>
      {state.seconds!==null && <UpdateCountdown seconds={state.seconds} later={state.later}/>}
      {state.show && state.update && <UpdateModal transfer={state} update={state.update} onClose={state.later}/>}
    </>;
  }
  const container=document.body.appendChild(document.createElement('div'));
  async function render(props={}) {
    root.render(<Harness {...props}/>);
    await settle();
  }
  async function setup(options={},props={}) {
    root?.unmount();
    root=createRoot(container);
    const calls={checks:0,prepared:[],installed:[]};
    const version=options.release??target;
    window.syncstageDesktop={
      async checkForUpdate(){calls.checks++; return version;},
      async prepareUpdate(...args) {
        calls.prepared.push(args);
        if(options.fail) throw Error('offline');
        if(options.download) await options.download;
        return {ok:true,version:args[0],automatic:!options.attempted,reused:options.cached};
      },
      async installPreparedUpdate(...args){calls.installed.push(args);return {ok:true};}
    };
    await render(props);
    state.button.onLobbyState(options.lobby??'idle');
    await settle();
    initial();
    await settle();
    count++;
    return calls;
  }
  const mandatory={...target,forceUpdate:true,minSupportedVersion:'99.0.0'};
  let calls=await setup({release:{ok:false,error:'offline'}});
  check(state.button.checkFailed && !state.show && state.button.canEnter(),'silent offline check lost retry');
  window.syncstageDesktop.checkForUpdate=async()=>{calls.checks++;return target};
  window.dispatchEvent(new Event('online'));
  window.dispatchEvent(new Event('focus'));
  // Checking and preparing are separate React commits.
  for(let i=0;i<10 && state.phase!=='ready';i++)await settle();
  check(calls.checks===2 && !state.button.checkFailed && state.button.version==='99.0.0' &&
    state.phase==='ready' && !state.show,'reconnect did not surface prepared update');
  window.dispatchEvent(new Event('focus'));
  await settle();
  check(calls.checks===2,'focus caused duplicate update check');
  await render({room:true});
  now+=16*60_000;
  window.dispatchEvent(new Event('focus'));
  await settle();
  check(calls.checks===2,'focus in theater caused lobby refresh');
  await render();
  check(calls.checks===3 && !state.show,'stale lobby did not refresh on return');

  calls=await setup({release:mandatory},{room:true});
  check(!state.show && !calls.prepared.length,'prompt or download inside theater');
  await render({entering:true});
  check(!calls.prepared.length,'entry interrupted');
  await render();
  check(state.phase==='ready' && calls.prepared[0][2]===true,'deferred preparation');
  check(!state.button.canEnter(),'mandatory version allowed room');
  await settle();
  check(document.querySelector('dialog[open]') &&
    document.body.textContent.includes('离线功能'),'missing offline escape');
  state.later();
  await tick();
  check(!state.show && !calls.installed.length && !state.button.canEnter(),'postpone bypassed floor');

  calls=await setup({});
  await tick();
  check(calls.prepared.length===1 && !calls.installed.length && !countdown && state.button.canEnter(),'fresh optional restart');
  await render({room:true});
  await render();
  await tick(11);
  check(state.seconds===15,'return-to-lobby countdown');
  document.querySelector('[data-update-countdown] button').click();
  await settle();
  await tick();
  check(!calls.installed.length && !countdown,'postpone failed');

  calls=await setup({cached:true});
  await tick(12);
  check(state.seconds===14,'cache countdown');
  focus=false;
  await tick();
  check(state.seconds===null && !calls.installed.length,'background install');
  focus=true;
  await render({editing:true});
  await tick();
  check(!calls.installed.length,'settings interrupted');
  await render();
  await tick(25);
  now+=20000;
  await tick(1);
  check(!calls.installed.length,'sleep resumed straight into install');
  await tick(26);
  check(calls.installed.length===1 && calls.installed[0].join(',')==='99.0.0,true,true' &&
    !state.button.canEnter(),'automatic commit');

  calls=await setup({lobby:'hosting',release:mandatory});
  await tick();
  check(!calls.prepared.length && !calls.installed.length,'local host interrupted');
  state.button.onLobbyState('connecting');
  await settle();
  check(!calls.prepared.length,'connection interrupted');
  state.button.onLobbyState('idle');
  await settle();
  document.dispatchEvent(new Event('input'));
  await settle();
  await tick();
  check(!calls.installed.length,'form draft lost');

  const pending=Promise.withResolvers();
  calls=await setup({download:pending.promise});
  await render({room:true});
  pending.resolve();
  await settle();
  await tick();
  check(state.phase==='ready' && !state.show && !calls.installed.length,'download completion interrupted viewing');

  calls=await setup({release:{...target,automatic:false}});
  check(!calls.prepared.length,'legacy manifest downloaded automatically');
  await state.start(state.update);
  await settle();
  await state.start(state.update,false);
  check(calls.installed[0].join(',')==='99.0.0,false,false','manual exit install');

  calls=await setup({cached:true,attempted:true});
  await tick();
  check(!calls.installed.length && state.phase==='ready','rollback loop');

  const retry={fail:true};
  calls=await setup(retry);
  await tick();
  check(calls.prepared.length===1 && state.error==='offline' && state.button.canEnter(),'automatic retry loop');
  retry.fail=false;
  state.button.onClick();
  await settle();
  await state.start(state.update);
  await settle();
  check(state.phase==='ready','manual retry failed');

  calls=await setup({cached:true});
  window.syncstageDesktop.checkForUpdate=async()=>({...target,available:false});
  periodic();
  await settle();
  await tick();
  check(!calls.installed.length && !state.update && !countdown,'withdrawal still installs');
  calls=await setup({release:mandatory});
  state.button.canEnter();
  await settle();
  window.syncstageDesktop.checkForUpdate=async()=>({...target,available:false});
  const recheck=[...document.querySelectorAll('button')].find(el=>el.textContent==='重新检查');
  recheck.click();
  await settle();
  check(!state.show && state.button.canEnter() && !state.update,'manual withdrawal refresh');

  calls=await setup({release:{...target,available:false}},{room:true});
  state.button.onClick();
  await settle();
  check(calls.checks===2 && state.button.status==='已是最新版本' && !state.show,'manual check in theater');
  calls=await setup({release:{...target,available:false,notice:'已暂停'}},{room:true});
  state.button.onClick();
  await settle();
  check(state.button.status==='已暂停'&&!state.show,'pause not shown on manual check');
  calls=await setup({cached:true});
  const reports=[];
  window.syncstageDesktop.reportUpdate=async(...args)=>reports.push(args);
  window.syncstageDesktop.installPreparedUpdate=async()=>{throw Error('offline')};
  await state.start(state.update);
  await settle();
  check(!reports.length,'reporting must be opt-in');
  localStorage.setItem('syncstage.updateReports','yes');
  await state.start(state.update);
  await settle();
  window.syncstageDesktop.installPreparedUpdate=async()=>{throw Error('此渠道已暂停更新')};
  await state.start(state.update);
  await settle();
  check(!state.update&&!countdown&&state.button.canEnter()&&!reports.length,'pause after preparation');
  localStorage.removeItem('syncstage.updateReports');
  calls=await setup({cached:true});
  window.syncstageDesktop.profileUpgrade=async()=>null;
  localStorage.setItem('syncstage_look_sensitivity','112');
  localStorage.setItem('token','exclude');
  await state.start(state.update,true,false,true);
  await settle();
  check(calls.prepared.length===2 && calls.prepared[1][3]===true && !calls.installed.length,'fresh download bypass');
  await state.start(state.update);
  check(calls.installed[0][3].syncstage_look_sensitivity==='112' && !('token' in calls.installed[0][3]),'install checkpoint');

  calls=await setup({cached:true});
  window.syncstageDesktop.profileUpgrade=async()=>null;
  localStorage.setItem('syncstage_local_schema','99');
  await tick();
  check(!calls.installed.length && state.error && state.phase==='idle','future storage caused restart');
  root.unmount();
  return {scenarios:count};
}
