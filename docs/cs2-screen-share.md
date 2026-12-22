# CS2 桌面投屏与帧时间验收

## 窗口列表与系统选择器

打开「投屏设置」可按窗口名、进程名和窗口类搜索。无标题窗口以进程名标识。工具窗口收在「更多窗口」，直接搜索也能找到。预览只为可见卡片请求，最多四个后台任务，650 ms 未返回即显示占位图。列表在打开期间每 1.8 秒及恢复焦点时更新。不会因标题相同而重选其他句柄。游戏重启后请重新选中窗口。

如果想采的窗口未列出，先恢复到当前桌面。在前台点击「系统选择器」，确认来源后再点开始。系统返回的捕获项没有可靠的进程标识，默认静音，可手动选剔除本软件的系统音频。只在普通窗口列表中启用单进程采音。系统明确保护的内容不可采集。权限和画面超时提示不能判断全部黑屏原因。

## 4.0D 本机兼容性验证

手动核实游戏模式与窗口样式。在 CS2 主菜单前台、目标 1080p60 下每种模式取 100 个视频帧，每五帧抽样一次亮度与颜色变化。三种模式均找到 SDL_app，20 个采样值各不相同。另开 H.264 8 Mbps 原生编码会话，在约 2.5 秒内每次收到 151 个编码帧。统计窗口边界会带来约一帧误差。

| 模式 | 实际窗口外框 | 视频帧尺寸 | 列表 / 预览耗时 | 最大帧间隔 |
|---|---|---|---|---|
| 无边框 | 2560×1440 | 1920×1080 | 2 / 31 ms | 17 ms |
| 窗口 | 1616×939 | 1602×932 | 2 / 20 ms | 28 ms |
| 全屏 | 2560×1440 | 1920×1080 | 2 / 30 ms | 17 ms |

首次加载和失焦期间观察到较长停顿，稳定主菜单数字不适用于加载期、对局或观众端网络帧率。全屏窗口最小化和恢复两次，列表两次隐藏并恢复。未验证独占扫描输出、真实对局、管理员窗口、跨显示器 DPI 和完整 Alt+Tab 场景。

复测用独立预览包 data/capture40/preview/SyncStage3D，在仓库根目录执行 `node web/tests/captureBench.mjs cs2`。特殊窗口用 VS x64 编译 `desktop/experiments/capture-fixture.cpp`，链接 user32、gdi32、dwmapi，程序命名 CaptureFixture.exe。启动后执行 `node web/tests/captureBench.mjs fixture` 或 `node web/tests/captureBench.mjs picker`。系统选择器模式需让预览窗口保持前台并选择自建 WinUIDesktopWin32WindowClass 窗口。该测试用同名 Win32 窗口类模拟宿主，不涵盖所有 WinUI 应用。测试不会进房、发送媒体或存储画面。

## 推流设置

在 Windows 桌面程序中选择 CS2 窗口和「1080p 60fps 赛事/游戏」，编码器选「自动优选」。适配器报告可高能效编码 H.265 时优先使用它。切回影院后可以查看 WebRTC 报告的实际编码器和每帧耗时。选择固定编码格式、观众端的解码能力、房间协商和驱动都会影响结果。

在「游戏画面来源」中可选两种采集方式。

- **仅分享此窗口**保留窗口边界。切回游戏时，程序暂停本机 3D 影院、解除本机视频预览，观众仍订阅同一条轨道。
- **游戏显示器（整屏）**采集指定显示器的输出。Windows 桌面端优先走 DXGI Desktop Duplication；「仅采集该窗口声音」仍使用选中游戏的进程。切出游戏后，其他窗口和通知也会被观众看见。显示器断开时需要重新选择，不会自动换成另一个显示器。

第二种方式参考了 [OBS 的显示器采集实现](https://github.com/obsproject/obs-studio/blob/master/plugins/win-capture/duplicator-monitor-capture.c)。Rust 桌面版使用 DXGI 采集显示器，Windows Graphics Capture 采集单独窗口。60 fps 是视频目标帧率，投屏程序不会修改 CS2 的 FPS 上限或显示设置。

## 用同一段回放作对照

1. 先记录原有游戏设置，包括分辨率、显示模式、FPS 上限、垂直同步和 Reflex。保留相同的画质、驱动、电源模式和应用焦点。若需临时调整，先备份游戏配置。
2. 选一段有快速转身、交火和烟雾的本地 demo。预热着色器。用相同视角、起始 tick 和时长，分别测不投屏、旧版和新版。有 OBS 时再加一组同分辨率、帧率、编码器和码率的游戏捕获。每组重复数次并交换顺序。
3. 用另一个终端实际订阅。先测局域网，再测朋友的网络。记录实际分辨率、帧率、音频、加密设置和订阅人数。若接收端跑在游戏电脑上，应单独标注。
4. 测试中切回游戏、打开影院、再次切回游戏，然后停止投屏。确认游戏在前台时观众画面持续更新，回到影院能预览，停止后不会继续发送视频。

## 留下哪些原始记录

| 要回答的问题 | 记录和工具 |
|---|---|
| 游戏有没有多出偶发卡顿？ | CS2 用 `-condebug` 启动并播放 demo。保存 `game/csgo/console.log` 中同一次 VProf 报告的帧数、排除帧数、FPS Avg/P1 和 FrameTotal P99。具备 ETW 权限时，再用 [PresentMon](https://github.com/GameTechDev/PresentMon) 导出 CS2 的每帧呈现时间，单独检查最慢帧。 |
| 采集、合成还是编码在和游戏争资源？ | 同步记录 Windows Performance Recorder 的 GPU 跟踪，在 WPA 或 GPUView 对齐 3D、Copy、Video Encode 队列与游戏慢帧。OBS 对照组保存同一段的原始日志和统计窗口中的渲染延迟、编码延迟。 |
| 发出去的和收到的画面分别怎样？ | 在发送端保存 WebRTC outbound-rtp 的实际帧率、分辨率、qualityLimitationReason、encoderImplementation（若提供）和 totalEncodeTime。在接收端保存 inbound-rtp 的时间戳、framesDecoded、framesDropped、freezeCount、totalFreezesDuration 和实际分辨率。 |

发送端每帧平均编码耗时可按 `1000 × ΔtotalEncodeTime / ΔframesEncoded` 计算。接收解码帧率可按 `1000 × ΔframesDecoded / Δtimestamp` 计算，WebRTC 时间戳以毫秒为单位。只在同一条持续的流上取差值。一次采样的编码帧率不能说明观众是否看到了每一帧。

300 fps 对应每帧约 3.33 ms，60 fps 对应约 16.67 ms。应同时报告游戏平均帧率、慢帧时间、观众实际分辨率和解码帧率。网络自动降到 720p 的一轮只能作为 720p 结果。输入延迟需要单独测量。
