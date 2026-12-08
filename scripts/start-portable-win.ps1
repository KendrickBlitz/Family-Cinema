# ====================================================================
# SyncStage 3D — Windows 免 Docker 一键启动本地服务器 (start-portable-win.ps1)
# 自动拉起 LiveKit SFU（语音/1080p60 投屏）+ SyncStage 信令/影库服务，并自动打开浏览器
# ====================================================================
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "   SyncStage 3D · Windows 本机一键开服引擎 (免 Docker)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

function New-RandomHex([int]$bytes) {
    $buf = New-Object byte[] $bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($buf)
    $rng.Dispose()
    return ($buf | ForEach-Object { $_.ToString("x2") }) -join ""
}

# 探测真实局域网 IP（跳过回环、APIPA 与 198.18.x.x 代理虚拟网卡）
$LanIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {
    $_.IPAddress -notlike "127.*" -and
    $_.IPAddress -notlike "169.254.*" -and
    $_.IPAddress -notlike "198.18.*" -and
    $_.InterfaceAlias -notmatch "WSL|vEthernet|Docker|VMware|VirtualBox|Clash|Mihomo|Sing-box|Tailscale"
} | Sort-Object { if ($_.IPAddress -like "192.168.*") { 0 } else { 1 } } | Select-Object -First 1 -ExpandProperty IPAddress)
if (-not $LanIp) { $LanIp = "127.0.0.1" }

if (-not (Test-Path "$Root\.env")) {
    $envText = Get-Content "$Root\.env.example" -Raw -Encoding UTF8
    $envText = $envText.Replace("replace_with_random_jwt_secret", (New-RandomHex 24))
    $envText = $envText.Replace("replace_with_livekit_key", "API" + (New-RandomHex 8))
    $envText = $envText.Replace("replace_with_livekit_secret", (New-RandomHex 24))
    $envText = $envText.Replace("change_this_host_secret_2026", "host_" + (New-RandomHex 6))
    $envText = [regex]::Replace($envText, "(?m)^LAN_IP=.*$", "LAN_IP=$LanIp")
    [System.IO.File]::WriteAllText("$Root\.env", $envText, [System.Text.UTF8Encoding]::new($false))
    Write-Host "==> 已首次自动生成 .env 配置文件" -ForegroundColor Yellow
}

# 读取 .env 到进程环境
Get-Content "$Root\.env" -Encoding UTF8 | ForEach-Object {
    if ($_ -match "^\s*([^#=]+)=(.*)$") {
        [System.Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2].Trim(), "Process")
    }
}

$Port = if ($env:PORT) { $env:PORT } else { "3001" }
$env:PORT = $Port
$env:DEPLOY_MODE = "home_hybrid"
$env:CLOUD_FORCE_E2EE = "false"
$env:STATIC_WEB_DIR = "$Root\web\dist"
$env:DATA_DIR = "$Root\data"
if (-not $env:NAS_CONTAINER_DIR) {
    $env:NAS_CONTAINER_DIR = "$Root\data\nas_movies"
}
$env:LIVEKIT_INTERNAL_HOST = "http://127.0.0.1:7880"

New-Item -ItemType Directory -Force -Path "$Root\data\sounds", "$Root\data\clips", "$Root\data\nas_movies" | Out-Null

# 首次运行如尚未编译则自动编译
if (-not (Test-Path "$Root\server\dist\index.js")) {
    Write-Host "==> 正在编译后端服务..."
    Push-Location "$Root\server"
    npm install
    npm run build
    Pop-Location
}

if (-not (Test-Path "$Root\web\dist\index.html")) {
    Write-Host "==> 正在构建前端 3D 放映厅..."
    Push-Location "$Root\web"
    npm install
    npm run build
    Pop-Location
}

$Jobs = @()
try {
    if (Test-Path "$Root\bin\livekit-server.exe") {
        $lkLocalYaml = "$Root\config\livekit-local.yaml"
        $yamlContent = @"
port: 7880
bind_addresses:
  - ""
rtc:
  udp_port: 7882
  tcp_port: 7881
  use_external_ip: false
  enable_loopback_candidate: true
  congestion_control:
    enabled: true
keys:
  $($env:LIVEKIT_API_KEY): "$($env:LIVEKIT_API_SECRET)"
room:
  auto_create: true
  empty_timeout: 600
  max_participants: 35
logging:
  level: warn
  json: false
"@
        [System.IO.File]::WriteAllText($lkLocalYaml, $yamlContent, [System.Text.UTF8Encoding]::new($false))
        Write-Host "==> 启动 LiveKit SFU 语音与 1080p60 投屏引擎 (端口 7880/7881/7882)..." -ForegroundColor Green
        $Jobs += Start-Process -FilePath "$Root\bin\livekit-server.exe" -ArgumentList "--config `"$lkLocalYaml`"" -PassThru -NoNewWindow
    } else {
        Write-Host "提示: 未找到 bin\livekit-server.exe，仅启动放映厅与影库服务（语音与投屏需 LiveKit）" -ForegroundColor Yellow
    }

    Write-Host "==> 启动 SyncStage 3D 放映厅服务 (端口 $Port)..." -ForegroundColor Green
    $Jobs += Start-Process -FilePath "node" -ArgumentList "`"$Root\server\dist\index.js`"" -PassThru -NoNewWindow

    # 等待服务就绪
    $ready = $false
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 300
        try {
            $resp = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 1
            if ($resp.status -eq "ok") { $ready = $true; break }
        } catch {}
    }

    Write-Host ""
    Write-Host "============================================================" -ForegroundColor Green
    Write-Host "  服务已启动就绪！" -ForegroundColor Green
    Write-Host "  本机访问地址:     http://127.0.0.1:$Port" -ForegroundColor White
    Write-Host "  局域网好友地址:   http://${LanIp}:$Port" -ForegroundColor Yellow
    Write-Host "  房主管理口令:     $($env:HOST_PASSWORD)" -ForegroundColor Cyan
    Write-Host "  本地影库目录:     $($env:NAS_CONTAINER_DIR)" -ForegroundColor Gray
    Write-Host "============================================================" -ForegroundColor Green
    Write-Host "保持本窗口打开即可持续提供服务，按 Ctrl+C 可一键干净关闭。" -ForegroundColor DarkGray

    if ($ready) {
        Start-Process "http://127.0.0.1:$Port"
    }

    while ($true) { Start-Sleep -Seconds 2 }
} finally {
    foreach ($j in $Jobs) {
        if (-not $j.HasExited) { Stop-Process -Id $j.Id -Force -ErrorAction SilentlyContinue }
    }
    Write-Host "已干净关闭全部 SyncStage 进程。" -ForegroundColor Green
}
