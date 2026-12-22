# Windows 影院灰阶验收

目标是发现 Windows 合成后银幕中灰发白、影院暗部抬升或增强静默回退的问题。测量点在 WebView2 窗口合成之后。数值按线性 scRGB 的 1.0 对应 80 nit 换算，属于信号亮度。显示器自身色调映射、局部调光和实际发光亮度仍需实机观察或仪器测量。

## 离线自测

在仓库根目录运行，不启动图形程序，不读取或更改显示状态。

```powershell
python -B web/tests/hdrGray.py
```

如已有实测报告，可运行 `python -B web/tests/hdrGray.py --check` 离线复核最后一次完整采样。

## 实机对照

使用带新版 Windows SDK 的 x64 开发者命令环境、Python 3、Node.js 22 或以上版本、已安装依赖的 web 项目和本地 Rust 预览版。默认读取 `data/rim/SyncStage3D/SyncStage3D.exe`。也可以将 `SRE_APP` 设为受信任的本地预览版目录。关闭其他测试，清除模拟白点和画质实验变量。

```powershell
New-Item -ItemType Directory -Force data/hdr-gray-test
cl /nologo /std:c++20 /DHDR_GRAY /O2 /EHsc /MT desktop/experiments/hdr.cpp windowsapp.lib user32.lib dxgi.lib d3d11.lib d3dcompiler.lib /Fo:data/hdr-gray-test/probe.obj /Fe:data/hdr-gray-test/probe.exe
```

仅在允许暂时开启 Windows HDR 时运行下面的命令。要求单一活动显示器支持 HDR，开始时处于 SDR 或 WCG。切换可能短暂黑屏。保持测试窗口可见，勿调整大小、移动显示器或强制结束 Python。

```powershell
python -B web/tests/hdrGray.py --toggle
```

脚本先测基线，再开启 HDR。在正常完成、探针报错或超时时，均尝试恢复同一显示器并核对初始状态，随后写入 `data/hdr-gray-test/report.json` 并验收。即使验收失败，也可查看已完成采样的报告。强制结束驱动进程、断电或更换显示器会影响恢复，需人工检查系统状态。

测试使用隔离的应用副本、WebView2 配置和生成的 BT.709 灰阶。Windows Graphics Capture 仅针对已校验路径及 PID 的测试进程可见主窗口。探针返回 16 个银幕和 6 个环境区域的亮度中位数，并补充环境区域均值以量化空间抖动。可选实片模式额外返回银幕分区 RGB 均值，不保存整窗图像。测试目录不入库。

## 判读

* `off` 关闭增强。比较系统 HDR 关闭和开启时的 Windows SDR 白位，以及 128 灰阶对应的约 21.6% 线性亮度。
* `smart` 开启校准。按报告的峰值、持续亮度和 Windows 白位独立推算目标。例如系统白位 480 nit、峰值 508 nit、持续 455 nit 时，自然档校准白位约 100 nit，128 灰应从约 103.6 降至 21.6 nit。
* `uncal` 关闭校准，检查中灰回到系统参考。无高光余量时允许按设计退回原片。
* `black` 和 `darkroom` 分别在开启和关闭银幕漫反射时播放纯黑，验证残光。对照灰阶场景中的六处环境亮度，排除整间影院被同步放大的情况。

取样坐标对应 12 号座位和约 720∶435 的客户区比例。变更相机、座位、投影或窗口布局后，应重新核对 `desktop/experiments/hdr.cpp` 中的采样位置，避免把错位误判为画质回归。

## 3.12　实片与 mpv 同帧对照

在 ANT272ZQE 单屏上测量，Windows 报告 HDR 系统白 480 nit、峰值 507.6 nit、持续 455.5 nit。测试结束后重新查询，HDR 已关，WCG、10 位、SDR 白 80 nit。没有调整桌面亮度或校色配置。

