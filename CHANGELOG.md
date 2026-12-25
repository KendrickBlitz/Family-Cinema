# Changelog

All notable changes to **SyncStage 3D (Family-Cinema)** are documented in this file.

## [5.4.1] - 2026-12-26

### 大厅与进场

- 修复进入影院时新版动画结束后又播放一遍旧动画的问题。Esc、双击跳过和关闭进场动画仍可用。
- 大厅有更新时持续显示目标版本和下载状态，窄窗口也能看到完整提示。检查失败时可重试，联网恢复或返回大厅后会按需复查。观影期间不弹出安装窗口。

### 安装与更新

最低支持版本仍为 5.3.0。使用 5.3.0 或 5.4.0 时，若大厅未显示更新，可在「设置 → 组件与更新」中手动检查。新的大厅提醒在升级后生效。

首次安装请选择 Windows x64 完整版或精简版，解压整个 ZIP 后运行 `SyncStage3D.exe`。完整版包含独立解码器，精简版按需获取部分组件。补丁由更新器使用。对应的 FFmpeg 源码随发行版提供，许可与构建说明见完整版的 `resources/bin/codec`。

## [5.4.0] - 2026-12-26

### 影院、人物与好友

- 影院控制中心、银幕下方播放条和扶手面板支持第一人称准心操作。可以调节环视灵敏度，投屏接收端可停止观看、恢复画面或仅收听。
- 新版人物造型支持五官和脸型调整、分层涂鸦、手绘刘海、撤销和重做。新增造型存档、导入导出与多设备同步，并扩充战队服。
- 首发开放好友查找、申请、管理和屏蔽。在线状态、定向观影邀请和私聊暂未开放。
- 增加麦克风增益和校准。智能房可通过六位房号敲门，仍需房主批准。新版房主移出成员时自动更新密钥，完成后按需重新开麦或投屏。
- 共享整屏与系统声音前增加确认。投屏期间可用 Ctrl + Shift + F9 紧急停止，系统快捷键冲突时请回到播放器操作。
- 改进控制中心首次展开、多人复杂造型、断线恢复及更新备份。新版更新器支持后台下载和升级失败恢复。

### 安装与更新

已有 5.3.0 的用户可在播放器中检查更新。最低支持版本保持 5.3.0，建议同房成员都升级以使用完整换钥功能。旧版或离线成员遇到密钥更新时需重新敲门。

新安装请选择 Windows x64 完整版或精简版。精简版按需获取部分组件。增量补丁由更新器使用，不可作为独立安装包。完整包附带独立解码器，对应 FFmpeg 源码见附件，构建说明和许可在包内的 resources/bin/codec 目录。

## [5.3.0] - 2026-12-23

### 影院账号与智能开房

- **5.3.0 是账号版最低支持版本。** 请房主和来宾一起升级。已安装用户可在主菜单设置中检查更新。
- 新用户需要管理员签发的 `SSA-` 注册邀请码和邮箱验证码。邀请码仅可用一次，24 小时内有效。注册后获得固定影院 ID，可自定义昵称，同步人物造型和主队。
- 支持邮箱登录、通行密钥和手机扫码验证。首次注册请离线保存恢复码。找回账号后保留 ID 和有效开房权限，旧登录、通行密钥、密码和原恢复码失效。
- **已激活的开房名额可以迁移。** 在原电脑、原 Windows 用户下登录，打开「账号 → 设备管理 → 绑定开房授权」，将授权码留空并完成验证。迁移后换电脑登录同一账号即可使用。请先确认当前账号归自己所有。
- 新账号需要另行领取 `SS-` 开房授权。已有未过期且未兑换的授权码可直接绑定。仅作为来宾敲门入场无需开房授权。局域网和家庭公网保留原有开房方式。

### Windows 安装

首次安装推荐 Windows x64 完整版。精简版可按需获取解析工具和兼容解码组件。解压后运行 SyncStage3D.exe，两版均需要 WebView2。补丁由客户端自动校验安装。

## [5.2.0] - 2026-12-23

### 智能开房与投屏

- 智能房按成员选择连接路径，改善直连失败、转发节点退出及网络波动后的恢复。可在房间网络面板查看当前路径。开启直连时参与者可能获知彼此的 IP，重视隐私时可选「隐藏我的 IP」。
- 窗口采集增加兼容性提示与选择方式。智能编码综合考虑显卡能力、观众解码支持和上行带宽，按画面内容调整码率、分辨率和帧率，减少高负载下的卡顿。
- 优化 H.264 转发、音画同步及切换期间的画面衔接。实际效果取决于各端设备与网络。

