import { useEffect, useRef, useState } from 'react';
import { Activity, X } from 'lucide-react';
import { useLowLoad, setLowLoad } from '../hooks/usePlaybackBudget';
import { hdrTrace } from '../utils/hdrTrace';
import { playbackReport, sessionLog } from '../utils/playbackReport';

export function LoadOption() {
  const enabled = useLowLoad();
  return <label className="flex items-center justify-between gap-3 py-2 text-sm">
    <span>极端流畅模式<small className="mt-1 block opacity-75">低配或分屏使用 · 降低本地渲染负载，不改投屏发送画质</small></span>
    <input type="checkbox" checked={enabled} onChange={e => setLowLoad(e.target.checked)} />
  </label>;
}

const issues = 'https://github.com/KendrickBlitz/Family-Cinema/issues/new';
export function PlaybackTools({ inline=false, source, drift, error, connected, label = '播放统计与反馈' }: {
  inline?:boolean;source?: string; drift?: number; error?: string | null; connected?: boolean; label?: string;
}) {
  const [expanded,expand]=useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const lowLoad = useLowLoad();
  const [report, setReport] = useState('');
  const [status, setStatus] = useState('');
  const [showLog, setShowLog] = useState(false);
  useEffect(() => {
    if (expanded||dialog.current?.open) refresh();
  }, [lowLoad]);
  const content = report + (showLog ? '\n\n本次运行日志（UTC）\n' + sessionLog() : '');
  function refresh() {
    const videos = Array.from(document.querySelectorAll<HTMLVideoElement>('main > video')).map(video => {
      const q = video.getVideoPlaybackQuality?.();
      return { width: video.videoWidth, height: video.videoHeight, ready: video.readyState,
        total: q?.totalVideoFrames ?? 0, dropped: q?.droppedVideoFrames ?? 0 };
    });
    setReport([playbackReport({ version: window.syncstageDesktop?.appVersion, source, drift, lowLoad, error, videos, connected }),hdrTrace.report()].filter(Boolean).join('\n'));
    setStatus('');
  }
  async function copy() {
    try { await navigator.clipboard.writeText(content); setStatus('已复制脱敏内容'); }
    catch { setStatus('剪贴板不可用，请手动选中上方文本复制'); }
  }
  function save() {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(['\uFEFF', content], { type: 'text/plain;charset=utf-8' }));
    link.download = 'SyncStage-diagnostics.txt';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  async function feedback() {
    const url = issues + '?body=' + encodeURIComponent('遇到的问题与复现步骤\n\n\n脱敏诊断\n' + content);
    try {
      if (window.syncstageDesktop?.openExternalUrl) await window.syncstageDesktop.openExternalUrl(url);
      else window.open(url, '_blank', 'noopener,noreferrer');
    } catch { setStatus('无法打开浏览器，请复制报告后手动反馈'); }
  }
  const body=<>
      <LoadOption/>
      <pre className="my-3 max-h-[40vh] select-text overflow-auto whitespace-pre-wrap break-words rounded-xl bg-zinc-900 p-3 text-xs leading-5">{content}</pre>
      <p className="text-xs leading-5 text-zinc-400">只包含上方快照。打开 GitHub 将把这些内容带入草稿，由你确认后提交。</p>
      <div className="mt-3 flex flex-wrap gap-2 text-xs [&_button]:rounded-lg [&_button]:px-3 [&_button]:py-2">
        <button type="button" className="bg-zinc-800" onClick={refresh}>刷新统计</button>
        <button type="button" className="bg-zinc-800" onClick={() => setShowLog(!showLog)}>{showLog ? '隐藏日志' : '附上日志'}</button>
        <button type="button" className="bg-zinc-800" onClick={copy}>复制报告</button>
        <button type="button" className="bg-zinc-800" data-cursor onClick={save}>保存文本</button>
        <button type="button" className="bg-emerald-700" data-cursor onClick={feedback}>在 GitHub 反馈</button>
      </div>
      <span role="status" className="text-xs">{status}</span>
  </>;
  if(inline)return <div className="md-report">
    <button type="button" className="rp-action" aria-expanded={expanded}
      onClick={()=>{if(!expanded)refresh();expand(!expanded)}}>
      <Activity size={15}/>{expanded?'收起诊断':label}
    </button>
    {expanded&&body}
  </div>;
  return <>
    <button type="button" title={label} aria-label={label} onClick={() => { refresh(); dialog.current?.showModal(); }}
      className="inline-flex items-center gap-1 rounded-full border border-current/20 px-2.5 py-1 text-xs opacity-80 hover:opacity-100">
      <Activity size={13}/>{label === '播放统计与反馈' ? '诊断' : label}
    </button>
    <dialog ref={dialog} aria-label="脱敏诊断与反馈"
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.close();
      }} onClick={e => e.stopPropagation()}
      className="md-window m-auto max-h-[90dvh] w-[min(94vw,30rem)] overflow-auto rounded-2xl border border-zinc-700 bg-zinc-950 p-5 text-left text-sm font-normal text-zinc-100 backdrop:bg-black/70">
      <div className="flex items-center justify-between"><strong>播放统计与问题反馈</strong>
        <button type="button" aria-label="关闭诊断" onClick={() => dialog.current?.close()}><X size={18}/></button></div>
      {body}
    </dialog>
  </>;
}
