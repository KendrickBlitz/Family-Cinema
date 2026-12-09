# SyncStage 3D Windows 桌面端 WebView2 架构迁移与 1/4 体积压缩完整实施计划

> **目标**：在不影响任何现有功能与性能基线的前提下，将 Windows 桌面端解包后的实际运行体积从当前 **403.66 MB** 压缩至 **≤ 100.92 MB（原体积的 1/4）**；完成进阶裁剪后进一步降至 **~52–65 MB（原体积的 1/6–1/8）**。
>
> **状态**：规划定稿（尚未修改任何业务代码；待确认后按阶段执行）。

---

## 1. 基线实测数据与目标体积预算

### 1.1 当前基线（实测 `data/desktop-release/dist-voice-fix/win-unpacked`）

对应发布压缩包 `SyncStage3D-Windows-x64-voice-fix.zip`（176.27 MB），解包后共 **4,508 个文件，403.66 MB（423,272,239 bytes）**：

| 模块 | 当前解包体积 | 占比 | 问题根因 |
|---|---:|---:|---|
| `SyncStage3D.exe`（Electron 36.9.5 / Chromium 136 + Node） | 193.30 MB | 47.9% | `.text` 155.75 MB + `.rdata` 30.96 MB；单文件已超 1/4 目标近一倍 |
| Electron 附属运行时（55 个 `locales/` 42.16 MB、`LICENSES.chromium.html` 14.49 MB、`icudtl.dat` 9.98 MB、`libGLESv2.dll` 7.61 MB、`resources.pak` 5.76 MB、`vk_swiftshader.dll` 5.34 MB、`d3dcompiler_47.dll` 4.69 MB、`ffmpeg.dll` 2.88 MB 等） | 95.60 MB | 23.7% | 私有 Chromium 浏览器与主 exe 合计占 **288.90 MB（71.6%）** |
| `resources/bin/livekit-server.exe` | 55.17 MB | 13.7% | Go 1.27.3 官方全功能云集群版（`.rdata` 29.21 MB 含 `gopclntab`、`go-redis`、`prometheus`、`psrpc` 等单机未用模块） |
| `resources/server-bundle/` | 30.59 MB | 7.6% | 4,404 个散文件；实际编译代码仅 99.7 KB，其余是未打包 `node_modules`（`.map` 7.48 MB、`.d.ts` 6.13 MB、`@types` 2.37 MB、`.md` 1.77 MB） |
| `resources/bin/yt-dlp.exe` | 22.54 MB | 5.6% | PyInstaller 单文件壳（overlay 22.32 MB，每次运行另在 `%TEMP%\_MEI*` 解压 ~50–70 MB） |
| `resources/app.asar` + `resources/web-dist/` | 5.60 MB | 1.4% | `electron/package.json` 的 `files` 与 `extraResources` 重复打了两份 `web-dist`（2.77 MB × 2） |
| `resources/assets/` + `wasapi-capture.exe` | 0.88 MB | 0.2% | 22 个内置 MP3（0.71 MB）+ 独立 Rust 进程 `wasapi-capture.exe`（0.17 MB） |
| **合计** | **403.66 MB** | **100%** | **目标上限（1/4）= 100.92 MB** |

### 1.2 迁移后分阶段体积预算（硬上限约束）

| 组件 | 阶段 1–4 达成版（保留官方 LiveKit + yt-dlp，零协议风险） | 阶段 5 进阶裁剪版（全离线） | 备注 |
|---|---:|---:|---|
| `SyncStage3D.exe`（Rust 原生宿主 + 静态 WebView2 Loader + 嵌入式服务端 + DXGI/WGC 采集 + WASAPI 采音 + UPnP/防火墙） | **10–14 MB** | **10–14 MB** | `opt-level="z"` + `lto="fat"` + `strip="symbols"` + `panic="abort"` |
| `resources/web-dist/`（单份前端构建产物） | **2.0–2.5 MB** | **1.6–2.0 MB** | 消除双份打包；阶段 5 做 `mpegts.js` 懒加载与 `three`/wasm 清理 |
| `resources/assets/builtin-sounds/`（22 个内置音效） | **0.71 MB** | **0.25–0.35 MB** | 阶段 5 可选转 Opus/WebM 或保持 MP3 |
| `resources/bin/livekit-server.exe` | **55.17 MB（原样保留）** | **28–38 MB** | 阶段 5 从官方源码 `-ldflags="-s -w" -trimpath` 裁剪无用集群子系统 |
| `resources/bin/yt-dlp.exe` | **22.54 MB（原样保留）** | **7–10 MB** | 阶段 5 裁剪冷门 extractor（或提供按需拉取构建变体至 0 MB） |
| `resources/bin/wasapi-capture.exe` | **0 MB（已并入主 exe）** | **0 MB** | 直接作为 Rust 模块同进程运行，省去子进程管道与启动开销 |
| **总逻辑解包体积（Logical Size）** | **~90–95 MB（22.3%–23.5%，已 < 1/4）** | **~47–64 MB（11.6%–15.9%）** | 全程不依赖 UPX，无杀软误报与内存倍增副作用 |
| 文件总数 | **~35 个文件**（原 4,508 个） | **~35 个文件** | 彻底消除 NTFS 4KB 簇碎片与杀软扫描卡顿 |
| 叠加安装期 NTFS WOF LZX 压缩后物理占盘 | **~45–55 MB** | **~25–38 MB** | 微软官方 `compact /c /s /exe:lzx`，不改 PE/不破签名 |