### 观影画质与 HDR

- 增加低码率画面重建、HEVC／AV1 兼容解码及设备检测。新装包包含兼容解码器，旧版升级后可按需补齐。
- RTX 视频增强直接使用显卡驱动，无需下载 RTX SDK。请在 NVIDIA App 的「系统 → 视频」开启相应功能。影院会检查处理结果，未生效时自动回退。
- HDR 增强保留为可选实验功能。加入屏幕亮度校准、首次灰阶确认和发灰回退，改善影院暗部层次。自动切换 Windows HDR 需单独同意，首次使用请确认显示器本身已开启 HDR。

### 个人设置与影院互动

- 重新整理设置分类，保留局内快捷操作。在个人设置中切换主队、自定义脸型、五官、发型、帽子与眼镜。调整队服与人物动作，修复第一人称转头穿过靠背的问题。
- 更新主菜单 ASCII 光影、进场和待机动画，增加高级动画设置。改进平台账号的本机保存和登录状态提示。
- 智能房支持 12 种内置特殊音效、加密上传及全房同步的中场音乐。上传前可自行试听，歌曲由房主控制，晚加入或重连后自动跟进进度。自定义音频随房间关闭清理。「发送房子」新增独立音效。

### 安装与升级

- 已安装用户可从设置中检查更新。建议同房成员一起升级，以完整显示新外观和使用音效库。
- 首次安装推荐 Windows x64 完整版。精简版按需获取 yt-dlp。两版均需 WebView2 运行时。请解压后启动 SyncStage3D.exe，补丁 ZIP 由客户端自动校验和安装。

## [5.1.5] - 2026-12-20

### 智能开房与邀请

- Windows 首页可直接创建或加入智能房间。房主首次使用设备邀请码授权，同一台电脑、同一 Windows 用户之后可直接开房。保留旧开房码入口。常规局域网、家庭公网和云服务器开房移到「高级网络设置」。
- 来宾无需设备授权。双方升级后可用六位房间号敲门，也可以粘贴完整邀请。开启「用本程序打开桌面邀请」后，支持用 syncstage:// 链接唤起客户端。与 5.1.1 用户一起使用时，请分享完整邀请链接。
- 点击房内信号图标可查看成员连接路径、投屏来源和网络检测结果。默认优先直连，连接双方可能获知彼此的 IP。需要时可在入房前开启「隐藏我的 IP」，仅走中继。协助转发仍需本人同意。

### 投屏与画面

- 按成员处理直连异常和恢复。优化 H.265、AV1 投屏分片补发和路径切换，减少个别观众网络波动对其他人的影响。
- 「快捷调整 → 画面增强」新增均衡、超清、自定义和按住对比原画。银幕与影院独立调节，新增场景超采样、静态环境缓存和实验性 SMAA 抗锯齿。投屏发布、后台和低负载时保留降级保护。
- RTX 视频超分为可选功能。本次 Windows 包和更新补丁未捆绑 NVIDIA 运行组件，缺少组件时使用均衡增强。

### 影院重构

- 重做拱顶、后墙、舞台、幕布、座椅和阶梯。新增短绒地毯、圆角翻边、金属压条与弧形门槛，改善斜视模糊和移动时的纹理闪烁。
- 固定灯光和遮挡使用离线贴图，银幕光随影片实时变化。新增局部环境反射、放映光束和微尘，可在「画面与影院 → 银幕光照」关闭光束与微尘。

### 安装与升级

- 已安装用户可从「设置 → 检查更新」直接升级至 5.1.5。首次安装建议下载 Windows x64 完整版。精简版按需下载 yt-dlp。两版均需 WebView2 运行时。

## [5.1.1] - 2026-12-20

### 房主离开与自动退房

- 最后一位房主确认退出或正常关闭桌面窗口时，来宾自动返回大厅，看到「房主已结束放映」提示。普通来宾退出不影响其他人。
- 意外掉线保留重连时间，默认约 60 秒。房间结束后旧凭证失效，再次入场需要重新审核。

### 投屏播放与后台节能

- 优化 H.265 和 AV1 的银幕刷新、分片乱序处理、丢帧恢复和关键帧请求，降低弱网下画面停顿的风险。
- 观众可以选择「观看」「仅收听」或「停止观看」，不影响房间语音。可在「投屏与性能」里设置后台暂停画面、保留伴音和回到前台自动恢复。
- 投屏者可以在后台关闭本机预览，仍向观众发送画面。无人观看满 5 秒可暂停视频编码，有人恢复观看时自动唤醒。

