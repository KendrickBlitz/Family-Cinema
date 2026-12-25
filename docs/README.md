# SyncStage 3D 影院文档中心

先看[当前交付状态与待办](release-readiness.md)，区分已发布、已部署、本地试用和未实现的功能。正式播放器以[更新日志](../CHANGELOG.md)为准，实验报告只反映当时的环境。

| 我想做什么 | 从这里开始 |
| --- | --- |
| 规划下一版、判断哪些问题阻塞上线 | [交付顺序、性能与整包验收](release-readiness.md) · [QA1 实机与 RC1 制品复核](qa1-rc1.md) · [AV14～AV17 存档兼容、捏脸与模型验收](avatar-compatibility.md) |
| 接手项目、追溯每阶段验证与发布边界 | [开发入口](../AGENTS.md) · [交接记录与本地预览进度](handoff.md) |
| 使用影院账号、同步人物与主队、恢复离线登录、检查近期登录与注册策略 | [A1～A12 影院账号、通行密钥与邀请注册](accounts.md) |
| 了解空间面板、社交侧栏、影院快捷控制及座椅重设计 | [UI1～UI7 空间界面设计](spatial-interface.md) · [UI8～UI9 与 AV1～AV2 空间锚定与坐姿动作](spatial-stage.md) |
| 调整放映期间的提醒、免打扰和投屏隐私 | [UI10 与 UI11 影院敲门与私信提醒](cinema-notifications.md) |
| 影院内投屏、选流、影库、画质和诊断 | [UI12～UI15 空间媒体面板与接收端入口](spatial-media.md) |
| 校准麦克风、使用影院语音面板、隔离试用智能开房 | [AUDIO1 与 AUDIO2 麦克风和影院通话](voice-controls.md) |
| 确认音视频加密、邀请、换钥、静音和紧急停播 | [SEC1～SEC4 通话和投屏隐私](media-privacy.md) |
| 核对服务端保留期限、代理日志、掉线期间的撤权和换钥 | [SEC5＋QA2 留存与多端重连](sec5-qa2.md) |
| 查看 Steam 与 Discord 调研、好友申请、屏蔽、在线、观影邀请与加密私聊评估 | [B1～B4 好友系统](friends.md) |
| 即时私聊、引用与撤回、隐私和多设备加密同步 | [B5～B9 好友私聊](private-messages.md) |
| 在私有管理中心配置凭据、模拟检查、试发、确认收件与回退 | [A9.1～A9.6 邮件服务与应急处理](mail-management.md) |
| 查看固定影院 ID、配置试点白名单、演练开房迁移与隔离恢复 | [A10 账号试点](account-pilot.md) |
| 配置阿里云邮件、管理发信密钥、验证手机扫码与恢复、追溯 5.3.0 上线 | [A8.5 验收与 A9～A11 上线记录](account-rollout.md) |
| 查询存储预算、检查加密备份、恢复授权库、安排后台开发 | [M0 存储、备份与恢复手册](storage-backup.md) |
| 首次绑定电脑、验证手机、撤销丢失设备、设置 AI 只读权限 | [M2 安全中心](management-identity.md) |
| M3 用户管理、组合邀请、开房授权、实时房间与 M3.6 快捷注册邀请 | [管理中心与备份恢复指南](private-console.md) |
| 使用道具音效、上传梗语音、同步中场音乐 | [智能房音效与音乐](room-sounds.md) |
| 核对 5.2 驱动超分、HDR 白位、首播停顿与发布条件 | [RTX 驱动接入与 HDR 校准](driver-video.md) |
| 理解当前架构、修改位置、构建和验收边界 | [技术总览与维护指南](technical-guide.md) |
| 排查房主口令、流代理、通行密钥并发、投屏释放和直连恢复 | [FIX1 与 FIX2 本地验证及代理配置](fix1-fix2.md) |
| 核对显卡采集、HDR 编码、独立解码器、直播时移、NAS 音轨及同步 | [FIX3 与 FIX4 本地试用和兼容性验证](fix3-fix4.md) |
| 排查控制中心首次卡顿、鼠标命中、账号排队、喊话和音效上传 | [FIX5 与 PERF1 本地验证](fix5-perf1.md) · [PERF2 满座、手绘与环视](perf2.md) · [PERF3 音频与面板首开](perf3.md) |
| 分批开放好友和私聊、检查代理与旧版人物同步 | [FIX6 与 FIX7 配置、兼容和回退](fix6-fix7.md) |
| 找个人设置、房间管理和投屏偏好 | [设置导航与回归检查](personal-settings.md) |
| 排查 10 位灰阶、HDR、暗场或高光问题 | [原生硬解和实时漫反射](hdr-pipeline.md) · [Windows 合成灰阶验收](hdr-gray-test.md) · [画质组件按需安装方案](picture-components-plan.md) |
| 编辑人物与涂鸦、导入导出及同步造型、核对 47 套队服、检查好友头像、回望与持物 | [AV3～AV8 人物外观、队服与同步协议](audience-design.md) · [AV9～AV13 造型编辑与分层彩绘](avatar-studio.md) |
| 评估待机银幕光影与播放性能边界 | [光阵与 RHRC 弧光待机动画](standby-hrc-research.md) |
| 授权设备、让宿舍的朋友开房、使用房间号 | [设备授权与邀请](device-host.md) · [智能开房原理和旧版兼容](room-lab.md) |
| 确认谁在直连、谁在中继，排查能进房但没声音 | [网络面板](smart-network.md) · [恢复机制与运维](media-recovery.md) · [TURN/TLS 443](turn-tls.md) · [信令和媒体共用 443](shared-443.md) · [低帧诊断与恢复](turn-443-recovery.md) |
| 找某项功能的实现、影响范围和验收入口 | [功能台账](features.md) |
| 编写一次更新、打包、上线、回滚 | [版本准入、自动更新、跨版迁移与恢复](update-policy.md) · [发布手册与变更模板](release-runbook.md) · [私有部署配置](private-deployment.md) |

