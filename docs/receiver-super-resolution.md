# 接收端超分与 HDR 实验

当前原生解码与 HDR 银幕光的实现、限制和验证见 [3.7D–3.8I 技术手册](hdr-pipeline.md)。下文保留各阶段的对照环境。

## 使用与边界

在 Windows 桌面版打开「个人设置 → 银幕画质」。原画仍是首次启动的默认选项。主面板另有智能和高画质。高级画质设置可关闭自动 AI，或手动指定 RTX 视频超分、Gaming SR 并查看运行尺寸和耗时。可以按住对比原画。切到投屏者、本机低负载或后台时沿用现有旁路。所有增强都在观众本机执行。

- **3.6A** 完整构建检查 RTX 文件，打包时验证厂商 DLL 签名并写入文件版本和 SHA-256 清单。设置页区分未安装、校验失败、初始化、运行与回退。打开前异步核对清单，不在逐帧循环中读盘。兼容没有清单的旧 RTX 目录。清单用来发现损坏，不能替代可信的安装来源。
- **3.6B** 复核 NVIDIA NGX D3D11 VSR，并分离原生推理与回读用于对照。[NVIDIA 版本目录](https://catalog.ngc.nvidia.com/orgs/nvidia/multimedia/models/dlpp/-/version-history)与本机加载信息不能证明使用了某一版模型。此次 SDK 1.1.0，随包 nvngx_vsr.dll 1.6.0.0，进程实际加载驱动 _nvngx.dll 32.0.16.1714。不能据此宣称已升级到 DLPP 2.1。
- **3.6C** 使用 [Microsoft VideoScaler](https://learn.microsoft.com/en-us/windows/ai/apis/video-super-resolution) 的 Gaming 场景、GPU 设备和 Automatic 质量。独立 worker 以清单激活 WinRT 类，本机无需注册系统包。偶数尺寸由 D3D11 VideoProcessor 将 BGRA 转为 BT.709 有限范围 NV12，缩放后取回 BGRA。奇数尺寸走 BGR ImageBuffer。两种路径都测过红蓝通道和灰阶。微软 SDK 工程预览组件只供开发测试，其他系统与显卡的可用性需另测。

两套 AI 共用 Rust 隔离进程管理，至多一帧在途。初始化和失败时继续走现有均衡路径。NGX 支持分档调节，Gaming SR 由微软自动决定质量，持续超时会退出。没有新增发送端编码、网络订阅、音频处理或第二个解码器。现有增量更新不携带这些 helper，需要完整开发包。不要把工程预览组件放进正式发布物。

## 双引擎预览版

### 3.6D 自动选择和保护

- [引擎选择](../web/src/utils/receiverSR.ts)按银幕实际投影和源尺寸计算放大倍率。智能模式仅针对投屏，至少放大 1.30 倍且收到低码率视频才尝试 AI。没有码流统计的 WebRTC 视频需要实际纹理连续更新并放大至少 1.48 倍。高于 35 fps 时优先尝试 Gaming SR，低帧率优先 RTX。高画质也适用于普通影片，至少放大 1.16 倍时优先尝试 RTX。
- [GPU 监测](../desktop/src/capture/gpu_guard.rs)在独立线程读取 Windows GPU Engine 计数器，按物理引擎累计，取最忙的 3D 引擎。多卡时其他程序也可能触发保守回退。未得到有效读数时不自动启用 AI。高速智能模式要求 3D 负载连续约 4 秒不超过 48%，高画质为 1.2 秒和 68%。持续 88% 以上或渲染节奏恶化时先退回轻量路径，冷却 15 至 20 秒。
- 组件失败时单独停用该组件 60 秒，允许另一种接替。过载时不再轮流启动两种 AI。两个组件都随包提供，自动模式一次只选一个。原画仍为默认，旧的自动 AI 开关继续生效。

### 3.6E 共享纹理与影院渲染

[独立 D3D11 验证](../desktop/rtx/shared-bench.cpp)在同一块显卡上创建两个设备，用共享纹理和 keyed mutex 传入与接收 RTX 图像。两条路径都等 GPU 完成再计时。12 帧输入循环，每轮 144 次，跳过前 24 次。按 RGBA、共享、共享、RGBA 顺序，中位数分别为 2.644、1.783、1.818、2.643 ms。各轮末帧 RGB 平均绝对误差为 0。单独测得的这部分耗时减少约 32%。这组早期结果没有计入浏览器取帧、跨进程调度和实际显示。

#### 实际传输

本轮双引擎预览包已经接入 [WebView2 TextureStream](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2experimentaltexturestream?view=webview2-1.0.4015-prerelease)。本机运行时 159.0.4402.72，按预览 SDK 1.0.4392 的接口 ID 检测。仅在桌面运行时启用试验功能，未修改系统浏览器。由[主进程](../desktop/src/webview/texture.rs)按 WebView 渲染适配器 LUID 创建设备，限制为当前本机来源。只向本次启动的超分进程复制两个纹理句柄，脚本不接触句柄。每次只允许一帧处理，回收 WebView 的纹理，最多分配五个输出槽。会话键用于拒绝旧回调。

- [原生传输](../desktop/texture-io.h)通过 D3D11 共享资源和 keyed mutex 同步。RTX 与 Gaming SR 共用传输，两种引擎都省去了应用逐帧读取 RGBA、跨进程传整帧像素和再上传的步骤。仍有设备内复制、色彩转换与 WebGL 取样。不能保证底层驱动从不复制。
- 当前运行时的返回纹理为 8 位 NV12，脚本报告 SMPTE 170M、有限范围。原生视频处理器按该矩阵输出，Gaming SR 的内部输入保持 BT.709。GPU 路径对齐至偶数像素，两条路径的对照使用同一尺寸。奇数输入、组件不兼容、格式不匹配、传输失败或超时会使用原 RGBA 路径，初始化期间不阻塞银幕。切后台和投屏者旁路仍有效。模拟首帧交换失败后回退为 RGBA，后续 180/180 帧显示。尚未实测物理拔卡或驱动重启。
- [银幕渲染](../web/src/utils/rtxPass.ts)直接把返回的 VideoFrame 交给 Three.js，换帧和销毁时关闭旧帧。诊断按源纹理版本去重，避免银幕漫反射与 AI 对同一帧的两次上传重复计数。手动指定引擎时可在运行状态查看 GPU 共享标识。

#### 完整影院测量

RTX 5070 Ti，Windows WebView2。加载实际 Theater3DStage、场景材质、灯光、四个座位成员和均衡抗锯齿。使用本地 CS2 实录，WebCodecs 解码循环 AV1 720p60。固定视角，用渲染结束时实际银幕材质和已完成的源版本计数。GPU 和显存为 nvidia-smi 每 200 ms 的整卡读数，含其他桌面负载。往返从提交输入至收到增强帧，不含最后的 WebGL 绘制和显示器扫描。每项预热 90 帧，固定样本只有 9 或 12 秒，不能据此推断所有硬件。启动等待不计入稳定期，RTX 首次加载最长约 8 秒。无外网、房间信令、真实游戏并发或整机满载。

| 视角与码率 | 引擎 | 整卡 GPU 旧 → 共享 | 往返 ms 旧 → 共享 | 共享银幕帧 | 共享帧间隔 P95 | 整卡显存变化 |
|---|---|---|---|---|---|---|
| 标准影院 1080p，3 Mbps | RTX | 26.85% → 23.88% | 5.04 → 2.18 | 720 / 720 | 18.0 ms | +23 MiB |
| 标准影院 1080p，3 Mbps | Gaming SR | 25.69% → 23.02% | 5.53 → 4.02 | 720 / 720 | 18.0 ms | +46 MiB |
| 原座位 1440p，5 Mbps | RTX | 31.30% → 29.98% | 5.68 → 2.27 | 540 / 540 | 18.0 ms | +25 MiB |
| 原座位 1440p，5 Mbps | Gaming SR | 30.77% → 28.93% | 5.68 → 4.45 | 540 / 540 | 18.0 ms | +60 MiB |

两种机位对应的中间纹理为 1640×922 和 1720×966。原画的整卡 GPU 均值分别为 12.49% 和 19.64%。旧路径仅第二个机位的 RTX 有一次 539/540 帧，单次缺帧无法证明稳定性差异。原座位早期 1720×967 的 Gaming SR 会选择 ImageBuffer，故排除该轮，改用相同的偶数尺寸复测。表中数据取自开发对照轮，后续又取消了共享模式空置的 CPU 暂存纹理分配。最终包在标准影院 4 Mbps 下复测，两个引擎各 480/480 帧，RTX 为 23.87% 和 2.12 ms，Gaming SR 为 23.60% 和 4.06 ms。

#### 画质

3 Mbps，标准影院，幕布打开后从同一 180 帧片段等间隔取 12 帧。将未降采样的 1080p 输入在相同机位渲染作为参考，仅取 1640×920 银幕内区。VMAF-NEG 为抽帧序列结果，只用于同条件对照，不能评价运动连续性。

| 模式 | VMAF-NEG | Y-PSNR dB | 亮度 SSIM |
|---|---:|---:|---:|
| 直接放大 | 94.46 | 34.86 | 0.97946 |
| RTX 原传输 | 96.49 | 34.75 | 0.97879 |
| RTX 共享 | 96.48 | 34.82 | 0.97873 |
| Gaming SR 原传输 | 94.84 | 32.71 | 0.97760 |
| Gaming SR 共享 | 94.77 | 32.75 | 0.97723 |

以各自原传输为参考，RTX 和 Gaming SR 的新旧亮度 SSIM 分别为 0.99951 和 0.99931。色度 PSNR 分别约 48.56–49.45 和 51.96–52.36 dB。NV12 经过色度抽样，彩色文字允许有轻微差异。当前样本里 RTX 在 VMAF-NEG 上领先，原画的亮度 SSIM 更高。

#### 复测方法

按文末准备好 AV1 片段与双引擎完整开发包。在项目根目录运行 [影院测试](../web/tests/srHall.mjs)，用 SRE_APP 指向解压目录。隔离窗口复制本机 EXE 和两个引擎，通过测试入口加载实际影院组件。性能测试在渲染后记录版本，图像采集放在计时区间外。

- 设置 `SRE_RATE=3`、`SRE_COUNT=720`、`SRE_TAG=cinema3`，执行 `node web/tests/srHall.mjs`。
- 原座位使用 `SRE_CAMERA=seat`、`SRE_WIDTH=2560`、`SRE_HEIGHT=1440`、`SRE_RATE=5`、`SRE_COUNT=540`，另设标签。设 `SRE_FAIL=1` 用于模拟 GPU 交换失败。
- 另开干净终端，指定 `SRE_QUALITY=1`、`SRE_TAG=quality3`、`SRE_MODES=original-off,gaming-rgba,gaming-gpu,rtx-gpu,rtx-rgba,original-ref`，执行同一命令，再运行 `node web/tests/srHallMetrics.mjs quality3`。参考组应放最后，避免修改其他组的画布尺寸。图像只在本机测试目录生成，不能打入发布包。

### 3.6G 兼容性与盲测

实机只有 RTX 5070 Ti。无 NVIDIA、无组件、校验失败、组件过载、无负载数据、静止画面、重新选源与冷却恢复均采用[策略测试](../web/tests/reconstruction.test.mjs)。AMD、Intel 和双显卡笔记本仍需上机验证。暂缓 3.6F 单引擎裁剪，保留可比较的完整工程预览包。

按文末步骤准备素材和测试程序，设置环境变量 `SR_ENGINES=original,smart,rtx,gaming`、`SR_BLIND=1`，执行 `node web/tests/rebuildBench.mjs srQuality 3,4,5 2`。将 [盲测页](../web/tests/srBlind.html) 复制到 data/sr36，与 24 张 PNG 放在一起打开。三档码率各取第 49 和 121 帧，按 A/B/C/D 切换。每组独立打乱顺序，选择保留在当前页面。图像和结果只在本机，静帧不衡量运动闪烁。

### 3.6H 面板与实测

在 330 和 400 像素宽的独立 WebView2 页面核对高级选项展开和收起。设置 `SR_ENGINES=auto-smart,auto-quality`，清除 `SR_BLIND` 后运行 `node web/tests/rebuildBench.mjs srPerf 3,4,5 720`。下表按码率分别启动，采用同一段 AV1 视频，720p60 放大到 1080p。每轮跳过前 90 帧，取 720 帧。用第二轮统计稳定表现。GPU 为 nvidia-smi 的整卡平均值，与上述 3D 负载计数器口径不同。

| Mbps | 模式 | 引擎 | 唯一输出帧 / AI 帧 | GPU | AI 平均往返 | 帧间隔 P95 |
|---|---|---|---|---|---|---|
| 3 | 智能 | Gaming SR | 720 / 720 | 22.07% | 5.35 ms | 18.1 ms |
| 3 | 高画质 | RTX | 720 / 720 | 22.73% | 4.86 ms | 18.1 ms |
| 4 | 智能 | Gaming SR | 720 / 720 | 22.30% | 5.35 ms | 18.0 ms |
| 4 | 高画质 | RTX | 720 / 720 | 22.59% | 4.97 ms | 18.1 ms |
| 5 | 智能 | Gaming SR | 720 / 720 | 21.69% | 5.27 ms | 18.1 ms |
| 5 | 高画质 | RTX | 720 / 720 | 21.15% | 4.74 ms | 18.0 ms |

首轮包含策略等待和加载时间，3、4、5 Mbps 的智能模式分别有 423、426、425 帧经过 Gaming SR，高画质分别有 296、295、293 帧经过 RTX，其他帧继续使用 WebGL。首轮 AI 帧数按逐帧引擎标记统计。3 和 5 Mbps 测试在高画质等待期间沿用智能滤镜，4 Mbps 测试已改为预览版的高画质滤镜。测试范围为 WebCodecs、接收端策略、原生组件和 WebGL 平面，未测公网、完整影院或 CS2 对局负载。下方早期固定引擎对照中的智能均指 3.5E WebGL 基线。

## 低码率高速运动

本机 RTX 5070 Ti，617.14，Windows WebView2。使用本地 CS2 实录快速转向和 HUD 片段的 180 帧，参考为 1920×1080 60 fps。固定降为 1280×720 60 fps，再用 NVENC AV1 低延迟 CBR 编码，同一码流喂给四种方案。三档裸码流实测为 3.051、4.043、5.021 Mbps，不含网络开销。原画指压缩后直接放大。

观众端走 WebCodecs 解码、影院纹理及实际增强代码，在独立的 1080p WebGL 银幕绘制。画质单独离线逐帧读回，每三帧取一帧，共 60 帧。将亮度转换为 BT.709 视频范围，色度统一置中。两种 VMAF 都用 0.6.1 模型。该指标不评价色偏，抽帧也无法完整反映闪烁和拖影。

| 模式 | VMAF，3 / 4 / 5 Mbps | VMAF-NEG，3 / 4 / 5 Mbps | Y-PSNR dB，3 / 4 / 5 Mbps | Y-SSIM，3 / 4 / 5 Mbps |
|---|---|---|---|---|
| 原画 | 77.85 / 81.93 / 84.59 | 75.99 / 80.12 / 82.83 | 33.21 / 33.66 / 33.94 | .97417 / .98010 / .98386 |
| 智能 3.5E | 79.89 / 83.65 / 86.35 | 77.68 / 81.63 / 84.37 | 33.32 / 33.80 / 34.09 | .97424 / .98019 / .98394 |
| RTX 3 档 | 89.49 / 93.66 / 96.01 | 85.63 / 89.72 / 92.30 | 33.74 / 34.24 / 34.55 | .97401 / .97948 / .98290 |
| Gaming SR | 92.19 / 96.05 / 97.73 | 83.20 / 86.50 / 88.54 | 31.53 / 31.79 / 31.96 | .97235 / .97796 / .98144 |

Gaming SR 的普通 VMAF 最高。降低增强操作带来的评分增益后，RTX 在三档均领先，Y-PSNR 也更高。智能模式的 SSIM 略高。若在意准星、小字和纹理是否忠实，建议优先试 RTX。单片段不能判定所有场景的主观优劣。

### 实时对照

独立计时不读回画质样本。每档每模式预热 90 帧，测 300 帧，重复两次。按银幕实际绘制的新源帧编号去重，AI 使用已完成的输出编号。GPU 由 nvidia-smi 每 250 ms 采整卡利用率。下表为首轮固定选项对照，AI 关闭可选保护以单独测算法，仍有硬超时和过载退出。

| 方案 | GPU 均值，3 / 4 / 5 Mbps | 更新 fps | 各轮帧间隔 P95 | 各轮平均 AI 往返 |
|---|---|---:|---|---|
| 原画 | 7.79 / 7.90 / 8.34% | 60 | 17.9–18.0 ms | — |
| 智能 | 8.16 / 6.32 / 5.85% | 60 | 17.9–18.4 ms | — |
| RTX | 21.56 / 21.19 / 20.32% | 60 | 18.0–18.1 ms | 4.65–4.80 ms |
| Gaming SR | 21.08 / 21.03 / 20.90% | 60 | 18.0–18.1 ms | 5.20–5.52 ms |

AI 往返包含读取源帧、共享缓冲、原生处理和回传，不含最终显示。RTX 一次冷启动约 7.6 秒，后续约 0.75 秒，Gaming SR 约 0.32–0.47 秒。整卡数值会受后台程序和频率影响，不能推断智能比原画更省电。测量不含公网、完整 3D 场景、同机游戏满载或显示器扫描。

在最终预览包中开启默认保护后，两种 AI 各三档各两轮共 12 轮，3600 个计时帧全部绘制了对应的增强结果。RTX 整卡均值 21.51%，每轮平均往返 4.67–4.79 ms，Gaming SR 为 20.73% 和 5.08–5.23 ms。两者帧间隔 P95 均不超过 18.1 ms，最长 21.6 ms。

单独测 RTX 原生 D3D11 3 档，预先上传 12 张纹理轮换，全帧往返中位数 2.19–2.22 ms，仅读回一个像素等待完成为 1.54–1.66 ms，批量提交约 1.61 ms/帧。节省约 0.6 ms 的范围只涵盖 worker。实际 WebView2 仍通过 RGBA 共享内存交换数据，尚未实现整链路零拷贝。

## 3.7 独立验证

- **A 显示检测** 通过 DisplayConfig、DXGI 与 WebView2 媒体查询交叉核对。ANT272ZQE 为 10 bpc，实验开始时 WCG、HDR 关闭。打开后 DXGI 报告峰值 507.6、全屏 455.5 尼特，SDR 参考白 480 尼特。结束后恢复 WCG、HDR 关闭和 80 尼特参考白。
- **B 采集和映射** Windows Graphics Capture 仅采集测试窗口，使用 FP16 scRGB。对 WebGPU 灰阶，现有 SDR 着色器在 480 尼特参考白下读出 0、241、253、254、254、255、255、255。离线复现后，实验着色器按参考白归一并用平滑曲线保留亮部，在 80、200、480 三组均得到 0、104、208、221、239、247、251、252。只适用于按桌面 SDR 白缩放的内容。不能照搬到绝对亮度的 HDR 片源。
- **C 输出** 原生 D3D11 FP16 scRGB 交换链的窗口捕获保留 0、0.18、0.75、1、2、4、8、12。WebGPU rgba16float、srgb-linear、extended 的纹理回读同样保留这些值。WebView2 窗口合成后，HDR 关时最高为 1，开时约为 0、1.079、4.5、6、12、24、48、72。这是捕获缓冲值，不能换算成显示器实际发光的测量结果。

#### HDR 传输准备

运行 `SRE_HDR=1` 的 [srHall.mjs](../web/tests/srHall.mjs)，不需要切换 Windows HDR。用[独立探针](../web/tests/hdrTransport.mjs)生成 [P010](https://learn.microsoft.com/en-us/windows/win32/medfound/10-bit-and-16-bit-yuv-video-formats) 的七个灰阶和三个彩色色块，经 NVENC 编码为 AV1 Main 10 或 HEVC Main 10。输入和输出都指定 BT.2020、有限范围与传递函数，检查码流头，补全颜色描述后再交给 WebCodecs。探针采用已知的合成输入，未知信号不得套用同一组标记。

- 起初只给编码器配置输出选项，ffprobe 没有读到完整的色域和传递函数，WebView2 将四组都识别成 BT.709。单独补码流标记后信号识别通过，但参考解码仍有最多 22 个码值的偏差。再给原始输入明确色彩信息后，四组中心点的参考解码最大误差均为 0。该误差来自 FFmpeg 解码抽样，不能代替显示器测量。
- 显式传递和依赖码流内标记两种方式下，WebView2 均正确给出 BT.2020、bt2020-ncl、有限范围及 [WebCodecs 规定的 pq 或 hlg](https://www.w3.org/TR/webcodecs/)。该机硬解 VideoFrame.format 为 null，无法通过默认 copyTo 读出 10 位平面，尚未证明浏览器实际显示完整动态范围。
### 3.7D 至 3.7F 初版对照记录（原生解码与 HDR 光照接入前）

在房间的画质设置里选择 **HDR 输出**。默认自动，也可选择转为 SDR 或交给系统。偏好只在本机保存。此选项不会更改 Windows、房主采集、传输格式或其他人的输出。低负载模式、自己正在投屏、切到后台和设备失效时使用原有播放路径。没有 HDR 标记的普通视频沿用原处理流程。

- **3.7D** [解码器](../web/src/utils/webcodecsScreen.ts)在画到普通画布之前保留 HDR 帧引用。视频元素直接读取 [VideoFrame](https://www.w3.org/TR/webcodecs/#videoframe-interface)。仅在识别到 BT.2020 和 PQ 或 HLG 时加载[独立银幕渲染器](../web/src/utils/hdrRenderer.ts)。可读取的 I420P10 通过三个 R16Uint 纹理保留码值，按范围与 BT.2020 非恒定亮度矩阵转换。不可读取的硬解表面经 WebView2 外部纹理导入。两者都存入线性 BT.2020 RGBA16Float。这个缓冲区的单位是尼特。不会把 HDR 帧送进仅支持 SDR 的 AI 超分。
- **3.7E** [映射着色器](../web/src/utils/hdrShader.ts)按 PQ 绝对亮度或 HLG 的 1000 尼特参考显示解码。转到线性 sRGB 后，保持暗部和中间调比例，压缩峰值并把超色域颜色拉回中性。自动 HDR 采用显示器峰值与 Windows 参考白，SDR 采用 203 尼特映射目标。输出为 [WebGPU](https://www.w3.org/TR/webgpu/#canvas-configuration) 浮点画布。影院沿用 WebGL，银幕开口使用与影片相同的相机和缩放，前景遮挡、幕布和弹幕继续由原场景绘制。初版环境漫反射取原来的信号，3.7G 电影模式改为直接使用线性 FP16 探针。
- **3.7F** [桌面端](../desktop/src/webview/display.rs)通过 HWND 找当前显示器，查询 DXGI 和 DisplayConfig。仅在处理 HDR 时每约 1.5 秒查询一次。Windows HDR、参考白、峰值和浏览器扩展动态范围均可用才启用 HDR。显示器只报告 10 bpc 不足以启用。设备丢失时回到原画，可选择系统处理再切回自动重试。

#### 本机验证与限制

在 RTX 5070 Ti、WebView2 159 和 ANT272ZQE 上，使用已知码值的 1280×720 帧和完整影院。探针只采集测试窗口，Windows 原设置为 WCG、HDR 关闭，完成后核对恢复。

| 项目 | 实测 |
| --- | --- |
| 10 位相邻亮度码值 480 至 489 | AV1 软件解码的平面路径得到 10 级。外部纹理兼容路径只区分 3 级。后续原生解码路径恢复 10 级 |
| 参考灰阶 | PQ 码值 512 对应 103.31 尼特，硬解为 101.69。HLG 峰值约 999.5 尼特，均为线性纹理读数 |
| 真实播放入口 | AV1 MP4、AV1 和 HEVC 投屏接收解码均识别 PQ。两种编码都通过 HLG 测试 |
| Windows 合成 | HDR 打开时参考白为 480 尼特，显示器报告峰值 507.6。参考白的 scRGB 为 6.0，自动高光 6.227，强制 SDR 为 5.977。关闭 HDR 后自动映射峰值 1.0 |
| 双客户端 | 同一台电脑上的两个独立配置同时解码同一份 AV1，第一端自动 HDR，第二端强制 SDR 后切换到系统处理，第一端输出保持不变 |
| 失效处理 | 主动销毁测试 WebGPU 设备后，银幕中心 WebGL 透明度回到 255，原始画面继续显示 |

合成结果不代表实测面板发光亮度。硬解外部纹理的转换以本机 WebView2 版本为准，仍需验证其他驱动及运行时。没有强制用户切换软件解码。普通 8 位投屏无法恢复原生 HDR。尚未验证跨显卡拖窗、两台不同物理显示器或异地 HDR 采集到发送的完整链路。

复测时在仓库根目录运行 `node web/tests/hdrHall.mjs`，依赖 FFmpeg 与 NVENC。可通过 SRE_APP 指定预览程序目录。可选的 Windows 合成测试需在下文探针编译参数中增加 `/DHDR_HALL`，把输出目录改为 `data/hdr37`，并将环境变量 HDR_CAPTURE 设为 hdr 或 wcg 作为报告标记。该脚本不会切换系统 HDR。

## 复测

1. 按 [RTX 构建说明](rtx-video.md) 准备运行时。使用 VS x64 开发命令行和 Windows SDK，将 WindowsAppSDK.AI 与 Foundation 的 2.7.1-experimental NuGet 包分别解压，在根目录执行 `desktop\gaming-sr\build.cmd <AI目录> <Foundation目录> data\sr36\gaming`，运行生成的 SyncStageGamingSR.exe 加 `--probe` 或 `--buffer` 复核两条路径。
2. 用 `scripts/build-desktop-win.ps1` 指定 `-RtxDirectory`、`-GamingDirectory`、独立的 `-OutDir data/sr36/app` 和 `-ZipPath data/sr36/dev.zip`。不发布该包。超分测试也可用 SYNCSTAGE_BENCH_APP 指向独立解压目录。
3. 需要带 NVENC、libvmaf 的 FFmpeg。执行 `python web/tests/srClip.py <本地视频> <起始秒>`、`node web/tests/rebuildBench.mjs srQuality 3,4,5 60`、`node web/tests/rebuildBench.mjs srPerf 3,4,5 300`。当前脚本默认开启性能保护。复现第一轮固定选项对照时设 `SR_PROTECT=0`。SR_ENGINES 可设为逗号分隔的 original,smart,rtx,gaming 子集。结果位于 data/sr36。媒体和 WebView2 临时目录不进入版本库或测试包。
4. HDR 使用隔离的 data/sr36/app，清空 SYNCSTAGE_BENCH_APP。VS x64 命令行执行 `cl /std:c++20 /O2 /EHsc /MT desktop\experiments\hdr.cpp windowsapp.lib user32.lib dxgi.lib d3d11.lib d3dcompiler.lib /Fo:data\sr36\hdr.obj /Fe:data\sr36\hdrProbe.exe`。先从仓库根目录运行 `data\sr36\hdrProbe.exe --replay`。单屏下 `python web/tests/hdrLab.py` 只测当前模式。仅在获得允许时传入 `--toggle` 临时切换并还原，测试结束后复核系统状态。
