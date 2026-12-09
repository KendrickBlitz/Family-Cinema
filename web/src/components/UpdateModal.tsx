import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine } from 'lucide-react';

export interface UpdateButtonProps {
  version?: string;
  checking: boolean;
  onClick: () => void;
}

export function UpdateButton({ version, checking, onClick }: UpdateButtonProps) {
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
      {version ? `发现新版本 v${version}` : checking ? '正在检查更新…' : '检查更新'}
    </button>
  );
}

function megabytes(bytes: number) {
  return (bytes / 1_000_000).toFixed(2);
}

export function UpdateModal({ update, onClose }: { update: DesktopUpdateInfo; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<DesktopUpdateProgress | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    const unsubscribe = window.syncstageDesktop?.onUpdateProgress?.(setProgress);
    return () => {
      unsubscribe?.();
      dialog?.close();
    };
  }, []);

  async function install() {
    if (busy) return;
    const installUpdate = window.syncstageDesktop?.downloadAndInstallUpdate;
    if (!installUpdate) {
      setError('当前桌面程序不支持安装更新。');
      return;
    }
    setBusy(true);
    setError('');
    setProgress(null);
    try {
      await installUpdate();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新失败，请重试。');
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="update-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!update.forceUpdate && !busy) onClose();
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
        {!update.forceUpdate && (
          <button type="button" onClick={onClose} disabled={busy} className="rounded-lg bg-zinc-800 px-3 py-2 text-sm hover:bg-zinc-700 disabled:opacity-50">
            稍后提醒
          </button>
        )}
        <button type="button" onClick={() => void install()} disabled={busy} className="rounded-lg bg-emerald-500 px-3 py-2 text-sm font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50">
          立即更新并重启
        </button>
      </div>
    </dialog>
  );
}
