# 2.4 · H.264 单次硬编转发

[文档中心](README.md) · [角色分配](room-network-roles.md) · [共用出口与切换](screen-handover.md)

本地开发版实验。Windows 桌面端在加密智能房使用优先直连，开启投屏分发后，可在投屏的编码器列表选择「H.264 · 单次硬编转发（实验）」。普通 H.264、自动选择、语音保持原路径。协助者在智能开房的高级网络设置中，找到「投屏与加密」下的投屏分发方式，主动选择「智能选择 · 允许协助转发」。上行充足时仍可能直发。

## 工作方式与边界

- 投屏者通过 WGC 采集，D3D11 转 NV12，Media Foundation 硬件编码器输出 H.264 High Annex B。每帧只编码一次。加密分片使用独立类型 3，保留 H.265 和 AV1 原编号。协助者复制分片，无需转码。停看仍承担转发上行，此时可以停止本地解码。
- [能力协商](../web/src/utils/pairMedia.ts)按当前会话确认接收端 WebCodecs 能力，区分 1080p60 和更高档位。开始时成员能力不足、未知或硬编启动失败，回退到普通 H.264。投屏中途有不兼容成员加入时，提示改用普通 H.264，需重新开始投屏，不另开并行编码。
- [分片接收](../web/src/utils/webcodecsScreen.ts)允许投屏者直发的补帧替代转发路径上尚未收齐的副本。两条路径的残片分开处理，完整帧仍须通过验证，已播放的帧不重复播放。
- 同一家庭出口下，协助转发不一定减轻宽带压力。按实际跨出口副本计费，预算不足时配合动态码率。分发策略和切换条件见上方两篇文档。

## 本机七端 1080p60 对照

RTX 5070 Ti，目标 8 Mbps，1 个投屏端和 6 个 WebView2 观众。两组均使用[同一硬编链路](../desktop/src/hevc/encoder.rs)，对照六路直发与两位协助者各带两名观众。两组均未与普通 H.264 RTP 做性能比较。信令和预算在本机控制，媒体经过真实 WebRTC 连接。带宽取 ICE 候选对发送字节数除以投屏时长，含传输开销，不含完整物理链路开销。

### 实际窗口采集

采集 1920×1080 D3D11 测试窗口，走桌面采集、共享内存和发布流程，每组约 12 秒。观众计数截至解码后绘制到 Canvas。

| 指标 | 六路直发 | 两路加转发 |
|---|---:|---:|
| 投屏者上行 | 53.402 Mbps | 18.044 Mbps |
| 每位协助者上行 | 无 | 17.985 Mbps |
| 每位观众绘制 / 投屏帧数 | 722 / 722 | 720 / 720 |
| 稳态硬编耗时（按秒采样） | 约 1.7 ms | 1.7～1.8 ms |
| 解码提交至输出 P50 / P95 | 0.4 / 0.7 ms | 0.4 / 0.7 ms |
| 发布到绘制 P50 / P95 | 83.9 / 102.9 ms | 83.8 / 102.4 ms |
| 整卡编码 / 解码引擎平均利用率 | 3.0% / 12.6% | 3.0% / 13.1% |

投屏者上行减少约 66.2%，流量转由两位协助者分担。下游和上游收齐同一帧的时间差 P50 为 0.9 ms，P95 为 1.3 ms，绘制时间差 P95 为 1.1 ms。发布到绘制含同步缓冲，不含采集、编码和显示器扫描。整卡数据来自 nvidia-smi，涵盖同机全部客户端。测试窗口约 280 fps，未验证 CS2、完整影院渲染、音频、异地网络或长时间负载。

### 可重复帧源和故障

- 15 秒固定 NV12 帧源，六端各绘制 900/900。投屏上行从 50.570 降至 17.124 Mbps，转发组编码 P50 / P95 为 1.734 / 2.680 ms，额外一跳 0.6 / 1.2 ms。协助者中途停看，留出 400 ms 排空后没有新增解码，下游仍各绘制 900/900。
- 20 秒共用出口场景，注入 12 Mbps 预算时，编码目标降至 4.6 Mbps，测得出口约 9.95 Mbps。恢复到 24 Mbps 预算后，目标回到 8 Mbps，测得约 17.09 Mbps。六端各绘制 1200/1200。该测试模拟共享出口归属和预算，未限速真实路由器。
- 一条分支降至 3 Mbps 持续 2 秒再恢复，初测出现 139 ms 间隔。修复残片冲突后两次复测，受影响观众最长绘制间隔分别为 37、20 ms。强制退出协助者时为 21 ms。三轮存活观众均各绘制 720/720。H.265 和 AV1 回归各六端，每端绘制 600/600。

## 复测

在 Windows 仓库根目录使用已安装项目依赖的本地实验环境。准备独立目录，只放调试版 `SyncStage3D.exe` 和 `resources/web-dist/index.html`，后者为 `<body data-room-lab>Local AVC lab</body>`。不要指向日常使用的安装目录。窗口采集另需本机 D3D11 测试程序 `data/game-share-bench/game.exe`，按进程和窗口标题匹配。

```powershell
Set-Location desktop
cargo build --offline --locked --bin SyncStage3D --example bitrate-probe
Set-Location ..
$env:SYNCSTAGE_BENCH_GPU='1'
$env:SYNCSTAGE_BENCH_APP='data/sync-lab/SyncStage3D'
# 先确认此目录中的隔离测试壳已更新到本次构建
node web/tests/treeBench.mjs 12 h264 captureMesh,captureTree
node web/tests/treeBench.mjs 15 h264 rateMesh,rateStable,rateForward
node web/tests/treeBench.mjs 20 h264 rateShared,rateBranch,rateQuit
```

[测试入口](../web/tests/treeBench.mjs) · [客户端](../web/tests/treeBenchClient.js) · [统计口径](../web/tests/treeBenchReport.mjs) · [协议回归](../web/tests/pairMedia.test.mjs)。原始结果保存在本机 `data/tree-bench`，每次运行生成独立临时用户目录。