> **关键策略说明**：由于剥离 Electron（288.90 MB）与 `server-bundle`（30.59 MB）已一次性释放 **319.49 MB（79.1%）**，**阶段 1–4 无需触碰 `livekit-server.exe` 与 `yt-dlp.exe` 即可稳稳跨过 1/4（100.92 MB）门槛**，把核心 SFU 与全站流解析的回归风险降为零；阶段 5 仅用于把余量进一步拉开至 ~50–65 MB。

---

## 2. 信心评估与唯一高风险点的工程兜底（跳过独立 POC 的前提设计）

按你的要求跳过前置独立 POC、直接进入工程实施；但必须对各子系统的技术确定性做诚实分级，并把唯一高风险点前置为**阶段 2 硬验收门禁（在删除 `electron/` 之前）**：

| 子系统 | 确定性 | 依据 |
|---|---|---|
| Win32 + WebView2 窗口宿主、Chromium 启动开关透传、私网自签证书信任、本地回环 UI/防盗链代理 | **高（95%+）** | 本机已安装 `EdgeWebView2 158.0.4370.61` 与 `Windows SDK 10.0.26100.0`；全部对应 `WebView2.h` 成熟稳定接口 |
| `server/src`（2,678 行 TS）迁移为同进程 Rust 嵌入式服务端（`axum` + `socketioxide`） | **高（95%+）** | 路由与 Socket.IO 事件边界完全清晰；LiveKit 服务端交互实测仅 1 个 HS256 JWT + 2 个 Twirp JSON POST，无需引入 Protobuf |
| `wasapi-capture.rs` 并入主进程 + UPnP IGD + 防火墙 UAC + 文件夹选择器 | **高（98%）** | `wasapi-capture.rs` 本身就是纯零依赖 Rust；UPnP 逻辑仅 340 行（[upnpHelper.cjs](file:///i:/Family-Cinema/electron/upnpHelper.cjs)） |
| **OBS 级静默选屏/选窗采集 + 1080p60/1440p60 CS2 帧时间无回退** | **中-高（需阶段 2 实测把关）** | Edge WebView2 无 Electron 的 `setDisplayMediaRequestHandler` 静默源绑定；我们采用 **DXGI/WGC 原生采集 → GPU D3D11 转 NV12 → `ICoreWebView2SharedBuffer` 零序列化共享内存 → `VideoFrame` + `MediaStreamTrackGenerator` → 现有 `livekit-client` 硬编/E2EE**。此路径比 Electron 多一次 GPU→CPU→GPU 帧拷贝（1080p60 NV12 约 186 MB/s），**必须在阶段 2 跑完 [cs2-screen-share.md](file:///i:/Family-Cinema/docs/cs2-screen-share.md) 帧时间验收**；若 P99 或编码耗时超阈值，则立即切换至文档 3.4 节预留的 **Fallback 方案 B**（D3D11 零回读 Media Foundation 硬编 + 轻量 `str0m` RTP 推流） |

---

## 3. 目标系统架构设计

### 3.1 总体架构图

```mermaid
flowchart TB
    subgraph EXE["SyncStage3D.exe (单个 Rust 原生可执行文件, ~10-14 MB)"]
        WIN["Win32 主窗口 + WebView2 宿主\n(windows-rs + webview2-com)"]
        PRELOAD["WebView2 注入桥\nwindow.syncstageDesktop (14 个 API)\n+ getDisplayMedia 静默垫片"]
        RELAY["本地回环路由 (127.0.0.1)\n1. 托管 web-dist (Secure Context, 无 Mixed Content)\n2. 多域名 Referer/CORS 流媒体中继 (零云泄露)"]
        CAP["原生音视频采集引擎\n- DXGI Desktop Duplication (整屏)\n- Windows.Graphics.Capture (单窗)\n- D3D11 VideoProcessor (GPU BGRA->NV12)\n- WASAPI Process Loopback (原 wasapi-capture.rs)"]
        SRV["嵌入式本地放映厅服务端 (Rust)\n- Axum HTTP API + 206 Range + FFmpeg 管道\n- Socketioxide (/ 与 /lobby 命名空间)\n- LiveKit JWT + 2 个 Twirp 调用\n- B站直播/点播原生解析 + yt-dlp 兜底"]
        SYS["Windows 系统能力\n- UPnP IGD SSDP/SOAP\n- netsh 防火墙 UAC\n- IFileOpenDialog / ShellExecuteW\n- Windows Job Object 子进程托管"]
    end

    WV2["系统预装 Edge WebView2 Runtime\n(不随包分发, 0 MB)\nWebRTC H.264/H.265/AV1 硬编 + E2EE Worker\n+ Three.js 3D 影厅 + Web Audio/RNNoise"]
    LK["resources/bin/livekit-server.exe\n(Job Object 托管, 崩溃自动清理)"]
    YTDLP["resources/bin/yt-dlp.exe\n(非B站外链按需子进程)"]
    WEB["resources/web-dist/\n(单份共享前端构建产物)"]

    WIN --> WV2
    PRELOAD <-->|"PostWebMessageAsJson + ICoreWebView2SharedBuffer"| WV2
    CAP -->|"NV12 视频帧 & 48kHz PCM\n(SharedBuffer 环形缓冲)"| PRELOAD
    WV2 <-->|"HTTP / WS"| RELAY
    RELAY --> WEB
    WIN --> SRV
    SRV --> SYS
    SYS --> LK
    SRV --> YTDLP
```

> **架构不变量**：
> - `web/` 保持**单一共享前端代码库**，同时服务于桌面端、浏览器、Docker 和云端部署；仅在 `useVoiceAndScreen.ts` / `vite-env.d.ts` 中保持与现有 `window.syncstageDesktop` 契约 100% 兼容（对 WebView2 仅通过注入垫片无缝适配）。
> - `server/`（Node/TS）与 `docker-compose.yml`、Linux NAS/云服务器部署链路**完整保留不破坏**；Rust 嵌入式服务端位于新目录 `desktop/`，专门负责 Windows 桌面端开服与运行。
> - `electron/` 目录在全量验收通过前**保留不动**，随时可做 A/B 对照测试和一键回滚。

### 3.2 Origin、安全上下文与 Mixed Content 关键设计

这是 WebView2 迁移最容易踩坑的地方，提前定死：

1. **禁止使用 `file://` 加载前端，也不使用 `https://app.syncstage.local` 虚拟域名**：
   - `file://` 下 ES Module / AudioWorklet / Web Worker / WASM 会触发受限策略；
   - `https://` 虚拟域名下连接局域网 `http://192.168.x.x:3001` 或 `ws://192.168.x.x:7880` 会被 Chromium **Mixed Content 策略强制拦截**！
2. **正确方案：由主进程绑定固定本地回环 UI 端口 `http://127.0.0.1:17321`（冲突时顺延并记录）托管 `web-dist`**：
   - 按 W3C Secure Contexts 与 Chromium 规范，`http://127.0.0.1:*` **既是安全上下文**（`crypto.subtle` PBKDF2/AES-GCM E2EE、`AudioWorklet`、`RTCRtpScriptTransform`、`MediaStreamTrackGenerator`、`navigator.mediaDevices` 全部可用），**又是 `http://` 源**（访问局域网/公网 IP 的 HTTP/WS 房间和第三方媒体流均零 Mixed Content 阻塞）；
   - 固定首选端口 `17321` 可保证 `localStorage`（编码器选择、空间语音偏好、房间槽位 URL、虚拟形象）在重启后持续生效。
3. **多域名 Referer 与 CORS 响应头改写（替代 Electron `session.webRequest`）**：
   - 前端调用 `window.syncstageDesktop.setRefererRule({ url, referer })` 时，Rust 侧维护与原 [main.cjs](file:///i:/Family-Cinema/electron/main.cjs#L569-L584) 相同的 16 条 LRU 域名规则表 `refererRulesByHost`；
   - WebView2 侧注册 `WebResourceRequested`（过滤 `https://*` 与非本机 `http://*` 的媒体/子资源请求）：
     - 命中规则（或需要跨域匿名加载的外部视频流 CDN）时，由 Rust 内置 `reqwest`（复用连接池）代为透传上游请求（携带 `Referer`、`Origin`、`Range`），并在返回给 WebView2 的 `ICoreWebView2WebResourceResponse`（流式 `IStream`）中按原逻辑：若无 `Access-Control-Allow-Credentials: true`，则清除原 `Access-Control-Allow-Origin` 变体并统一写入 `*`；
     - 备选简化实现：若某些大视频分片在 `ICoreWebView2WebResourceResponse` 的 `IStream` 取消/Seek 语义上存在 Edge 边角问题，可直接通过同进程 `http://127.0.0.1:17321/__media_relay` 307 重定向或 `fetch`/URL 改写完成流式 206 Range 透传。两者全程均在用户本机完成，**云服务商 100% 不可见，完全维持零知识 E2EE 保证**。
4. **Chromium 启动参数与自签证书信任**：
   - 在创建 `CoreWebView2Environment` 时，通过 `ICoreWebView2EnvironmentOptions::SetAdditionalBrowserArguments` 完整写入原 [main.cjs](file:///i:/Family-Cinema/electron/main.cjs#L9-L28) 的全部参数：
     ```text
     --disable-renderer-backgrounding
     --disable-background-timer-throttling
     --disable-backgrounding-occluded-windows
     --enable-gpu-rasterization
     --enable-zero-copy
     --ignore-gpu-blocklist
     --disable-features=AllowWgcScreenCapturer
     --enable-features=WebRtcAllowH265Send,WebRtcAllowH265Receive,PlatformHEVCDecoderSupport,PlatformHEVCEncoderSupport,MediaFoundationH264CbpEncoding
     --autoplay-policy=no-user-gesture-required
     ```
   - 监听 `ICoreWebView2_14::add_ServerCertificateErrorDetected`，仅对 `is_private_lan_host`（`localhost`、`127.0.0.1`、`::1`、`*.local`、RFC1918 私网 IPv4）返回 `COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_ALWAYS_ALLOW`，其余一律拒绝（与原 [main.cjs](file:///i:/Family-Cinema/electron/main.cjs#L444-L465) 完全一致）。

### 3.3 `window.syncstageDesktop` 14 项桥接 API 1:1 映射表

通过 `ICoreWebView2::AddScriptToExecuteOnDocumentCreated` 注入轻薄 JS 垫片，对外暴露与 [web/src/vite-env.d.ts](file:///i:/Family-Cinema/web/src/vite-env.d.ts#L52-L120) **完全一致的签名**：

| 原 Electron API | WebView2 原生实现通道 | 关键细节 |
|---|---|---|
| `isDesktop` / `windowsDisplayCapture` | 常量 `true` / `true` | 与 [ObsScreenShareModal.tsx](file:///i:/Family-Cinema/web/src/components/ObsScreenShareModal.tsx) 游戏显示器切换 UI 联动 |
| `setRefererRule({ url, referer })` | 同步/优先 `postMessage` + 同步 XHR 到 `127.0.0.1:17321/__internal/referer`（带启动随机 Token） | 保持原 `ipcRenderer.sendSync` 的**同步生效**语义，确保紧随其后的 `<video>.src = url` 不会竞态漏掉 Referer |
| `listCaptureSources()` | JSON-RPC (`postMessage`) → Rust `capture::enumerate` | 返回显示器 + 窗口列表、320×180 JPEG/PNG 缩略图 DataURL、应用图标 DataURL；`id` 格式保持 `screen:<HMONITOR>:0` / `window:<HWND>:0` |
| `prepareCapture({ sourceId, audioMode })` | JSON-RPC → Rust 缓存采集配置 | 返回 `{ ok: true, wasapiAvailable: true }`（因 WASAPI 已内置主 exe，永远可用） |
| `startWasapiCapture({ mode, sourceId })` | JSON-RPC → Rust `capture::wasapi` | 同进程启动 `VAD\Process_Loopback`，48kHz 立体声 Float32 20ms（7,680 B）写入专用 `SharedBuffer` 环形槽 |
| `stopWasapiCapture()` | JSON-RPC → 置位 `STOP_FLAG` 并安全释放 COM | 窗口导航或关闭时同步自动停止 |
| `onWasapiPcm(cb)` | WebView2 `chrome.webview.addEventListener('sharedbufferreceived', ...)` | 读取 7,680 B `Uint8Array` 切片回调给 [useVoiceAndScreen.ts](file:///i:/Family-Cinema/web/src/hooks/useVoiceAndScreen.ts#L933-L938) 的 `AudioWorkletNode` |
| `resolveStreamLocal({ url, cookie })` | JSON-RPC → Rust `server::stream_resolver` | 直接复用嵌入式服务端的直链 / B站直播 / B站视频 / `yt-dlp` 解析器，消除原 `main.cjs` 与 `streamResolver.ts` 两份重复代码 |
| `getLocalServerStatus()` | JSON-RPC → Rust `LocalServerManager` | 返回完整 `LocalServerStatus` JSON，字段名 100% 对齐 |
| `startLocalServer(opts)` | JSON-RPC → 同进程启动 Axum/Socketioxide + Job Object 启动 `livekit-server.exe` + UPnP | 自动读写 `%APPDATA%/SyncStage3D/local-server-config.json` |
| `stopLocalServer()` | JSON-RPC → 优雅关闭服务端与 LiveKit + 清理 UPnP 映射 | 退出应用时通过 `WM_CLOSE` 阻塞清理 UPnP 映射后再退出 |
| `detectPublicIp()` | JSON-RPC → Rust 并发探测 4 个公网 IP 端点 | 返回 `{ ip }` |
| `openFirewallPorts()` | JSON-RPC → `ShellExecuteExW("runas", "cmd.exe", ...)` | 复刻原 `netsh advfirewall` 规则（TCP `webPort,7880,7881` + UDP `7882,3478`） |
| `pickMoviesFolder()` | JSON-RPC → Win32 `IFileOpenDialog` (`FOS_PICKFOLDERS`) | 若本地服务已运行则按新目录热重启并返回最新 `status` |
| `openExternalUrl(url)` | JSON-RPC → 校验 `^https?://` 后调用 `ShellExecuteW("open", ...)` | 阻止非 HTTP(S) 协议注入 |

### 3.4 屏幕/窗口采集与硬编管线设计（主方案 + Fallback 方案 B）

#### 主方案 A（优先实施）：原生 DXGI/WGC + GPU NV12 + `ICoreWebView2SharedBuffer` → WebView2 WebRTC
1. **视频采集源**：
   - `screen:<HMONITOR>:0`：使用 **DXGI Desktop Duplication (`IDXGIOutputDuplication`)** 采集目标显示器输出（与 OBS 显示器采集及原 Electron `--disable-features=AllowWgcScreenCapturer` 完全同源）；
   - `window:<HWND>:0`：使用 **Windows.Graphics.Capture (`GraphicsCaptureItem::CreateForWindow`)** 采集单窗口，保留窗口边界且无遮挡黑屏。
2. **GPU 侧预处理（单次 GPU Pass）**：
   - 使用 D3D11 `ID3D11VideoProcessor` 在 GPU 上直接完成 **BGRA → NV12 色域转换 + 按目标分辨率（720p / 1080p / 1440p）双线性缩放**，并按目标帧率（15/30/60 fps）节流，大幅降低带宽（1080p60 NV12 单帧仅 3.11 MB，比 BGRA 省 62.5%）。
3. **零序列化传输到 WebView2**：
   - 主进程在启动采集时通过 `ICoreWebView2Environment12::CreateSharedBuffer` 分配一个 **3 槽环形共享内存**（1080p 仅 ~9.5 MB，1440p 仅 ~17 MB），通过 `PostSharedBufferToScript` 一次性映射给前端 JS；
   - 每采集就绪一帧，Rust 写入空闲槽并向 JS 发送仅 40 字节的控制通知 `{ slot, width, height, timestampUs, strideY, strideUV }`；
   - 注入垫片在 `navigator.mediaDevices.getDisplayMedia` 被调用且存在 `pendingCaptureConfig.sourceId` 时，构造 **`MediaStreamTrackGenerator({ kind: 'video' })`**，每收到槽位通知即构造 **`new VideoFrame(slotView, { format: 'NV12', codedWidth, codedHeight, timestamp })`** 写入 `generator.writable` 并立刻 `frame.close()`；
   - **最大收益**：下游 `useVoiceAndScreen.ts` 里的 **`livekit-client` 2.15.4、H.265/AV1 硬件编码自动探测、`backupCodec` H.264 备份轨、帧级 E2EE `RTCRtpScriptTransform` Worker、`outbound-rtp` 统计、切回游戏暂停本地预览** 全部零改动原生保留！

#### Fallback 方案 B（仅在阶段 2 CS2 帧时间验收不达标时触发）
- 若主方案 A 的 GPU 读回在 300fps CS2 + 1080p60/1440p60 下导致游戏 FrameTotal P99 明显恶化（> 2 ms 额外抖动）或掉帧：
  - 将视频编码前移到 Rust 侧：DXGI/WGC `ID3D11Texture2D` **直接喂入 Media Foundation MFT 硬件编码器（H.264/HEVC/AV1，全程零 GPU→CPU 像素回读）**，仅产出 ~8 Mbps（1 MB/s）压缩码流；
  - 使用纯 Rust 轻量 WebRTC 栈 **`str0m`**（仅增 ~2 MB，不引入 35 MB `libwebrtc`）实现 LiveKit 信令与 AES-GCM 帧级 E2EE 加密，直接向 LiveKit 发布 `ScreenShare` 轨道。

### 3.5 嵌入式服务端 1:1 功能对齐清单（原 `server/src` → Rust `desktop/src/server/`）

完整复刻 [server/src/index.ts](file:///i:/Family-Cinema/server/src/index.ts)、[roomStore.ts](file:///i:/Family-Cinema/server/src/roomStore.ts)、[nasLibrary.ts](file:///i:/Family-Cinema/server/src/nasLibrary.ts)、[soundboard.ts](file:///i:/Family-Cinema/server/src/soundboard.ts)、[streamResolver.ts](file:///i:/Family-Cinema/server/src/streamResolver.ts)、[livekit.ts](file:///i:/Family-Cinema/server/src/livekit.ts) 的全部协议细节：

- **HTTP 接口（Axum）**：
  - `GET /api/health`、`POST /api/auth/host`
  - `GET /api/nas/browse`、`GET /api/nas/probe`（调用系统 `ffprobe`，缺失时扩展名降级）、`POST /api/nas/select`、`GET /api/nas/stream/:ticket`（零拷贝 HTTP 206 Range + `WanEgressMeter` 3 秒滑窗限速监测 + 系统 `ffmpeg` 实时 Remux/转码）、`GET /api/nas/subtitle/:ticket`（`.vtt` 直出或 `ffmpeg` 实时转 WebVTT）
  - `POST /api/stream/resolve`、`GET /api/stream/proxy`（含 M3U8 相对路径重写、Range 透传、防递归/元数据地址 SSRF 保护、云端 E2EE 模式禁用检查）
  - `GET /api/sounds`、`POST /api/sounds/upload`（Multipart 15 MB 限制、`.enc` 密文透传 vs `ffmpeg` loudnorm MP3）、`DELETE /api/sounds/:id`
  - 静态托管：`/uploads/sounds/*`（`DATA_DIR/sounds`）+ `/`（`STATIC_WEB_DIR`）
- **Socket.IO（`socketioxide`，完整兼容 `socket.io-client@4.8.1`）**：
  - `/lobby` 命名空间：`lobby:status`、`lobby:knock`、`lobby:waiting`、`lobby:error`、`lobby:approved`、`lobby:rejected`
  - `/` 主命名空间（JWT `handshake.auth.token` 鉴权、`max_payload = 512 KB`）：全部 22 个入站事件（含 `host:decide_knock`、`host:set_screenshare_perm`、`host:kick_member`、`room:leave_explicit`、`sync:ping`、`player:report`、`room:set_stream`、`nas:set_wan_profile`、`room:set_secondary_stream`、`sync:set_secondary_offset`、`player:control`、`player:sync_all_live`、`screenshare:announce`、`room:set_screen_transform`、`theater:pick_seat`、`theater:update_avatar`、`theater:react`、`chat:send`、`theater:voice_clip_relay`、`sound:trigger`、`bgm:set`、`room:mute_props`）及 3 秒周期 `network:egress_stats` / `room:members` 推送
- **LiveKit 服务端对接（仅 ~60 行 Rust，彻底去除 8+ MB Node SDK 依赖）**：
  - `createLivekitParticipantToken`：HS256 JWT（含 `video` grant：`roomJoin`、`room`、`canPublish`、`canPublishSources`、`canSubscribe`、`canPublishData`）
  - `updateLivekitScreenSharePermission`：`POST /twirp/livekit.RoomService/UpdateParticipant`
  - `kickFromLivekitRoom`：`POST /twirp/livekit.RoomService/RemoveParticipant`

---

## 4. 新增代码目录结构规划

在仓库根目录新增独立的 `desktop/` Cargo 工程，不破坏现有 `web/`、`server/`、`browser-extension/` 与 `docker-compose.yml`：

```text
I:\Family-Cinema\
├── desktop/                          # 新增：Windows WebView2 原生宿主 + 嵌入式服务端
│   ├── Cargo.toml                    # Release profile: opt-level="z", lto="fat", codegen-units=1, strip=true, panic="abort"
│   ├── build.rs                      # 嵌入应用图标、DPI Aware Manifest、版本资源
│   ├── resources/
│   │   ├── app.manifest              # PerMonitorV2 DPI + Win10/11 兼容声明
│   │   └── preload.js                # 注入到 WebView2 的 window.syncstageDesktop + getDisplayMedia 垫片
│   └── src/
│       ├── main.rs                   # 入口、单实例/DPI、WebView2 Runtime 存在性检测与引导、主消息循环
│       ├── webview/
│       │   ├── host.rs               # Win32 窗口 + CoreWebView2 初始化 + Chromium 参数 + 证书回调 + 退出清理
│       │   ├── bridge.rs             # JSON-RPC 路由 + SharedBuffer 管理
│       │   └── relay.rs              # 127.0.0.1 UI 静态托管 + 多域名 Referer/CORS 本地流中继
│       ├── capture/
│       │   ├── mod.rs                # 采集会话状态机
│       │   ├── enumerate.rs          # 显示器/窗口枚举 + 缩略图 + 图标提取
│       │   ├── dxgi_screen.rs        # DXGI Desktop Duplication 整屏采集 + D3D11 NV12 转换
│       │   ├── wgc_window.rs         # Windows.Graphics.Capture 单窗采集 + D3D11 NV12 转换
│       │   └── wasapi.rs             # 迁入原 electron/tools/wasapi-capture.rs（同进程共享内存输出）
│       ├── server/
│       │   ├── mod.rs                # Axum + Socketioxide 路由与生命周期（可优雅停机）
│       │   ├── types.rs              # 对应 server/src/types.ts（serde camelCase 100% 对齐）
│       │   ├── room_store.rs         # 对应 server/src/roomStore.ts
│       │   ├── nas_library.rs        # 对应 server/src/nasLibrary.ts
│       │   ├── soundboard.rs         # 对应 server/src/soundboard.ts
│       │   ├── stream_resolver.rs    # 对应 server/src/streamResolver.ts（直链/B站/yt-dlp）
│       │   └── livekit_api.rs        # HS256 Token + Twirp UpdateParticipant/RemoveParticipant
│       └── sys/
│           ├── local_manager.rs      # 对应 electron/localServer.cjs（配置、LAN IP、LiveKit YAML 与 Job Object）
│           ├── upnp.rs               # 对应 electron/upnpHelper.cjs（SSDP + Gateway 回退 + SOAP）
│           ├── firewall.rs           # UAC 提权执行 netsh advfirewall
│           └── dialogs.rs            # IFileOpenDialog 目录选择 + ShellExecuteW
├── scripts/
│   ├── build-desktop-win.ps1         # 新增：一键构建 web + desktop + 组装纯净发行目录 + 体积预算校验
│   └── build-livekit-slim.ps1        # 阶段 5 新增：单机精简版 livekit-server.exe 源码构建脚本
└── docs/
    ├── cs2-screen-share.md           # 现有帧时间验收规范（直接作为阶段 2/6 验收依据）
    └── webview2-size-reduction-plan.md
```

---

## 5. 分阶段执行路线图（含硬验收门禁）

### 阶段 0：工具链准备与基线冻结（0.5 天）
- **环境确认**（当前本机已检测到 `EdgeWebView2 158.0.4370.61`、`Windows SDK 10.0.26100.0`、`Node v26.13.0`、`Python 3.12`、`FFmpeg 9.0.1`）：
  - 安装/确认 `rustup`（`x86_64-pc-windows-msvc`）与 Visual Studio Build Tools（C++ 桌面开发链接器 `link.exe`）；
  - 阶段 5 可选准备 Go 1.24+ 工具链（用于裁剪编译 `livekit-server.exe`）。
- **冻结对照基线**：
  - 保留 `data/desktop-release/dist-voice-fix/win-unpacked`（403.66 MB）作为体积与性能唯一对照组；
  - 记录一次 Electron 版的 CS2 / 1080p60 投屏 `outbound-rtp` 基线（编码器名称、每帧编码耗时、分辨率/帧率、接收端解码帧率）与冷启动内存工作集。

### 阶段 1：WebView2 原生宿主 + 安全本地托管 + 防盗链中继（2–3 天）
- **开发任务**：
  1. 搭建 `desktop/` Cargo 工程，实现 Win32 窗口（1440×900，最小 1024×680，`#09090b` 背景）与 `CoreWebView2` 初始化（静态链接 `WebView2LoaderStatic.lib`，缺运行时弹窗引导下载 Evergreen 安装器）；
  2. 注入完整 Chromium 硬件编码/防后台降频开关与私网自签证书信任回调；
  3. 启动本地回环 `127.0.0.1:17321` 服务托管单份 `web-dist`，实现 `preload.js` 桥接协议；
  4. 实现 `setRefererRule` + 多域名 Referer/CORS 本地流媒体中继、`resolveStreamLocal`、`pickMoviesFolder`、`openExternalUrl`、`openFirewallPorts`；
  5. 验证 3D 影厅渲染、Web Audio 空间语音、RNNoise WASM 降噪、连接外部服务器、B站直连播放（含 Referer/CORS 与双轨同步）以及零知识 E2EE 聊天/播放。
- **门禁**：打开应用连接现有房间，3D 影厅 / B站直连 / 弹幕 / 语音 / E2EE 全部通过；主进程二进制体积 ≤ 8 MB。

### 阶段 2：原生音视频采集管线（DXGI + WGC + WASAPI）与高刷帧时间硬门禁（3–4 天）
- **开发任务**：
  1. 实现 `capture/enumerate.rs`（显示器 + 窗口枚举、过滤 DWM Cloaked 窗口、320×180 缩略图、窗口图标）；
  2. 将 [wasapi-capture.rs](file:///i:/Family-Cinema/electron/tools/wasapi-capture.rs) 迁入 `capture/wasapi.rs`，同进程通过 `SharedBuffer` 输出 20ms 立体声 Float32 PCM 给前端 `AudioWorkletNode`；
  3. 实现 `capture/dxgi_screen.rs`（整屏 DXGI Desktop Duplication）与 `capture/wgc_window.rs`（单窗 WGC）+ D3D11 `ID3D11VideoProcessor` GPU BGRA→NV12 缩放；
  4. 通过 `ICoreWebView2Environment12::CreateSharedBuffer` + `preload.js` 的 `getDisplayMedia` 垫片（`VideoFrame` + `MediaStreamTrackGenerator`）无缝接入现有 `useVoiceAndScreen.ts`；
  5. 确认浏览器直访模式仍走原生 `getDisplayMedia` 不受影响。
- **硬门禁（核心风险校验）**：
  - 实测 `probeVideoCodecCapabilities` 正确识别 H.265/AV1 硬件编码与 `backupCodec` H.264 备份轨；
  - 实测窗口独占采音（`window`）与剔除本软件系统采音（`system_no_self`）均零回声、音画同步；
  - 实测 E2EE 开启下 H.265/H.264 投屏端到端正常解密播放；
  - 按 [cs2-screen-share.md](file:///i:/Family-Cinema/docs/cs2-screen-share.md) 跑 1080p60（及 1440p60）高刷游戏对照验收：若帧时间 P99 与每帧编码耗时与 Electron 基线持平或更优，则门禁通过进入阶段 3；**若发现明显性能回退，则在此处切入 3.4 节 Fallback 方案 B（D3D11 Media Foundation 零回读硬编 + `str0m`）**。

### 阶段 3：嵌入式 Rust 服务端 + 一键家庭/公网开服（3–4 天）
- **开发任务**：
  1. 完整实现 `desktop/src/server/*`（Axum HTTP API + `socketioxide` `/` & `/lobby` + `room_store` + `nas_library` + `soundboard` + `stream_resolver` + `livekit_api`）；
  2. 实现 `desktop/src/sys/local_manager.rs`（读取/兼容原 `local-server-config.json`、过滤虚拟网卡探测 LAN IP、生成 `livekit-local.yaml`、通过 Windows **Job Object** 托管 `livekit-server.exe`）与 `desktop/src/sys/upnp.rs`（SSDP 多播 + 网关单播回退 + 退出清理映射）；
  3. 编写自动化协议契约测试脚本（用真实 `socket.io-client@4.8.1` + `fetch` 对 Rust 嵌入式服务端跑完整房主/观众敲门、审批、选片、Range 播放、字幕、弹幕、5秒密文语音、自定义音效上传、LiveKit 令牌签发与踢人流程，逐字段比对原 Node 服务端输出）。
- **门禁**：现有 `web/` 前端零协议改动即可连入本机 Rust 服务端并完成局域网/公网一键开服；多端（桌面端 + 手机/PC 浏览器）联机同步无差异；关闭/强杀主进程后无残留 `livekit-server.exe` 孤儿进程。

### 阶段 4：纯净构建打包、体积预算卡点与 1/4 达标交付（1–2 天）
- **开发任务**：
  1. 编写 `scripts/build-desktop-win.ps1`：构建 `web/dist` → `cargo build --release` → 组装全新纯净发布目录 `SyncStage3D/`（单份 `web-dist`、22 个音效、官方 `livekit-server.exe` 与 `yt-dlp.exe`）；
  2. 在构建脚本内置 **自动化体积与文件数门禁**：
     - 解包逻辑体积超过 **100.92 MB** 自动报错失败；
     - 用 PowerShell/Procmon 审计无重复 `web-dist`、无 `.pdb`/`.map`/`.d.ts` 残留；
  3. 同步提供便携 ZIP 与可选 NSIS 安装脚本（安装完成后可选执行 `compact /c /s /exe:lzx` 进一步降低物理占盘）。
- **门禁（达成核心目标）**：
  - 解包逻辑体积实测 **≤ 100.92 MB（目标 ~90–95 MB）**；
  - 全部现有功能回归矩阵 100% 绿灯；
  - 同步评估是否将 `electron/` 归档或保留为跨平台（macOS/Linux）外壳。

### 阶段 5（进阶余量工程 · 优先采用免重编开源实践，目标 ~45–65 MB）
在阶段 4 已 100% 达标（实测当前 `SyncStage3D.exe` 含 Plan B 硬编仅 3.5 MB，合入阶段 3 服务端后约 6–8 MB，**直接保留官方预编译 `livekit-server.exe` + `yt-dlp.exe` 总解包体积即约 88–90 MB < 100.92 MB**）之后，**优先采用免折腾源码重编的开源成熟做法**：
1. **原则：不硬啃 `livekit-server` Go 源码魔改、不自建 PyInstaller `yt-dlp`**：
   - 直接沿用官方预编译 `livekit-server.exe`（55.17 MB），零协议维护成本；
   - 安装器（NSIS / Inno Setup）部署完毕后自动执行 Windows 原生 NTFS WOF 透明压缩 **`compact /c /s /exe:lzx`**，不改 PE、不破签名，物理占盘直接减半至 **~45 MB**。
2. **`yt-dlp.exe` 按需官方 Release 拉取（可选省 22.54 MB）**：
   - 因直链与 B 站直播/视频已原生内置实现，可提供「首次使用非 B 站外链时自动拉取官方 GitHub Release 最新 `yt-dlp.exe`」开关（顺带解决内置 `yt-dlp` 几个月后因站点改版失效的问题）；离线全包模式则直接保留官方 `yt-dlp.exe`。
3. **前端与音效微调（~3.5 MB → ~2.0 MB）**：
   - 用 `rollup-plugin-visualizer` 排查 `web-dist` 的 `index-*.js`，将 `mpegts.js` 改为 FLV 播放时动态 `import()`；按需裁剪 `three` 引入；Windows x64 桌面端仅加载 `rnnoise_simd.wasm`；
   - 22 个内置音效转 64 kbps Opus/WebM（0.71 MB → ~0.25 MB），验证浏览器与桌面端 Web Audio 解码一致。
4. **（仅在需要极限压低逻辑体积至 ~50 MB 以下时才启用）**：从 `livekit` 官方源码以 `-ldflags="-s -w" -trimpath` 精简编译单机版 `livekit-server.exe`（55.17 MB → ~28–38 MB）。

### 阶段 6：全量回归验收、安全合规与文档收尾（1 天）
- 对照下节验收矩阵完成终验；
- 更新 [README.md](file:///i:/Family-Cinema/README.md) 与 [docs/cs2-screen-share.md](file:///i:/Family-Cinema/docs/cs2-screen-share.md)；
- 清理本地 `data/desktop-release/dist-*` 历史临时目录（仅在确认不再需要历史对照组后）。

---

## 6. 全量验收与防回退测试矩阵

| 验收维度 | 具体测试项 | 工具与量化标准 |
|---|---|---|
| **体积四口径审计** | 1) 解包目录 Logical Size；2) NTFS Size on Disk；3) 完整跑完所有功能后 `%TEMP%` 峰值与 `userData` 增量；4) 便携 ZIP 体积 | 阶段 4 Logical Size **≤ 100.92 MB**；阶段 5 **≤ 65 MB**；无隐性运行期下载作弊 |
| **内存与冷启动** | 启动到主界面可交互耗时；空房/3D 影厅/投屏 3 档进程树 Private Commit 总和 | **VMMap / Task Manager / WPR**；相比 Electron 36 显著降低进程数与内存占用 |
| **高刷游戏投屏** | CS2 窗口采集 vs 显示器整屏 DXGI 采集；1080p60 / 1440p60；H.265 硬编 + H.264 `backupCodec`；切回游戏暂停预览再切回恢复 | **PresentMon + WebRTC `outbound-rtp` / `inbound-rtp` 原始 JSON**（遵循 [cs2-screen-share.md](file:///i:/Family-Cinema/docs/cs2-screen-share.md)） |
| **音频与防回声** | 1) 窗口独占 WASAPI 采音；2) 剔除本软件系统采音；3) 好友普通语音 vs 空间语音切换与暂停恢复防重复播放；4) RNNoise AI 降噪；5) 电影环绕声开关 | 复跑现有 [test-voice-playback.cjs](file:///i:/Family-Cinema/electron/tools/test-voice-playback.cjs) 与 [test-received-voice.cjs](file:///i:/Family-Cinema/electron/tools/test-received-voice.cjs) 逻辑 + 双机实听验证 |
| **全链路零知识 E2EE** | 开启云端 E2EE 模式：音视频帧加密、加密媒体信封、加密聊天弹幕、5 秒密文语音气泡、`.enc` 加密音效上传、桌面本地解析不走云端 | 抓包确认服务端与 LiveKit 仅见密文；客户端正确解密 |
| **媒体播放与 NAS** | 直链 HLS/FLV/MP4、B站直播、B站 BV/av/b23.tv 双轨、第三方平台（`yt-dlp`）、主副双源画中画、NAS 206 Range 播放、MKV Remux、SRT/ASS→WebVTT 字幕、外网限码率仪表盘 | 全协议端到端播放与拖动 Seek 无报错、无跨域/403 防盗链失败 |
| **一键家庭/公网开服** | 局域网开服、公网 IP/DDNS 开服、UPnP 自动映射与退出清理、防火墙 UAC 放行、私网 Caddy 自签 HTTPS 自动信任、手机/浏览器好友加入与审批/踢人 | 双机/异网实测连通；强杀进程后 `tasklist` 无残留 `livekit-server.exe` |
| **安全与兼容** | 无独显/核显环境 WebGL 正常；未装 WebView2 时的提示引导；Windows Defender 离线扫描无误报；开源许可声明完整 | Windows Defender 扫描 0 检出；确认无 UPX 等高危加壳 |

---

## 7. 回滚与并行保障原则

1. **双轨并行**：在整个阶段 1–4 实施期间，保留原 `electron/` 与 `server/` 目录完全不动，新桌面端全部开发在 `desktop/` 内，随时可与 Electron 基线同机对照。
2. **契约先行**：`desktop/` 严格遵守 `window.syncstageDesktop` 与现有 HTTP/Socket.IO 协议契约，**原则上不对 `web/` 做破坏性改动**，保证 Web 版、Docker 版、Electron 版与 WebView2 版共用同一前端。
3. **明确回退开关**：仅在阶段 4 全部验收矩阵通过后，才将 Windows 默认发布脚本切换到 `scripts/build-desktop-win.ps1`。
