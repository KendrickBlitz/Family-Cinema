import React from 'react';
import ReactDOM from 'react-dom/client';
import {version} from '../package.json';
import {migrateProfile,restoreMissing} from './utils/profileUpgrade';
import './index.css';
import { PlaybackTools } from './components/PlaybackTools';
import { recordEvent } from './utils/playbackReport';

class Recovery extends React.Component<React.PropsWithChildren, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { recordEvent('crash'); }
  render() {
    if (!this.state.failed) return this.props.children;
    return <RecoveryPage problem="界面加载遇到问题" restart={()=>location.reload()} />;
  }
}

function RecoveryPage({problem,restart}:{problem:string;restart:()=>void}){
  const [backup,setBackup]=React.useState<{version:string;values:Record<string,string>}>();
  const [notice,setNotice]=React.useState('');
  const [busy,setBusy]=React.useState(false);
  const bridge=window.syncstageDesktop;
  async function recover(){
    if(!bridge?.profileUpgrade||busy)return;
    setBusy(true);
    try{
      if(!backup){
        const copy=await bridge.profileUpgrade('read');
        if(!copy)throw Error('没有可用的升级备份');
        setBackup(copy);
        setNotice('备份来自 v'+copy.version+'。仅补回缺失的偏好和游客资料，保留当前存档与删除记录。');
      }else{
        const count=restoreMissing(localStorage,backup.values);
        setNotice(count?'已补回 '+count+' 项本机资料，继续启动后生效。':'当前资料已存在，没有需要补回的内容。');
        setBackup(undefined);
      }
    }catch(e){setNotice(e instanceof Error?e.message:'恢复失败，保留现有资料。')}
    finally{setBusy(false)}
  }
  return <main className="grid h-dvh place-items-center overflow-auto bg-zinc-950 p-5 text-zinc-100">
    <section className="grid w-full max-w-md gap-4 rounded-3xl border border-white/10 bg-white/5 p-6 shadow-xl">
      <h1 className="text-xl font-semibold">SyncStage 3D · 恢复工具</h1>
      <p className="text-sm leading-6 text-zinc-300">{problem||'已进入安全模式，尚未启动影院和账号同步。'}</p>
      {bridge?.profileUpgrade&&<p className="text-xs leading-5 text-zinc-400">只读取当前 Windows 用户的本机备份。不会恢复登录凭据、私信或云端资料。若新版首次启动失败，关闭后再次打开可尝试回退。</p>}
      {notice&&<p role="status" className="break-words text-sm text-amber-200">{notice}</p>}
      <button type="button" disabled={busy} className="rounded-xl bg-emerald-400 py-2.5 font-medium text-emerald-950 hover:bg-emerald-300" onClick={restart}>{problem?'重新加载':'继续启动'}</button>
      {bridge?.profileUpgrade&&<button type="button" disabled={busy} className="rounded-xl bg-white/10 py-2.5 hover:bg-white/15" onClick={()=>void recover()}>{busy?'正在检查…':backup?'确认补回缺失资料':'检查本机备份'}</button>}
      {problem&&<PlaybackTools label="反馈问题" error="界面异常" />}
    </section>
  </main>;
}

const root=ReactDOM.createRoot(document.getElementById('root')!);
const bridge=window.syncstageDesktop;
async function boot(){
  try{
    if(bridge?.profileUpgrade){
      if(bridge.appVersion!==version)throw Error('播放器和界面版本不匹配，请检查安装文件。');
      await migrateProfile(localStorage,values=>bridge.profileUpgrade!('migration',values));
    }
    const {default:App}=await import('./App');
    recordEvent('ready');
    root.render(<React.StrictMode><Recovery><App /></Recovery></React.StrictMode>);
  }catch(error){
    const message=error instanceof DOMException?'本机存储不可用或空间不足，请检查磁盘和权限。':
      error instanceof Error && !(error instanceof TypeError)?error.message:'无法加载影院资源，请使用完整安装包修复。';
    root.render(<RecoveryPage problem={message} restart={()=>location.reload()}/>);
  }
}
if(bridge?.recoveryMode)root.render(<RecoveryPage problem="" restart={()=>void boot()}/>);
else void boot();
