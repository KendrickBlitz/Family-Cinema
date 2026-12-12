import { useEffect, useState } from 'react';
import { Loader2, LogIn } from 'lucide-react';
import type { PlatformKey, PlatformLoginStatus } from '../types';
import { PLATFORM_LABELS } from '../utils/streamSelection';

export type PlatformSelection = PlatformKey | '';

export function BilibiliLoginButton({ onNotify }: { onNotify: (message: string) => void }) {
  const openLogin = window.syncstageDesktop?.openPlatformLogin;
  const [opening, setOpening] = useState(false);
  if (!openLogin) return null;

  return (
    <button type="button" disabled={opening}
      title="打开 B 站登录窗口，登录完成后关闭窗口以保存"
      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 disabled:opacity-60"
      onClick={async () => {
        setOpening(true);
        try {
          const result = await openLogin('bilibili');
          if (!result.ok) throw new Error('Unable to open Bilibili login');
          onNotify(result.loggedIn ? 'B 站凭据已保存到本机' : '已关闭 B 站登录窗口，本次未保存凭据');
        } catch {
          onNotify('B 站登录操作失败，请重试');
        } finally {
          setOpening(false);
        }
      }}>
      {opening ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <LogIn className="h-3.5 w-3.5" aria-hidden="true" />}
      {opening ? 'B 站登录中…' : '登录 B 站'}
    </button>
  );
}

export function PlatformSelector({ value, onChange }: {
  value: PlatformSelection;
  onChange: (value: PlatformSelection) => void;
}) {
  return (
    <select aria-label="直播平台" value={value}
      onChange={(event) => onChange(event.target.value as PlatformSelection)}
      className="shrink-0 rounded-lg border border-zinc-700 bg-zinc-900 px-2 text-xs text-zinc-100">
      <option value="">自动</option>
      {Object.entries(PLATFORM_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
  );
}

export function PlatformLoginBar({ preferredPlatform }: { preferredPlatform: PlatformSelection }) {
  const bridge = window.syncstageDesktop;
  const [status, setStatus] = useState<PlatformLoginStatus | null>(null);
  const [selection, setSelection] = useState<PlatformKey | null>(null);
  const [cookie, setCookie] = useState('');
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const platform = selection || preferredPlatform || 'bilibili';

  useEffect(() => {
    setSelection(null);
    setCookie('');
    setImporting(false);
  }, [preferredPlatform]);

  useEffect(() => {
    let active = true;
    bridge?.getPlatformLoginStatus?.()
      .then((value) => { if (active) setStatus(value); })
      .catch(() => { if (active) setError('无法读取平台登录状态'); });
    return () => { active = false; };
  }, [bridge]);

  if (!bridge?.getPlatformLoginStatus) return null;

  const run = async (action: 'login' | 'save' | 'clear') => {
    setBusy(true);
    setError('');
    try {
      if (action === 'login') await bridge.openPlatformLogin?.(platform);
      else if (action === 'save') {
        await bridge.savePlatformCookie?.(platform, cookie.trim());
        setCookie('');
        setImporting(false);
      } else await bridge.clearPlatformCookie?.(platform);
      setStatus(await bridge.getPlatformLoginStatus!());
    } catch {
      setError(action === 'login' && platform === 'youtube' ? '未能确认 YouTube 登录，原登录信息保留。请完成登录后再关闭窗口。'
        : action === 'save' ? 'Cookie 导入失败，请检查格式和平台' : '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const buttonClass = 'rounded border border-zinc-700 px-2 py-1 hover:bg-zinc-800 disabled:opacity-50';
  return (
    <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-[11px] text-zinc-200">
      <div className="flex flex-wrap gap-1" aria-label="平台登录状态">
        {(Object.keys(PLATFORM_LABELS) as PlatformKey[]).map((key) => (
          <button key={key} type="button" aria-pressed={platform === key} disabled={busy}
            onClick={() => { setSelection(key); setCookie(''); setImporting(false); setError(''); }}
            className={`${buttonClass} ${platform === key ? 'bg-zinc-800 ring-1 ring-sky-500' : ''}`}>
            {PLATFORM_LABELS[key]} · <span className={status?.[key]?.loggedIn ? 'text-emerald-300' : 'text-zinc-400'}>
              {status ? (status[key]?.loggedIn ? '已登录' : '未登录') : '状态未知'}
            </span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-1">
        <button type="button" className={buttonClass} disabled={busy || !bridge.openPlatformLogin}
          onClick={() => void run('login')}>窗口登录解锁画质 · {PLATFORM_LABELS[platform]}</button>
        <button type="button" className={buttonClass} disabled={busy || !bridge.savePlatformCookie}
          aria-expanded={importing} onClick={() => { setImporting(!importing); setCookie(''); }}>导入 Cookie</button>
        <button type="button" className={buttonClass} disabled={busy || !status?.[platform]?.loggedIn || !bridge.clearPlatformCookie}
          onClick={() => void run('clear')}>清除</button>
      </div>
      {importing && (
        <div className="space-y-1">
          <textarea aria-label="Cookie 内容" value={cookie} onChange={(event) => setCookie(event.target.value)}
            rows={3} autoComplete="off" spellCheck={false} disabled={busy}
            placeholder="粘贴 Cookie 请求头、JSON 或 cookies.txt 内容"
            className="w-full rounded border border-zinc-700 bg-zinc-900 p-2 text-white" />
          <button type="button" className={buttonClass} disabled={busy || !cookie.trim()}
            onClick={() => void run('save')}>保存到本机</button>
        </div>
      )}
      {error && <p role="alert" className="text-rose-300">{error}</p>}
    </div>
  );
}
