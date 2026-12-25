import { useEffect, useRef, useState } from 'react';
import { Camera, Circle, Square, X } from 'lucide-react';
import { recordGif, saveCapture, screenshot } from '../utils/frameCapture';

export function useFrameCapture(sourceKey: string | undefined,
  read: () => HTMLCanvasElement | HTMLVideoElement | null, notify: (text:string)=>void) {
  const active = useRef<ReturnType<typeof recordGif> | null>(null);
  const [seconds, setSeconds] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setSeconds(null);
    return () => {
      active.current?.cancel();
      active.current = null;
    };
  }, [sourceKey]);

  function source() {
    const el = read();
    if (!el || !sourceKey) throw Error('请先播放主画面');
    return el;
  }
  function failure(error: unknown) {
    notify(error instanceof DOMException ? '当前视频无法读取，请检查片源跨域限制' :
      error instanceof Error ? error.message : '无法读取当前画面');
  }
  async function snap() {
    setSaving(true);
    try {
      saveCapture(await screenshot(source()), 'png');
      notify('截图已提交下载 · PNG');
    } catch (error) { failure(error); }
    finally { setSaving(false); }
  }
  function toggle() {
    if (active.current) return active.current.stop();
    try {
      active.current = recordGif(source(),setSeconds,blob=>{
        active.current = null;
        setSeconds(null);
        if (blob) {
          saveCapture(blob,'gif');
          notify('动图已提交下载 · GIF');
        } else notify('GIF 编码失败，请检查片源和跨域限制');
      });
    } catch (error) { failure(error); }
  }
  const capturing=!!sourceKey&&(seconds!==null||saving);
  const controls=!sourceKey?null:<div role="group" data-aim-tools aria-label="主画面截取" data-recording={seconds !== null || undefined}
    className="inline-flex items-center rounded-full border border-zinc-700 bg-zinc-900 text-zinc-200 text-[11px] overflow-hidden">
    <button type="button" className="inline-flex items-center gap-1 px-2 py-1 hover:bg-zinc-700" title="截取原尺寸主画面 PNG" disabled={saving} onClick={snap}>
      <Camera size={13}/>截图</button>
    <button type="button" className="inline-flex items-center gap-1 border-l border-zinc-700 px-2 py-1 hover:bg-zinc-700 aria-pressed:text-rose-300"
      aria-pressed={seconds !== null} aria-label={seconds === null ? '录制 GIF' : '停止并保存 GIF'}
      title="录制主画面，最长 8 秒，再次点击提前保存" disabled={seconds === -1} onClick={toggle}>
      {seconds === null ? <><Circle size={10} className="fill-rose-500 text-rose-500"/>GIF</> :
        seconds < 0 ? '编码中…' : <><Square size={10} fill="currentColor"/>停止 {seconds}/8s</>}
    </button>
    {seconds !== null && <button type="button" className="p-1.5 hover:bg-zinc-700" title="取消录制" onClick={()=>{
      active.current?.cancel(); active.current=null; setSeconds(null);
    }}><X size={12}/></button>}
  </div>;
  return {capturing,controls};
}
