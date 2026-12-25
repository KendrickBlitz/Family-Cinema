import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import {checkpoint} from '../utils/profileUpgrade';

type Phase = 'idle' | 'downloading' | 'ready' | 'installing';
export type LobbyUpdateState = 'unknown' | 'connecting' | 'hosting' | 'idle';

function sameRelease(a: DesktopUpdateInfo | null, b: DesktopUpdateInfo) {
  return a?.latestVersion === b.latestVersion && a.packageId === b.packageId &&
    a.minSupportedVersion === b.minSupportedVersion && a.automatic === b.automatic;
}

function report(version:string|undefined,result:'ok'|'failed'){
  try{
    if(version&&localStorage.getItem('syncstage.updateReports')==='yes'){
      void window.syncstageDesktop?.reportUpdate?.(version,result).catch(()=>{});
    }
  }catch{/* Optional reporting must never block startup or recovery. */}
}

function quietWindow() {
  return document.visibilityState === 'visible' && document.hasFocus() &&
    !document.querySelector('dialog[open], [role="dialog"], details[open], [aria-expanded="true"], input:focus, textarea:focus, select:focus, [contenteditable]:focus');
}

// Running only in an eligible lobby. Count visible ticks, never catch up after sleep.
function watchIdleLobby(tick: (seconds: number | null) => void, install: () => void) {
  let elapsed = 0;
  let last = performance.now();
  function reset(event?: Event) {
    if (elapsed > 10 && event?.type === 'pointermove') return;
    if (event?.target instanceof Element && event.target.closest('[data-update-countdown]')) return;
    if (elapsed > 10) tick(null);
    elapsed = 0;
    last = performance.now();
  }
  const events = ['pointerdown', 'pointermove', 'wheel', 'keydown', 'blur', 'visibilitychange'];
  for (const event of events) window.addEventListener(event, reset, true);
  const timer = window.setInterval(() => {
    const now = performance.now();
    if (!quietWindow() || now - last > 2000 || now - last < 900) return reset();
    last = now;
    if (++elapsed > 10 && elapsed < 26) tick(26 - elapsed);
    if (elapsed === 26) {
      window.clearInterval(timer);
      install();
    }
  }, 1000);
  return () => {
    window.clearInterval(timer);
    for (const event of events) window.removeEventListener(event, reset, true);
    tick(null);
  };
}

