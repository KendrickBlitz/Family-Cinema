import { useState } from 'react';
import { BookOpen, Check, ChevronDown, Copy, FolderOpen } from 'lucide-react';

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [result, setResult] = useState<'copied' | 'failed'>();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" className="lobby-button" onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setResult('copied');
        } catch {
          setResult('failed');
        }
      }}>
        {result === 'copied' ? <Check size={14} /> : <Copy size={14} />} {label}
      </button>
      <span role="status" className="lobby-muted text-xs">
        {result === 'copied' ? '已复制' : result === 'failed' ? '复制失败，请手动选中文本复制' : ''}
      </span>
    </span>
  );
}

export function LobbyConnectionDetails({ status, busy, onOpenFirewall, onPickMovies, onStop, onSwitchToLan,
  onUseLocalAddress }: {
  status: LocalServerStatus;
  busy: boolean;
  onOpenFirewall?: () => void;
  onPickMovies?: () => void;
  onStop?: () => void;
  onSwitchToLan?: () => void;
  onUseLocalAddress: () => void;
}) {
  const [showPassword, setShowPassword] = useState(false);
  return (
    <div className="lobby-disclosure__body">
      {status.publicMode && (
        <div className="lobby-detail">
          <strong>{status.publicUrl ? '已获取公网地址' : '未获取到公网地址'}</strong>
          {status.publicUrl && <>
            <code className="break-all">{status.publicUrl}</code>
            <CopyButton key={status.publicUrl} text={status.publicUrl} label="复制公网地址" />
            <p className="lobby-muted">请在异网访问该地址的 /api/health，确认外网能否连接。</p>
          </>}
          {status.upnpReport && <>
            <p className="lobby-muted">{status.upnpReport.note}</p>
            {status.upnpReport.failedPorts.length > 0 && <p className="lobby-muted">
              手动转发目标 {status.lanIp}，TCP {status.port}、7880、7881，UDP 7882、3478。
            </p>}
          </>}
          <div className="flex flex-wrap gap-2">
            {onOpenFirewall && <button type="button" className="lobby-button" disabled={busy} onClick={onOpenFirewall}>放行 Windows 防火墙</button>}
            {onSwitchToLan && <button type="button" className="lobby-button" disabled={busy} onClick={onSwitchToLan}>切回局域网模式</button>}
          </div>
        </div>
      )}
      <div className="lobby-detail">
        <strong>局域网加入地址</strong>
        <code className="break-all">{status.lanUrl}</code>
        <CopyButton key={status.lanUrl} text={status.lanUrl} label="复制房间地址" />
      </div>
      {!status.external && status.hostPassword && <div className="lobby-detail">
        <button type="button" className="lobby-button" aria-expanded={showPassword}
          onClick={() => setShowPassword(value => !value)}>{showPassword ? '隐藏房主管理口令' : '查看房主管理口令'}</button>
        {showPassword && <>
          <code className="break-all">{status.hostPassword}</code>
          <CopyButton key={status.hostPassword} text={status.hostPassword} label="复制管理口令" />
        </>}
      </div>}
      <div className="lobby-detail">
        <strong className="flex items-center gap-2"><FolderOpen size={15} /> 电影库</strong>
        <span className="lobby-muted break-all">{status.moviesDir}</span>
        <div className="flex flex-wrap gap-2">
          {onPickMovies && <button type="button" className="lobby-button" disabled={busy} onClick={onPickMovies}>更换目录</button>}
          {onStop && <button type="button" className="lobby-button lobby-button--danger" disabled={busy} onClick={onStop}>停止服务</button>}
        </div>
      </div>
      <p className="lobby-muted">{status.livekitNote || (status.livekitRunning ? '语音与桌面投屏服务运行中' : '语音与投屏服务尚未启动')}</p>
      <button type="button" className="lobby-button" disabled={busy} onClick={onUseLocalAddress}>以房主身份进入本机服务</button>
    </div>
  );
}

export function LobbyDeployGuide() {
  const [host, setHost] = useState('');
  const [domain, setDomain] = useState('');
  const replace = (name: string, value: string) => {
    const escaped = value.trim().replace(/[\\&|]/g, '\\$&').replace(/'/g, "'\\''");
    return `sed -i 's|^${name}=.*|${name}=${escaped}|' .env`;
  };
  const script = [
    'chmod +x scripts/init.sh scripts/verify.sh && ./scripts/init.sh',
    `sed -i 's|^DEPLOY_MODE=.*|DEPLOY_MODE=cloud|' .env`,
    `sed -i 's|^CLOUD_FORCE_E2EE=.*|CLOUD_FORCE_E2EE=true|' .env`,
    `sed -i 's|^HTTPS_PORT=.*|HTTPS_PORT=443|' .env`,
    domain.trim() ? replace('DOMAIN', domain) : '# 无域名时可使用公网 IP',
    host.trim() ? replace('PUBLIC_IP', host) : '# init.sh 会探测公网 IP',
    './scripts/init.sh && docker compose up -d --build && ./scripts/verify.sh',
  ].join('\n');
  return (
    <details className="lobby-disclosure">
      <summary><BookOpen size={16} /> 部署帮助 <ChevronDown size={15} /></summary>
      <div className="lobby-disclosure__body">
        <p className="lobby-muted">Windows 桌面版可通过「同一网络」在本机开服。同一 Wi-Fi 下的朋友可通过局域网地址加入。异地好友也可用 Tailscale 或 ZeroTier 组网，或通过路由器端口转发加入。</p>
        <p className="lobby-muted">云端需要已安装 Docker 的 Linux 主机，例如 Ubuntu 或 Debian。部署建议为 2 核、2 GB 内存和至少 5 Mbps 带宽。安全组或防火墙需允许 TCP 80、443、7881 与 UDP 7882、3478。</p>
        <label className="lobby-field">公网 IP（可选）<input value={host} onChange={event => setHost(event.target.value)} /></label>
        <label className="lobby-field">域名（可选）<input value={domain} onChange={event => setDomain(event.target.value)} /></label>
        <pre className="lobby-deploy-script whitespace-pre-wrap break-all rounded-lg p-3 text-xs">{script}</pre>
        <CopyButton key={script} text={script} label="复制云服务器部署命令" />
      </div>
    </details>
  );
}
