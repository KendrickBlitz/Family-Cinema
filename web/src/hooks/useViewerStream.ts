import { useEffect, useRef, useState } from 'react';
import type { ResolvedStreamResult, StreamIdentity } from '../types';
import { accounts } from '../utils/platformAccounts';
import { platformFromRoomUrl } from '../utils/streamSelection';

export function useViewerStream(identity: StreamIdentity | undefined, sessionId?: string) {
  const url = identity?.originalUrl;
  const platform = url ? platformFromRoomUrl(url) : undefined;
  const source = identity && platform && /^https?:\/\//i.test(url || '') ? url : undefined;
  const resolveLocal = window.syncstageDesktop?.resolveStreamLocal;
  const [selection, setSelection] = useState<{
    source: string;
    sessionId?: string;
    result: ResolvedStreamResult;
    id: string;
  }>();
  const [retry, setRetry] = useState(0);
  const tried = useRef(new Set<string>());

  useEffect(() => {
    if (!source || !platform) return;
    return accounts.onChange((key,action)=>{
      if(key!==platform)return;
      if(action==='clear')setSelection(undefined);
      setRetry(value => value + 1);
    });
  }, [source, platform]);

  useEffect(() => {
    if (!source || !sessionId || !resolveLocal) return;
    let active = true;
    tried.current.clear();
    void resolveLocal({ url: source }).then((result) => {
      const first = result.options[0];
      if (active && first && result.platformKey === platform && result.isLive === identity?.isLive) {
        setSelection({ source, sessionId, result, id: first.id });
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [source, sessionId, resolveLocal, platform, identity?.isLive, retry]);

  const current = selection?.source === source && selection?.sessionId === sessionId &&
    selection?.result.isLive === identity?.isLive ? selection : undefined;
  const option = current?.result.options.find((item) => item.id === current.id);

  const select = (id: string) => {
    if (!current || (id && !current.result.options.some((item) => item.id === id))) return;
    tried.current.clear();
    setSelection({ ...current, id });
  };

  const tryFallback = (failedUrl: string, sharedUrl: string) => {
    if (!current || !option || option.url !== failedUrl) return false;
    tried.current.add(option.id);
    const available = current.result.options.filter((item) =>
      !tried.current.has(item.id) && (item.url !== failedUrl || item.audioUrl !== option.audioUrl));
    const next = available.find((item) => item.qualityLabel === option.qualityLabel && item.lineName !== option.lineName)
      || available[0];
    if (!next && (!sharedUrl || sharedUrl === failedUrl)) return false;
    setSelection({ ...current, id: next?.id || '' });
    return true;
  };

  return { option, result: current?.result, select, tryFallback, refresh: () => setRetry((value) => value + 1) };
}