采用 B 站[《蜘蛛侠：英雄无归》IMAX 与标准画幅对比预告](https://www.bilibili.com/video/BV1aM4y1g7ey/)，第一分 P，CID 410549249，公开 HTML5 档 qn=80。不能确认与问题照片是同一上传。按桌面解析参数取片，将开头约 15 秒原样封装为 MP4，时间戳从零开始。1920×1080、24 fps、H.264、BT.709、有限范围。两端使用同一文件，SHA-256 为 `4BC724A8178F309297F8409910E9626BC740D17025F1765D36C719041BD2B6D3`。原片和截图不随项目分发。

- 影院在隔离 Rust/WebView2 窗口使用选流的 HTMLVideoElement 入口和真实 3D 影院，播放模式为 `direct_stream`。本地文件代替 CDN，未测网络、账号与选流界面。解码报告 NV12、BT.709、有限范围。按视频帧回调核实 PTS，影院视角下读取 Windows 合成窗口的 scRGB。灰阶与环境测试另用原座位。
- mpv v0.42.0-269-gafd386480，libplacebo v7.414.0，关闭 Windows HDR，使用 `--no-config --vo=gpu-next --gpu-api=d3d11 --gpu-context=d3d11 --hwdec=no --target-prim=bt.709 --target-trc=srgb --target-colorspace-hint=no`，禁用 OSD、OSC、字幕，按 time-pos 核实时间后抓取 1920×1080 窗口 16 位 PNG。参考是 mpv 的 SDR 呈现，不是原生 HDR 母版。
- 每帧分成 48×27 区，每区 12×12 点。mpv 按 sRGB 线性化，影院按各自白位归一，计算 BT.709 亮度。仅按 mpv 选择 4%～40% 的中间调分区。下表前三列数值单位为各自参考白的百分比。平均绝对误差仅统计参考亮度低于 50% 的区域，相关系数覆盖全部区域。

| PTS | mpv 中间调 | 影院 SDR | 影院 HDR 自然 | HDR 平均绝对误差（百分点） | HDR 相关系数 |
|---|---:|---:|---:|---:|---:|
| 0.500 s | 13.76 | 13.38 | 13.94 | 0.347 | 0.99623 |
| 3.500 s | 20.47 | 20.05 | 20.55 | 0.494 | 0.99364 |
| 7.500 s | 13.72 | 13.48 | 14.00 | 0.292 | 0.99458 |

首轮仅调整影片白时，三帧的中间调分别为 19.52%、24.54%、17.12%。修正高光误判后，自然档中间调均值偏差不超过 0.28 个百分点。三帧最亮分区平均值分别为 58.45、118.78、127.19 nit。暂停在 3.5 秒切换到电影、明亮，最亮分区变为 156.59、216.21 nit。分区平均不代表单像素峰值。抽样不评估长时间播放的时域稳定性、显示器面板色准或渐变带主观可见度。

### 暗部与高光

| Windows 合成后的测试图 | 银幕 128 灰（nit） | 环境六处空间均值的平均值（nit） |
|---|---:|---:|
| WCG 基线 | 17.27 | 0.354 |
| HDR 开启，关闭高光增强 | 103.59 | 0.360 |
| HDR 开启，智能增强，关闭校准 | 103.36 | 0.340 |
| HDR 开启，智能增强，自然 | 21.57 | 0.339 |

上一轮 3.11 校准的 128 灰为 58.67 nit。新版纯黑测试中银幕为 0，影院六处均值约 0.008 nit。独立 WebView2 GPU 合成前测试中，自然档白字幕为 100 nit，孤立小亮点 507.5 nit。另用 [128 级 0～1 nit 渐变](../web/tests/hdrRoomRamp.js)模拟 480 nit 桌面曝光，读取真实 WebGL 环境合成器。每级 8×64 像素，直绘只能区分 8 个区域均值，FP16 加空间抖动能区分 128 个，均方根误差从 0.04290 降至 0.00094 nit，黑位为 0，缓存重绘逐像素一致。这里只统计区域均值，不能推断单像素位深提升。

### 复测

将同一测试码流和三张 mpv 参考图置于本机 `data/compare312`，文件名为 `movie.mp4`、`srgb-0500.png`、`srgb-3500.png`、`srgb-7500.png`。按上文编译最新探针，在允许临时切换系统 HDR 的前提下运行。最后两条命令可以单独离线复核。

```powershell
$env:HDR_MOVIE_TEST='data/compare312/movie.mp4'
python -B web/tests/hdrGray.py --toggle
Remove-Item Env:HDR_MOVIE_TEST
python -B web/tests/hdrGray.py --check
python -B web/tests/hdrMpvMetrics.py
```

单独的 GPU 测试入口为 `node web/tests/hdrSdrGpu.mjs`。本机无头 Edge 提前退出，本轮用隔离 WebView2 执行相同测试和断言。模拟白位的渐变测试不更改系统 HDR。