### 智能开房实验

- 常规开房仍是默认入口。选择「切换到智能开房实验」可使用自建协调服务，房主需要实验开房码。支持按成员优先尝试 P2P 直连，连接失败时回退到中继。开启直连会让对方获知你的 IP。
- H.265 和 AV1 可选两跳分发、自动选点、音画同步和动态码率。协助转发默认关闭，可自行设置上行预算。H.264 保持独立链路。
- 正在协助转发时，停止观看或最小化会暂停本机画面，仍为下游转发加密视频。若要释放上行，请点「停止协助转发」，系统会重新选路。

建议房主与来宾都升级到 5.1.1。使用独立部署的常规 Node 服务时，请同步更新服务端以支持主动关房通知。

## [5.1.0] - 2026-12-13

### 全新影院界面

- 播放控制移到底部。开麦、聊天、道具、选流、投屏和影片音量都能直接操作。播放时静置约 2.5 秒，控制栏自动淡出，移动鼠标即可唤回。
- 顶部集中显示分享链接、房间成员和敲门提醒。全屏时也能聊天、调设置和审核入场，无需退出全屏。
- 新增「快捷调整」，可切换观影视角，调整影片和好友音量、弹幕开关与全房灯光。有多条线路或双路直播时，还能切换画质、调整分屏和解说同步。
- 右侧「设置」统一管理画面、混音、麦克风、弹幕、座位与主队、房间权限和播放诊断。打开面板时，影院画面保持原有尺寸。

### 银幕动态光照

- 银幕不同区域的明暗和色彩会映照到影院两侧、地面、座椅与人物。夜景、爆闪和场景切换时，周围环境会跟随画面变化。
- 在「快捷调整 → 银幕光照」里可选择电影或节能模式，调节光照强度、暗场底光、人物受光和材质高光。开启「减弱闪光」只会减弱环境闪光，保留影片原画。
- 光照偏好保存在本机。极端流畅模式自动使用节能光照，影片与光照共用同一次视频纹理上传。

### 播放修复

- 修复暂停时银幕短暂闪回 SyncStage 待机画面的问题。暂停时若与房间进度相差不超过 50 毫秒，播放器会省去一次不必要的跳转。
- 暂停后快进、快退或拖动进度条时，同一片源等待解码期间保留上一帧、画面比例和环境光，新画面就绪后再切换。

## [5.0.8] - 2026-12-12

### 弹幕与播放性能

- 修复选流观看一段时间后，开启直播弹幕并转动视角时明显卡顿的问题。弹幕文字绘制后会复用，滚动时只更新位置。
- 减少高刷屏上的重复视频上传，将环境光和双路对齐的画面采样移到后台处理。低配电脑或分屏观看时，可在设置里开启「极端流畅模式」。
- 侧栏和全屏都能调整弹幕显示区域、密度、不透明度、字号和速度。设置保存在本机，直播弹幕不再自动加平台前缀。

### 赛事、选流与截图

- 新增 CS2 赛程和跨平台直播间搜索。房主可将频道导入主画面或副路解说，确认后再同步给全员。赛程优先列出标题匹配双方队名的直播间。
- 主画面支持原尺寸 PNG 截图和最长 8 秒的 GIF 录制，可提前保存或取消。截图和动图不包含聊天、弹幕和影院界面。
- 改善直播断流恢复和副路小窗拖动体验，新增播放统计与诊断信息。Twitch 搜索不可用时，可输入准确频道名直接解析。

### 影院与更新

- 新增「沉浸观影」视角，可调观影距离和视线高度。默认保留原座位视角，优化关灯后的环境亮度、银幕周边光效和座椅细节。
- 进房动画默认开启，不受 Windows「动画效果」开关影响，可在软件设置中关闭。修复小窗口中选流和敲门审核内容显示不全的问题。
- 从本版起，后续更新可在后台下载并校验，准备好后再选择重启安装或退出安装。

## [5.0.7] - 2026-12-11

- 修复 Windows 客户端在线更新后版本号已变、界面仍停留在旧版的问题。更新并重启后会自动加载与当前版本匹配的首页，无需手动刷新或清理缓存。
- 修复切换不同版本的安装目录时，界面脚本加载失败导致的启动黑屏。更新后成功创建或加入房间即可看到完整入场动画。

## [5.0.5] - 2026-12-10

### 公网房语音与投屏