export function useDesktopUpdates(inRoom: boolean, entering: boolean, editing: boolean, notify: (text: string) => void) {
  const bridge = window.syncstageDesktop;
  const staged = Boolean(bridge?.prepareUpdate && bridge.installPreparedUpdate);
  const [lobby, onLobbyState] = useState<LobbyUpdateState>('unknown');
  const [update, setUpdate] = useState<DesktopUpdateInfo | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState<DesktopUpdateProgress | null>(null);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const lastCheck = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [deferred, defer] = useState(false);
  const [draft, setDraft] = useState(false);
  const [returned, setReturned] = useState(false);
  const [prepared, setPrepared] = useState<{ automatic?: boolean; reused?: boolean }>();
  const [roomNotice, setRoomNotice] = useState('');
  const [seconds, setSeconds] = useState<number | null>(null);
  const request = useRef<Promise<DesktopUpdateCheck> | null>(null);
  const running = useRef(false);
  const previouslyInRoom = useRef(false);
  const visiting = inRoom || entering || lobby === 'connecting';
  const idle = !visiting && lobby === 'idle';
  // An unavailable status probe disables automatic installs. A manual
  // request still passes through the native exclusive hosting guard.
  const manualAllowed = !visiting && lobby !== 'hosting';
  const safe = idle && !editing && !open && !checking && !deferred && !error;
  const active = useRef({ visiting, safe, update, phase, manualAllowed });

  useLayoutEffect(() => {
    active.current = { visiting, safe, update, phase, manualAllowed };
    if (visiting) setOpen(false);
    if (!inRoom) setRoomNotice('');
    if (!inRoom && previouslyInRoom.current) setReturned(true);
    previouslyInRoom.current = inRoom;
  }, [visiting, safe, update, phase, manualAllowed, inRoom]);

  useEffect(() => {
    if(!bridge?.confirmStartup)return;
    let timer=0,frame=0,cancelled=false;
    // The recovery screen must never confirm a failed trial. Wait for a real
    // lobby/room commit, the storage probe, and two browser paint opportunities.
    const confirm=async()=>{
      if(cancelled)return;
      if(!document.querySelector('.lobby-home, [data-entry-stage]')){
        timer=window.setTimeout(confirm,1000);
        return;
      }
      try{
        if(bridge.profileUpgrade)checkpoint(localStorage);
        const confirmation=await bridge.confirmStartup!();
        if(confirmation?.updated)report(bridge.appVersion,'ok');
      }catch{
        if(!cancelled)timer=window.setTimeout(confirm,5000);
      }
    };
    frame=requestAnimationFrame(()=>{
      frame=requestAnimationFrame(()=>{timer=window.setTimeout(confirm,2000)});
    });
    return ()=>{cancelled=true;cancelAnimationFrame(frame);window.clearTimeout(timer)};
  }, [bridge]);

  const check = useCallback(async (manual = false) => {
    if (!bridge?.checkForUpdate || running.current) return;
    try {
      if (!request.current) {
        lastCheck.current = Date.now();
        setChecking(true);
        request.current = Promise.resolve().then(bridge.checkForUpdate).finally(() => {
          setChecking(false);
          request.current = null;
        });
      }
      const result = await request.current;
      if (running.current) return;
      setCheckFailed(!result.ok);
      const interactive = manual && !active.current.visiting;
      if (manual && active.current.visiting) {
        setRoomNotice(!result.ok ? '检查失败 · 重试' : result.available ? '' : result.notice || '已是最新版本');
      }
      if (!result.ok) {
        if (interactive) notify(result.error);
        return;
      }
      if (!result.available || !sameRelease(active.current.update, result)) {
        setPrepared(undefined);
        setPhase('idle');
        setError('');
      }
      setUpdate(result.available ? result : null);
      if (!result.available) {
        setOpen(false);
        if (interactive) notify(result.notice || '当前已是最新版本 v' + result.currentVersion);
      } else if (interactive) setOpen(true);
    } catch (err) {
      setCheckFailed(true);
      if (manual && active.current.visiting) setRoomNotice('检查失败 · 重试');
      if (manual && !active.current.visiting) notify(err instanceof Error ? err.message : '检查更新失败，请重试。');
    }
  }, [bridge, notify]);

  useEffect(() => {
    if (!bridge?.checkForUpdate) return;
    const timeout = window.setTimeout(() => void check(), 5000);
    const interval = window.setInterval(() => void check(), 6 * 60 * 60 * 1000);
    return () => {
      window.clearTimeout(timeout);
      window.clearInterval(interval);
    };
  }, [bridge, check]);

  // Refresh a stale lobby on return, including after a failed offline launch.
  // Keep startup and the regular timer independent of room/focus changes.
  useEffect(() => {
    if (!bridge?.checkForUpdate || visiting) return;
    function refresh(event?: Event) {
      if (document.visibilityState !== 'visible' || lastCheck.current === null || request.current) return;
      const age = Date.now() - lastCheck.current;
      if (age >= (checkFailed ? 60_000 : 15 * 60_000) || (checkFailed && event?.type === 'online')) {
        void check();
      }
    }
    refresh();
    window.addEventListener('online', refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('online', refresh);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [bridge, check, visiting, checkFailed]);

  const start = useCallback(async (target: DesktopUpdateInfo, reopen = true, automatic = false, fresh = false) => {
    const state = active.current;
    if (running.current || request.current || !state.manualAllowed || target !== state.update ||
      (state.phase !== 'idle' && state.phase !== 'ready')) return;
    if (automatic && (!state.safe || !target.automatic || !staged || !target.packageId)) return;
    running.current = true;
    setError('');
    setProgress(null);
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = bridge?.onUpdateProgress?.(event => {
        if (!active.current.visiting) setProgress(event);
      });
      if (staged && (state.phase === 'idle' || fresh)) {
        setPhase('downloading');
        const result = await bridge!.prepareUpdate!(target.latestVersion, target.packageId, automatic, fresh);
        if (result.version !== target.latestVersion) throw new Error('更新版本不一致，请重新检查。');
        setPrepared(result);
        setPhase('ready');
      } else {
        setPhase('installing');
        if (staged && bridge?.profileUpgrade) {
          await bridge.installPreparedUpdate!(target.latestVersion,reopen,automatic,checkpoint(localStorage));
        } else if (staged) await bridge!.installPreparedUpdate!(target.latestVersion, reopen, automatic);
        else if (bridge?.downloadAndInstallUpdate) await bridge.downloadAndInstallUpdate();
        else throw new Error('当前桌面程序不支持安装更新。');
      }
    } catch (err) {
      if(err instanceof Error && /暂停更新|暂未轮到|发布版本已变化/.test(err.message)){
        setUpdate(null);
        setOpen(false);
        if(!active.current.visiting)notify('发布状态已变化，已停止本次更新。');
      }else if(staged)report(target.latestVersion,'failed');
      setError(err instanceof Error ? err.message : '更新失败，请重试。');
      setPrepared(undefined);
      setPhase('idle');
    } finally {
      running.current = false;
      unsubscribe?.();
    }
  }, [bridge, staged, notify]);

  useEffect(() => {
    if (safe && phase === 'idle' && update?.automatic && update.packageId && staged) {
      void start(update, true, true);
    }
  }, [safe, phase, update, staged, start]);

  // A partially completed form must not be lost even after its input loses focus.
  useEffect(() => {
    if (inRoom) setDraft(false);
    if (visiting || !bridge?.checkForUpdate) return;
    const keepDraft = () => setDraft(true);
    document.addEventListener('input', keepDraft, true);
    return () => document.removeEventListener('input', keepDraft, true);
  }, [bridge, visiting, inRoom]);

  useEffect(() => {
    if (!safe || draft || phase !== 'ready' || !update?.automatic || !prepared?.automatic ||
      !(prepared.reused || update.forceUpdate || returned)) return;
    return watchIdleLobby(setSeconds, () => {
      if (active.current.phase === 'ready') void start(update, true, true);
    });
  }, [safe, draft, phase, update, prepared, returned, start]);

  function canEnter() {
    if (active.current.phase === 'installing') return false;
    if (!active.current.update?.forceUpdate) return true;
    setOpen(true);
    return false;
  }
  function later() {
    defer(true);
    setOpen(false);
  }
  const status = inRoom && update ? '离房后更新' : inRoom && !checking ? roomNotice
    : phase === 'ready' ? (update?.forceUpdate ? '入场前需安装' : '更新已就绪') : phase === 'downloading'
    ? '下载中 ' + (progress?.percent || 0) + '%' : phase === 'installing' ? '安装中'
    : error ? '更新失败 · 重试' : update?.forceUpdate ? '入场前需更新' : '';
  const button = bridge?.checkForUpdate ? {
    version: update?.latestVersion, checking, checkFailed, status, disabled: visiting && !!update, onLobbyState, canEnter,
    onClick() {
      if (visiting) {
        if (inRoom && !update) void check(true);
        return;
      }
      if (update && !error) setOpen(true);
      else void check(true);
    },
  } : undefined;
  return { update, phase, progress, error, staged, start, button, later, checking, recheck: () => void check(true),
    hosting: lobby === 'hosting', show: (open && !visiting) || phase === 'installing', seconds: safe && !draft && phase === 'ready' ? seconds : null };
}
