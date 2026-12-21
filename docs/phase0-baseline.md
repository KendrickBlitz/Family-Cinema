# 阶段 0：工具链审计与 Electron 36 基线冻结记录

- **冻结时间**：2026-12-09
- **基线 Git 提交**：`0f376d0` (`Prevent duplicate remote voice playback after audio resumes`)
- **对照解包目录**：`data/desktop-release/dist-voice-fix/win-unpacked`
- **对照发布包**：`data/SyncStage3D-Windows-x64-voice-fix.zip`

---

## 1. 本机工具链审计结果

| 工具 / 运行时 | 状态 | 实测路径 / 版本 | 阶段需求 |
|---|---|---|---|
| **Edge WebView2 Runtime** | ✅ 就绪 | `158.0.4370.61` (`C:\Program Files (x86)\Microsoft\EdgeWebView\Application`) | 阶段 1–6 必需 |
| **MSVC C++ 工具链** | ✅ 就绪 | `%VSINSTALLDIR%\VC\Auxiliary\Build\vcvars64.bat` | 阶段 1–6 必需（Rust MSVC 链接器） |
| **Windows 10/11 SDK** | ✅ 就绪 | `10.0.26100.0` (`C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\rc.exe`) | 阶段 1–6 必需（Win32/DXGI/WGC/WASAPI） |
| **Node.js / npm** | ✅ 就绪 | `Node v26.13.0` (`C:\Program Files\nodejs\node.exe`, `npm.cmd`) | 前端 `web/` 构建必需（PowerShell 需调用 `npm.cmd` 避开 ExecutionPolicy） |
| **FFmpeg / FFprobe** | ✅ 就绪 | `ffmpeg-9.0.1-full_build` | 阶段 3 NAS Remux/字幕回归测试、阶段 5 音效转码 |
| **Python / Git / winget** | ✅ 就绪 | Python 3.12 / Git 2.56 / `winget.exe` | 脚本分析、版本控制、包管理 |
| **Rust (`rustup` / `rustc` / `cargo`)** | ✅ 就绪 | `rustc 1.100.1` / `cargo 1.100.1` (`$env:LOCALAPPDATA\Rust`，已自动链接 `%VSINSTALLDIR%` MSVC 与 WinSDK 10.0.26100.0，实测编译 `wasapi-capture.rs` 通过) | 阶段 1–6 必需（`x86_64-pc-windows-msvc`） |
| **Go (`go`)** | ❌ 缺失 | 未在 `PATH` 找到 | 仅阶段 5 裁剪 `livekit-server.exe` 时需要（阶段 1–4 不需要） |

---

## 2. 冻结的体积基线（Electron 36.9.5）

| 指标口径 | 冻结实测值 | 精确字节数 | 阶段 4 目标（≤ 1/4） | 阶段 5 目标 |
|---|---:|---:|---:|---:|
| **解包逻辑体积（Logical Size）** | **403.66 MB** | `423,272,239 bytes` | **≤ 100.92 MB** (`105,818,059 bytes`) | **~47–64 MB** |
| **NTFS 物理占盘（Size on Disk, 4KB 簇）** | **415.32 MB** | `435,499,008 bytes` | ≤ 102 MB（开启 LZX 后 ~45–55 MB） | ~25–38 MB（LZX） |
| **解包文件总数** | **4,508 个** | — | ~35 个 | ~35 个 |
| 其中 `server-bundle` 簇碎片浪费 | 逻辑 30.59 MB → 占盘 42.04 MB | 额外浪费 **+11.45 MB**（4,404 个小文件） | **0 MB（并入单 exe）** | **0 MB** |
| **便携发布 ZIP 体积** | **176.27 MB** | `184,836,798 bytes` | ~45–55 MB | ~25–35 MB |

---

## 3. 冻结的高刷游戏投屏性能基线（2026-12-08 实测归档）

数据直接取自本仓库 `data/game-share-bench/` 实测记录，作为阶段 2 WebView2 原生采集管线的硬验收对照组：

### 3.1 受控 D3D11 游戏窗口（`data/game-share-bench/auto-results.json`）

| 测试组 | 游戏 FPS | 帧时间 P95 | 帧时间 P99 | 接收端 FPS | 丢帧 | 分辨率 | 实际编码器 | 单帧编码耗时 | 后台影院暂停 |
|---|---:|---:|---:|---:|---:|---|---|---:|---|
| 无投屏基线 (`game alone`) | 280 | 3.616 ms | 3.718 ms | — | — | — | — | — | — |
| Electron `autocodec` (H.265) | 280 | 3.647 ms (+0.031 ms) | 3.727 ms (+0.009 ms) | 56.1 | 0 | 1920×1080 | `MediaFoundationVideoEncodeAccelerator` | 3.5 ms | `paused=true, attached=false, glClears=0` |

### 3.2 CS2 300fps VProf 对照（`engine-alone.txt` vs `engine-patched.txt`）

| 测试组 | 统计帧数 | FPS Avg | FPS P1 | FrameTotal（All / Active） |
|---|---:|---:|---:|---|
| CS2 单独运行 (`engine-alone.txt`) | 6,363 | 299.8 | 296.2 | 3.34 ms / 3.38 ms |
| CS2 + Electron 投屏 (`engine-patched.txt`) | 14,572 | 299.7 | 298.7 | 3.34 ms / 3.35 ms |

> **阶段 2 验收红线**：WebView2 + 原生 DXGI/WGC 采集在同等 1080p60 H.265 硬编测试下，受控 D3D11 P99 增幅与单帧编码耗时不得明显劣于上述基线（且 `encoder` 必须保持硬件 `MediaFoundation`，不可回退到 `OpenH264` 软编，且 `glClears = 0`）。

---

## 4. 进入阶段 1 前的唯一环境补齐项

本机已有 `%VSINSTALLDIR%`（MSVC）与 `Windows SDK 10.0.26100.0`，只需安装 **Rust (`x86_64-pc-windows-msvc`)**：

```powershell
# 方案 A：默认安装到用户目录（%USERPROFILE%\.cargo & .rustup）
winget install -e --id Rustlang.Rustup

# 方案 B：如需自定义工具链目录，先设环境变量再安装
# [Environment]::SetEnvironmentVariable("RUSTUP_HOME", "$env:LOCALAPPDATA\Rust\rustup", "User")
# [Environment]::SetEnvironmentVariable("CARGO_HOME",  "$env:LOCALAPPDATA\Rust\cargo",  "User")
```

安装完成后执行一次验证即可进入阶段 1：

```powershell
rustc --version
cargo --version
rustup target list --installed   # 确认包含 x86_64-pc-windows-msvc
```