- 家庭公网房新增 TURN/TCP 中继。直连媒体端口不可用时，语音和投屏可通过房间端口（默认 TCP 3001）传输，无需新增路由器端口映射。
- 语音分栏可区分信令连接与媒体连接故障，显示成员的实时音视频连接状态，并提供手动重连入口。重连后恢复已订阅的语音和投屏轨道。
- 公网房或有外网观众时，投屏的「自动」编码优先使用 H.264，减少观看端因 H.265 解码兼容性而黑屏的情况。

### 直播选流与登录

- 桌面观众可在本机解析支持的直播源、选择画质和线路，播放进度继续与房间同步。本机线路播放失败时，可尝试其他线路或回到房主共享源。
- 访客可在房内打开直播平台登录入口。修复 WebView2 登录弹窗完成时关闭过早的问题。

## [5.0.4] - 2026-12-10

### 斗鱼直播

- 修复带分享参数的直播间链接解析失败。解析器从房间网页识别真实房间号，支持展示短号、站内跳转和 gzip 压缩的房间网页。例如 `6657` 会解析为 `6979222`。

### 公网语音

- 家庭公网房通过房间端口上的 `/livekit` 建立 LiveKit 连接。使用默认配置时，客户端通过 TCP 3001 进房并建立语音连接，省去单独访问 TCP 7880 的步骤。
- 语音连接失败时，语音面板会显示「语音未连接」。

## [5.0.3] - 2026-12-10

### 主界面

- 重新整理创建房间和加入房间流程，保留同一网络、家庭公网、云服务器、访客审核和加密暗语。高级网络选项、部署帮助和连接详情按场景展开。
- 默认首页为无主队的浅灰毛玻璃界面。随机 ASCII 字符随双拍心跳脉动，在屏幕上散开，再聚成 SyncStage 字样。
- 语音设置集中在首页中间的卡片，窄窗也可打开。版本号显示在主菜单右下角。

### 主队与影院

- 右上角拉绳可打开 27 支战队的选择窗口，包括 HLTV 榜单前 25、TYLOO 和 Lynn Vision。选队后首页显示队色和动态 ASCII 队标，影院人物同步更换队服、帽子和应援棒。可在选座分栏内更换主队。
- 人物的上下左右视线由头部动作表现，欢呼时会举起应援棒。新增观众席正面视角、同步开关灯、头顶昵称开关和「发送房子」道具。
- 右侧工具栏可收起，快捷操作归入对应分栏。敲门审核浮层显示在侧栏上方，房间顶部统一使用「分享链接」，投屏入口名称也已简化。

### 播放与连接修复

- 选流窗口新增「停止播放」，可同时停止并清空主、副路直播源。
- 等候室连接与影院连接独立，取消访客申请后可继续切换身份或重新申请。

## [5.0.2] - 2026-12-09

### Desktop Voice

- Added voice settings for microphone selection, input gain, voice activity threshold, push-to-talk, and noise suppression.
- Added a microphone test with centered playback and before/after clips from the same recording.
- Uses RNNoise for deep noise suppression. Direct and RNNoise modes use the same microphone capture settings. If RNNoise fails, the app reports the fallback to browser noise suppression.
- Ordinary and spatial voice share a single playback path per participant.

## [5.0.1] - 2026-12-09

### Major Architecture Upgrade (Size Reduced to ~20.9% of Electron Baseline)
- **Rust + Microsoft Edge WebView2 Native Host (`desktop/`)**: Replaced the 403.66 MB Electron 36 runtime with a 3.46 MB single-binary Rust + WebView2 host (`SyncStage3D.exe`, static CRT, zero third-party DLLs) and embedded Rust room server (`axum` + `socketioxide` + LiveKit Twirp + UPnP + Windows Job Object process lifecycle).
  - **Offline portable bundle**: **84.69 MB** unpacked / **44.05 MB** ZIP (20.98% of original 403.66 MB).
  - **Slim on-demand bundle** (`yt-dlp.exe` fetched on demand): **62.15 MB** unpacked / **21.03 MB** NTFS LZX on-disk / **21.74 MB** ZIP (15.40% of original).
- **Automated Packaging & Size Budget Gate** (`scripts/build-desktop-win.ps1`): Enforces the `<= 105,818,059 bytes` unpacked budget, strips dev/debug files, and supports `-SlimOnDemandYtDlp` + `-ApplyLzx`.

