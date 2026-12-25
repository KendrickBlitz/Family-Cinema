import { useEffect, useRef } from 'react';
import type { LobbyUpdateState, useDesktopUpdates } from '../hooks/useDesktopUpdates';
import { ArrowDownToLine } from 'lucide-react';

export interface UpdateButtonProps {
  version?: string;
  checking: boolean;
  checkFailed?: boolean;
  status?: string;
  disabled?: boolean;
  onClick: () => void;
  canEnter?: () => boolean;
  onLobbyState?: (state: LobbyUpdateState) => void;
}

export function UpdateButton({ version, checking, onClick, status, disabled }: UpdateButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || (checking && !version)}
      title={status || (version ? `发现新版本 v${version}` : '检查更新')}
      className={`inline-flex items-center disabled:cursor-default gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition ${
        version
          ? 'border-amber-500/70 bg-amber-950 text-amber-200 hover:bg-amber-900 font-semibold'
          : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200 disabled:opacity-60'
      }`}
    >
      <ArrowDownToLine aria-hidden="true" className="h-3 w-3" />
      <span>{status || (version ? `发现新版本 v${version}` : checking ? '正在检查更新…' : '检查更新')}</span>
    </button>
  );
}

function megabytes(bytes: number) {
  return (bytes / 1_000_000).toFixed(2);
}

export function UpdateCountdown({ seconds, later }: { seconds: number; later: () => void }) {
  return (
    <aside data-update-countdown className="fixed bottom-5 left-1/2 z-[90] flex w-max max-w-[92vw] -translate-x-1/2 items-center gap-4 rounded-2xl border border-white/10 bg-zinc-900/90 px-4 py-3 text-sm text-white shadow-xl backdrop-blur-xl">
      <span>更新已就绪，<strong className="tabular-nums text-emerald-300">{seconds}</strong> 秒后重启安装</span>
      <button type="button" onClick={later} className="shrink-0 rounded-full bg-white/10 px-3 py-1.5 hover:bg-white/20">稍后安装</button>
    </aside>
  );
}

export function UpdateModal({ update, transfer, onClose }: {
  update: DesktopUpdateInfo; transfer: ReturnType<typeof useDesktopUpdates>; onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const { phase, progress, error, start, staged } = transfer;
  const busy = phase === 'downloading' || phase === 'installing';
  const closable = phase !== 'installing';
  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="update-title"
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        if (closable) onClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (closable) onClose();
      }}
      onClick={(event) => event.stopPropagation()}
      className="md-window m-auto w-[calc(100%-2rem)] max-w-md max-h-[90dvh] overflow-y-auto rounded-2xl border border-zinc-700 bg-zinc-950 p-5 text-zinc-100 shadow-2xl backdrop:bg-black/75"
    >
      <h2 id="update-title" className="text-lg font-semibold">{phase === 'installing' ? '正在安装更新' : update.forceUpdate ? '需要更新' : '发现新版本'}</h2>
      <p className="mt-1 text-sm text-zinc-300">v{update.currentVersion} → v{update.latestVersion}</p>
      <p className="mt-1 text-xs text-zinc-400">{update.packageKind === 'patch' ? '更新包' : '完整包'} · {megabytes(update.downloadSize)} MB</p>
      {update.forceUpdate && <p className="mt-2 text-sm text-amber-200">创建或加入房间前需升级至 v{update.minSupportedVersion} 或更高。稍后仍可使用离线功能。</p>}
      {transfer.hosting && <p className="mt-2 text-sm text-amber-200">请先确认本机房间已停止，再安装更新。</p>}
      {update.notes && phase !== 'installing' && (
        <p className="mt-4 max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-900 p-3 text-sm text-zinc-200">
          {update.notes}
        </p>
      )}
      {busy && (
        <div className="mt-4 space-y-2">
          <p role="status" className="text-sm text-zinc-200">
            {progress?.message ?? '正在准备更新…'}
            {progress?.phase === 'downloading' && ` ${megabytes(progress.downloadedBytes)} / ${megabytes(progress.totalBytes)} MB`}
          </p>
          <progress aria-label="更新进度" max={100} value={progress?.percent} className="h-2 w-full accent-emerald-400" />
        </div>
      )}
      {error && <p role="alert" className="mt-4 break-words rounded-lg border border-rose-800 bg-rose-950/60 p-3 text-sm text-rose-200">{error}</p>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        {!busy && (
          <button type="button" onClick={transfer.recheck} disabled={transfer.checking}
            className="mr-auto rounded-lg px-2 py-2 text-sm text-zinc-400 hover:text-white disabled:opacity-60">
            {transfer.checking ? '检查中…' : '重新检查'}
          </button>
        )}
        {!busy && staged && (phase==='ready'||error) && (
          <button type="button" disabled={transfer.hosting||transfer.checking}
            onClick={()=>void start(update,true,false,true)}
            className="rounded-lg px-2 py-2 text-sm text-zinc-400 hover:text-white disabled:opacity-50">重新下载</button>
        )}
        {closable && (
          <button type="button" onClick={onClose} className="rounded-lg bg-zinc-800 px-3 py-2 text-sm hover:bg-zinc-700">
            {phase === 'downloading' ? '后台下载' : phase === 'ready' ? '稍后安装' : '稍后更新'}
          </button>
        )}
        {phase === 'ready' && (
          <>
            <p className="order-first w-full text-sm text-emerald-300">签名校验通过。安装时将关闭播放器。</p>
            <button type="button" disabled={transfer.hosting || transfer.checking} onClick={() => void start(update, false)} className="rounded-lg bg-zinc-800 px-3 py-2 text-sm disabled:opacity-50">退出并安装</button>
          </>
        )}
        <button type="button" onClick={() => void start(update)} disabled={busy || transfer.hosting || transfer.checking} className="rounded-lg bg-emerald-500 px-3 py-2 text-sm font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50">
          {phase === 'downloading' ? '下载校验中' : phase === 'installing' ? '正在安装' : phase === 'ready' ? '重启并更新' : staged ? '下载并校验' : '立即更新并重启'}
        </button>
      </div>
    </dialog>
  );
}
