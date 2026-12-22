import {useEffect,useState,useSyncExternalStore} from 'react';
import {checkEquipment,readEquipment,subscribeEquipment} from '../utils/hdrCapabilities';
import {offerExtension} from '../utils/videoProfiles';

const entries=[
  ['h265','HEVC','https://apps.microsoft.com/detail/9n4wgh0z6vhq'],
  ['av1','AV1','https://apps.microsoft.com/detail/9mvzqvxjbq9v']
] as const;

// Reading the monitor must not invalidate codec routes or queue hardware
// re-probes while browsing settings. The renderer owns those transitions.
export function usePanelDisplay(){
  const {display:cached}=useSyncExternalStore(subscribeEquipment,readEquipment);
  const [display,setDisplay]=useState(cached);
  useEffect(()=>{
    let version=0;
    const read=()=>{
      const token=++version;
      void window.syncstageDesktop?.viewerDisplay?.().then(result=>{
        if(token===version)setDisplay(result);
      }).catch(()=>{});
    };
    setDisplay(cached);
    read();
    window.addEventListener('syncstage-display',read);
    return ()=>{version++;window.removeEventListener('syncstage-display',read)};
  },[cached]);
  return display;
}

export function VideoEquipment({blocked,decoderInstalled}:{blocked:boolean;decoderInstalled?:boolean}){
  const host=window.syncstageDesktop;
  const display=usePanelDisplay();
  const {report,phase}=useSyncExternalStore(subscribeEquipment,readEquipment);
  const [error,setError]=useState('');
  async function openStore(id:'av1'|'h265',url:string){
    setError('');
    try{
      if(host?.openVideoExtension)await host.openVideoExtension(id);
      else if(host?.openExternalUrl)await host.openExternalUrl(url);
      else throw Error('Store unavailable');
    }catch{
      setError('无法打开商店，请在 Microsoft Store 内查找对应扩展。');
    }
  }
  const failed=entries.filter(([id])=>report?.checks[id].web==='none'&&!report.checks[id].independent);
  const missing=failed.filter(([id])=>offerExtension(report!.checks[id]));
  if(!host?.videoIdle)return null;
  function check(){
    if(blocked||document.hidden||!host?.videoIdle?.()){
      setError('请先停止视频播放、采集或超分，再检测设备。');
      return;
    }
    setError('');
    void checkEquipment(true);
  }
  return <>
    <div className="ss-section">设备与兼容性</div>
    <div className="rp-equipment">
      <div className="ss-row"><strong>显示器</strong><span>{display?.active?'HDR 已开启':display?'SDR':'未识别'}</span></div>
      <div>{display?.gpu||'显示设备未知'}</div>
      {display&&<div>{display.bits} 位 · 峰值 {Math.round(display.peak)} nit
        {!!display.sustained&&' · 全屏 '+Math.round(display.sustained)+' nit'}
        {display.white!=null&&<div>SDR 参考白 {Math.round(display.white)} nit</div>}</div>}
      {report&&<>
        {report.gpu!==display?.gpu&&<div>试编设备 · {report.gpu}</div>}
        <table><thead><tr><th>格式</th><th>播放检测</th><th>10 位试编</th></tr></thead>
          <tbody>{entries.map(([id,name])=>{
            const c=report.checks[id];
            return <tr key={id}><th>{name}</th>
              <td>{c.independent&&c.web!=='web'?'D3D11VA · 10 位':c.web==='none'?'未通过':c.web==='software'?'软件解码':c.precision?'10 位':c.native?'原生 10 位':'兼容播放'}</td>
              <td>{c.encode?(c.backend==='NVENC'?'NVENC ✓':'通过'):'未通过'}</td></tr>
          })}</tbody></table>
        <div>10 位试编结果不影响普通 SDR 投屏。</div>
      </>}
      {phase==='pending'&&<div role="status">待播放或采集结束后自动检测。</div>}
      {phase==='failed'&&<div role="status">本次检测未完成，可稍后重试。</div>}
      {!!failed.length&&<div>可先使用 H.264。请检查显卡驱动和 WebView2。
        {failed.some(([id])=>report?.checks[id].registered)&&'已登记的扩展无需重复购买。'}
      </div>}
      {report&&<details className="rp-codec-store" open={missing.length>0&&decoderInstalled===true}>
        <summary>Windows 视频扩展（备用）</summary>
        {entries.map(([id,name,url])=>{
          const c=report.checks[id];
          return <div className="rp-extension" key={id}>
            <span>{name} · {c.registered?'已安装':c.registered===null?'登记未知':'未安装'}</span>
            {!c.registered&&<button type="button" onClick={()=>void openStore(id,url)}>
              {id==='av1'?'免费获取 AV1 ↗':'查看 HEVC 设备版 ↗'}</button>}
          </div>
        })}
        {report.checks.h265.registered!==true&&<div>HEVC 设备版仅限符合厂商授权条件的设备免费获取。若商店不提供，可继续使用 AV1 或 H.264。</div>}
        {missing.length>0&&<div>优先使用独立硬解组件。安装系统扩展后可重新检测。</div>}
      </details>}
      {blocked&&<p className="ss-hint">停止投屏并退出低负载模式后可检测。</p>}
      {error&&<div role="status">{error}</div>}
      <button type="button" disabled={blocked||phase==='checking'||phase==='pending'}
        onClick={check}>{phase==='checking'?'检测中…':report?'重新检测':'检测设备'}</button>
    </div>
  </>;
}