### Native Capture, Hardware H.265 / AV1 & Audio Isolation
- **DXGI Desktop Duplication & WGC Window Capture**: Adaptive aspect-ratio output (`Video::fit`), D3D11 GPU BGRA→NV12/HDR conversion, and fast parallel `PrintWindow` source thumbnails.
- **WebCodecs Hardware H.265 & AV1 Screen Sharing**: GPU-direct Media Foundation Hardware Encoder MFT (`NVIDIA HEVC/AV1`) + per-frame AES-256-GCM E2EE + LiveKit DataChannel + WebCodecs `VideoDecoder` (1080p60 ~1.6ms/frame), while keeping H.264/VP9 WebRTC intact.
- **In-Process WASAPI Loopback Audio**: Excludes WebView2 browser process audio cleanly (`window` and `system_no_self` modes).

### Multi-Platform Live Streaming, Danmaku & Layouts (Fy1Sync-Inspired)
- **Native Multi-Platform Resolvers & Room Shortcuts**: Added native Rust resolvers for **Huya**, **Douyu**, **Douyin**, and enhanced **Bilibili** multi-CDN/high-bitrate resolution, with `bili:` / `huya:` / `douyu:` / `douyin:` / `twitch:` room-ID shortcuts and automatic `yt-dlp` fallback.
- **Platform Login Unlock (DPAPI-Encrypted)**: In-app WebView2 login popup (`openPlatformLogin`) plus Header/JSON/Netscape `cookies.txt` import, encrypted via Windows DPAPI (`%APPDATA%\SyncStage3D\login-cookies.dat`).
- **Dynamic Quality / CDN Line Switching & One-Click Recovery**: Switch primary and secondary stream quality or CDN lines live from the top bar without reopening the picker; added one-click stream recovery and automatic stall/503 reconnect with CDN failover.
- **Pure-Rust Live FLV Long-Timeshift Buffer (`desktop/src/timeshift.rs`)**: GOP keyframe-aligned circular ring buffer (up to 90s delay, zero FFmpeg dependency) for rock-solid live delay alignment.
- **Live Room Native Danmaku Timeline Sync (`desktop/src/danmaku/`, `web/src/hooks/useLiveDanmaku.ts`)**: Real-time Bilibili/Douyu/Huya WebSocket danmaku delayed to match active playback offset, with primary/secondary follow toggle, keyword blocklist, and gift/superchat filters.
- **Interactive Camera Crop & Multi-Screen Layouts**: Mouse drag-box webcam cropper (`CameraCropModal`), draggable/resizable floating PiP (`SecondaryPipOverlay`), and `3D 影院+小窗` / `左右分屏` / `上下分屏` modes with draggable split-ratio divider.

### Online Auto-Updater & One-Click Release Publishing
- **Pure-Rust Differential Auto-Updater (`desktop/src/updater.rs`, `UpdateModal.tsx`)**: Checks `https://cinema.superbingbing.cn:12443/updates/latest.json` (with GitHub Releases fallback), downloads ~2.7 MB `exe + web-dist` patch ZIPs, verifies **SHA-256 + Ed25519 signature**, performs atomic `.old` swap + automatic relaunch + rollback on failure.
- **One-Click Publish Script (`scripts/publish-update.ps1`)**: Builds patch ZIP, signs SHA-256 digest with Ed25519, and atomically publishes `latest.json` via SSH/SCP.

### Bug Fixes
- **Window Switch Preview Freeze**: 3D preview now stays live whenever the window is not truly minimized (`SIZE_MINIMIZED`).
- **Fullscreen Edge Video Black Screen**: Replaced layered alpha with an opaque `SetWindowRgn` `COMPLEXREGION` (100% opaque, zero transparency) during fullscreen/maximized states so Chromium `NativeWindowOcclusionTrackerWin` never blanks covered browser windows during WGC capture.
- **Title Bar Click Freeze**: Moved `WM_APP` event-queue draining inside `window_proc` so Win32 modal move/size loops never swallow frame wakeups.
- **Fullscreen Stage Video Elements**: Moved playback `<video>` elements inside the fullscreen stage subtree and added Win32 borderless fullscreen handling.
- **Danmaku Aspect Distortion**: Decoupled 3D danmaku overlay mesh scale from screen mesh aspect scaling.
- **Progress Bar Stuttering & Sticking**: Replaced native range inputs with pointer-captured custom sliders, 900ms optimistic seek hold, 150ms progress updates, and forced hard seeks on explicit `baseMediaTime` updates.
- **Voice Reliability**: Auto-allow microphone permissions for trusted loopback UI origin in WebView2, enforce 48 kHz AudioContext for RNNoise on non-48 kHz headsets, auto-resume remote audio pumps on user interaction, and surface mic errors clearly.
