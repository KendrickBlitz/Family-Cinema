import type {PlatformKey, PlatformLoginStatus} from '../types';

type Account = PlatformLoginStatus[PlatformKey];
type Action = 'login' | 'clear' | 'save';
type ChangeListener = (platform:PlatformKey, action:Action) => void;
type Snapshot = {
  status?: PlatformLoginStatus;
  checking: boolean;
  busy?: {platform:PlatformKey; action:Action};
  failed: boolean;
};

export function accountState(record?: Account) {
  // Older hosts reported loggedIn for any stored cookie. Only a platform
  // verification warrants the stronger "已登录" label.
  return record?.verification ?? (record?.updatedAt || record?.loggedIn ? 'saved' : 'none');
}

export const accountLabels = {
  none:'未登录', verified:'已登录', saved:'已保存', invalid:'需重新登录', unknown:'待验证',
};

export function accountMessage(record?: Account) {
  switch (accountState(record)) {
    case 'verified':return '登录有效。可选画质由片源和账号权限决定。';
    case 'saved':return '已保存本机登录信息，是否有效以平台页面为准。';
    case 'invalid':return '当前登录已失效，请重新登录。';
    case 'unknown':return '暂时无法向平台验证。已保留原记录，可稍后刷新。';
    case 'none':return '在登录窗口完成登录，看到个人头像后关闭窗口即可保存。';
  }
}

// Single source of status for the settings dialog, source picker and viewer.
// This store must never hold a cookie, platform user ID or raw native error.
export function createAccountStore(bridge:()=>Window['syncstageDesktop']) {
  let current:Snapshot = {checking:false,failed:false};
  const listeners = new Set<()=>void>();
  const changes = new Set<ChangeListener>();
  let generation = 0;
  let lastCheck = 0;
  function publish(patch:Partial<Snapshot>) {
    current = {...current,...patch};
    listeners.forEach(fn=>fn());
  }
  async function refresh(force=false) {
    const read = bridge()?.getPlatformLoginStatus;
    if (!read || current.busy || current.checking) return;
    if (!force && lastCheck && Date.now()-lastCheck < 30_000) return;
    const ticket=++generation;
    publish({checking:true});
    try {
      const status=await read({force});
      if (generation!==ticket) return;
      lastCheck=Date.now();
      publish({status,failed:false,checking:false});
    } catch {
      if (generation===ticket) publish({failed:true,checking:false});
    }
  }
  async function run(platform:PlatformKey,action:Action,cookie?:string) {
    const api=bridge();
    if (!api || current.busy) return '请等待当前操作完成后重试。';
    // A slow status response from before the login cannot undo the new result.
    generation++;
    publish({busy:{platform,action},checking:false});
    try {
      const result=action==='login' ? await api.openPlatformLogin?.(platform)
        : action==='clear' ? await api.clearPlatformCookie?.(platform)
        : cookie?.trim() ? await api.savePlatformCookie?.(platform,cookie.trim()) : undefined;
      if (!result?.ok || result.platform!==platform) throw Error();
      if (action!=='clear' && !(result.saved ?? result.loggedIn))
        return '本次未保存登录信息。请在平台页面完成登录后关闭窗口。';

      // Publish only the confirmed operation, then fetch authoritative dates and
      // verification. A later network failure cannot undo a successful clear.
      if (current.status) {
        const verification=action==='clear'?'none':result.verification??'saved';
        const record:Account={verification,loggedIn:verification==='verified',updatedAt:null};
        publish({status:{...current.status,[platform]:record},failed:false});
      }
    } catch(error) {
      if (error instanceof Error && error.message.startsWith('暂时无法向 B 站验证登录'))
        return '暂时无法向 B 站验证，已保留原记录。请稍后再试。';
      if (action==='clear')return '清除未完成，请关闭该平台的登录窗口后重试。';
      if (action==='save')return '导入失败。请检查内容和平台，或使用窗口登录。';
      return '未能确认登录。请在平台页面完成登录，看到头像后再关闭窗口。';
    } finally {
      lastCheck=0;
      publish({busy:undefined});
      void refresh();
    }
    changes.forEach(fn=>fn(platform,action));
    return null;
  }
  return {
    snapshot:()=>current,
    subscribe(fn:()=>void) { listeners.add(fn); return ()=>{listeners.delete(fn)}; },
    onChange(fn:ChangeListener) { changes.add(fn); return ()=>{changes.delete(fn)}; },
    refresh,run,
  };
}
export const accounts=createAccountStore(()=>window.syncstageDesktop);
