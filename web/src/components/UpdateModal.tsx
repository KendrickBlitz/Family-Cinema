import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine } from 'lucide-react';

export interface UpdateButtonProps {
  version?: string;
  checking: boolean;
  status?: string;
  onClick: () => void;
}

export function UpdateButton({ version, checking, onClick, status }: UpdateButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={checking && !version}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition ${
        version
          ? 'border-amber-500/70 bg-amber-950 text-amber-200 hover:bg-amber-900 font-semibold'
          : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200 disabled:opacity-60'
      }`}
    >
      <ArrowDownToLine aria-hidden="true" className="h-3 w-3" />
      {status || (version ? `发现新版本 v${version}` : checking ? '正在检查更新…' : '检查更新')}
    </button>
  );
}

function megabytes(bytes: number) {
  return (bytes / 1_000_000).toFixed(2);
}

// Owned by App so the dialog can be closed while the signed package downloads.
export function useUpdateTransfer() {
  const bridge = window.syncstageDesktop;
  const staged = Boolean(bridge?.prepareUpdate && bridge.installPreparedUpdate);
  const [phase, setPhase] = useState<'idle' | 'downloading' | 'ready' | 'installing'>('idle');
  const [progress, setProgress] = useState<DesktopUpdateProgress | null>(null);
  const [error, setError] = useState('');
  const [pinned, setPinned] = useState<DesktopUpdateInfo | null>(null);
  const running = useRef(false);
  useEffect(() => {
    const timer = window.setTimeout(() => void bridge?.confirmStartup?.().catch(() => {}), 500);
    return () => window.clearTimeout(timer);
  }, [bridge]);
  async function start(update: DesktopUpdateInfo, reopen = true) {
    if (running.current) return;
    running.current = true;
    setError('');
    setPinned(update);
    setProgress(null);
    const unsubscribe = bridge?.onUpdateProgress?.(setProgress);
    try {
      if (staged && phase !== 'ready') {
        setPhase('downloading');
        const result = await bridge!.prepareUpdate!(update.latestVersion);
        if (result.version !== update.latestVersion) throw new Error('更新版本不一致，请重新检查。');
        setPhase('ready');
      } else {
        setPhase('installing');
        if (staged) await bridge!.installPreparedUpdate!(update.latestVersion, reopen);
        else if (bridge?.downloadAndInstallUpdate) await bridge.downloadAndInstallUpdate();
        else throw new Error('当前桌面程序不支持安装更新。');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新失败，请重试。');
      setPinned(null);
      setPhase('idle');
    } finally {
      unsubscribe?.();
      running.current = false;
    }
  }
  const status = phase === 'ready' ? '更新已就绪' : phase === 'downloading'
    ? '下载中 ' + (progress?.percent || 0) + '%' : phase === 'installing' ? '安装中' : error ? '更新失败 · 重试' : '';
  return { phase, progress, error, pinned, status, start, staged };
}

export function UpdateModal({ update, transfer, onClose }: {
  update: DesktopUpdateInfo; transfer: ReturnType<typeof useUpdateTransfer>; onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const { phase, progress, error, start, staged } = transfer;
  const busy = phase === 'downloading' || phase === 'installing';
  const closable = !update.forceUpdate && phase !== 'installing';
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
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-zinc-700 bg-zinc-950 p-5 text-zinc-100 shadow-2xl backdrop:bg-black/75"
    >
      <h2 id="update-title" className="text-lg font-semibold">{update.forceUpdate ? '需要更新' : '发现新版本'}</h2>
      <p className="mt-1 text-sm text-zinc-300">v{update.currentVersion} → v{update.latestVersion}</p>
      <p className="mt-1 text-xs text-zinc-400">{update.packageKind === 'patch' ? '更新包' : '完整包'} · {megabytes(update.downloadSize)} MB</p>
      {update.notes && (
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
        {closable && (
          <button type="button" onClick={onClose} className="rounded-lg bg-zinc-800 px-3 py-2 text-sm hover:bg-zinc-700">
            {phase === 'downloading' ? '后台下载' : phase === 'ready' ? '稍后安装' : '稍后提醒'}
          </button>
        )}
        {phase === 'ready' && (
          <>
            <p className="order-first w-full text-sm text-emerald-300">签名校验通过。安装会中断播放并停止本机房间。</p>
            <button type="button" onClick={() => void start(update, false)} className="rounded-lg bg-zinc-800 px-3 py-2 text-sm">退出并安装</button>
          </>
        )}
        <button type="button" onClick={() => void start(update)} disabled={busy} className="rounded-lg bg-emerald-500 px-3 py-2 text-sm font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50">
          {phase === 'downloading' ? '下载校验中' : phase === 'installing' ? '正在安装' : phase === 'ready' ? '重启并更新' : staged ? '下载并校验' : '立即更新并重启'}
        </button>
      </div>
    </dialog>
  );
}