## 版本与环境

| 范围 | 维护状态 |
| --- | --- |
| Windows 正式版 | 5.4.1 已在自建更新源和 [GitHub Release](https://github.com/KendrickBlitz/Family-Cinema/releases/tag/v5.4.1) 发布，修复大厅更新提醒和进场动画重播 |
| 联合发布 | [5.4.0 制品和验收](qa1-rc1.md)。协调服务已更新，最低版本保留 5.3.0 |
| 兼容性 | 最低支持 5.3.0，升级到 5.4.1 为可选更新。旧版大厅未显示提醒时，可在「设置 → 组件与更新 → 检查更新」手动获取 |
| 可选画质 | HDR 增强、自动管理和联合超分按设备与用户选择启用，保留普通 SDR 回退 |
| 自建服务 | 已兼容独立信令，地址维护已部署。443 独占和共用两种方案都只在隔离环境测试，正式协调入口仍为 12443 |
| 服务能力 | 开放基础好友和造型同步。在线状态、定向邀请、私聊保持关闭 |
| 管理端 | [M3.7](private-console.md) 已安装并部署，支持候选自动校验、一键全量和最低版本管理 |
| 发布后跟踪 | 见[分模块检查及待定扩展](release-readiness.md)，含目标代理实测、跨版本外观、真实双机、异地中继和真实满座性能 |

## 专项资料

- 投屏和分发依次参阅 [CS2 验收](cs2-screen-share.md)、[视频转发](video-tree-lab.md)、[选点与恢复](auto-tree-lab.md)、[音画同步](screen-sync-lab.md)、[动态码率](screen-rate-lab.md)、[按需观看](peer-watch-lab.md)、[网络分工与故障交接](room-network-roles.md)、[共用出口与切换实测](screen-handover.md)、[H.264 单次硬编转发](h264-relay.md)、[低上行智能编码](low-uplink.md)、[自动选编码和观众银幕反馈](smart-encoding.md)、[自适应投屏与实测](adaptive-video.md)。
- 银幕和画质参阅 [画面增强](picture-enhancement.md)、[RTX 视频](rtx-video.md)、[接收端超分与 HDR 实验](receiver-super-resolution.md)、[银幕抗锯齿](screen-antialiasing.md)、[超采样](scene-supersampling.md)、[缓存与 SMAA](scene-cache-smaa.md)。
- 空间与材质参阅 [影院设计](theater-salon.md) 和 [烘焙](theater-bake.md)。
- 历史基线参阅 [早期测量](phase0-baseline.md) 和 [WebView2 体积计划](webview2-size-reduction-plan.md)。这些数字不作为新版承诺。

## 维护约定

每个用户可见改动在台账有归属，在专项文档有验证方法，正式发布后在更新日志有版本号。网络改动分别标记客户端、协调服务和媒体节点的部署状态。新增文档从本页链接，移动文件后在仓库根目录运行 `node scripts/check-docs.mjs`。不要提交邀请码、私钥、完整邀请、Cookie、带令牌的 URL 或未经脱敏的日志。
