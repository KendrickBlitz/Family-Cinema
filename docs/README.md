# SyncStage 3D 影院文档中心

以 [更新日志](../CHANGELOG.md) 标记已经发布的行为。本文档记录当前分支能力，实验报告只反映报告中的环境。

| 我想做什么 | 从这里开始 |
| --- | --- |
| 使用影院账号、同步人物与主队、管理登录设备、检查注册策略 | [A1～A8.5 影院账号、通行密钥与邀请注册](accounts.md) |
| 在私有管理中心配置凭据、模拟检查、试发、确认收件与回退 | [A9.1～A9.6 邮件服务与应急处理](mail-management.md) |
| 查看固定影院 ID、配置试点白名单、演练开房迁移与隔离恢复 | [A10 账号试点](account-pilot.md) |
| 配置阿里云邮件、管理发信密钥、验证手机扫码与恢复、安排 5.3.0 上线 | [A8.5 验收与 A9～A11 计划](account-rollout.md) |
| 查询存储预算、检查加密备份、恢复授权库、安排后台开发 | [M0 存储、备份与恢复手册](storage-backup.md) |
| 首次绑定电脑、验证手机、撤销丢失设备、设置 AI 只读权限 | [M2 安全中心](management-identity.md) |
| 发放开房授权、设置独立口令和离线密钥 | [管理中心与备份恢复指南](private-console.md) |
| 使用道具音效、上传梗语音、同步中场音乐 | [智能房音效与音乐](room-sounds.md) |
| 核对 5.2 驱动超分、HDR 白位、首播停顿与发布条件 | [RTX 驱动接入与 HDR 校准](driver-video.md) |
| 理解当前架构、修改位置、构建和验收边界 | [技术总览与维护指南](technical-guide.md) |
| 找个人设置、房间管理和投屏偏好 | [设置导航与回归检查](personal-settings.md) |
| 排查 10 位灰阶、HDR、暗场或高光问题 | [原生硬解和实时漫反射](hdr-pipeline.md) · [Windows 合成灰阶验收](hdr-gray-test.md) · [画质组件按需安装方案](picture-components-plan.md) |
| 编辑人物、核对 27 队服装、排查多人外观不同步 | [人物外观、队服与同步协议](audience-design.md) |
| 评估待机银幕光影与播放性能边界 | [光阵与 RHRC 弧光待机动画](standby-hrc-research.md) |
| 授权设备、让宿舍的朋友开房、使用房间号 | [设备授权与邀请](device-host.md) · [智能开房原理和旧版兼容](room-lab.md) |
| 确认谁在直连、谁在中继，排查能进房但没声音 | [网络面板](smart-network.md) · [恢复机制与运维](media-recovery.md) · [TURN/TLS 443](turn-tls.md) · [信令和媒体共用 443](shared-443.md) · [低帧诊断与恢复](turn-443-recovery.md) |
| 找某项功能的实现、影响范围和验收入口 | [功能台账](features.md) |
| 编写一次更新、打包、上线、回滚 | [发布手册与变更模板](release-runbook.md) · [私有部署配置](private-deployment.md) |

## 版本与环境

| 范围 | 维护状态 |
| --- | --- |
| Windows 正式版 | 5.3.0。支持邀请注册、通行密钥、账号恢复与开房授权迁移 |
| 兼容性 | 账号版最低支持 5.3.0，房主和来宾均须升级。旧客户端仍可下载更新 |
| 可选画质 | HDR 增强、自动管理和联合超分按设备与用户选择启用，保留普通 SDR 回退 |
| 自建服务 | 已兼容独立信令，地址维护已部署。443 独占和共用两种方案都只在隔离环境测试，正式协调入口仍为 12443 |
| 上线前缺口 | 异地入站、目标 NAT 的中继回程、长时间多人和弱网实测 |

## 专项资料

- 投屏和分发依次参阅 [CS2 验收](cs2-screen-share.md)、[视频转发](video-tree-lab.md)、[选点与恢复](auto-tree-lab.md)、[音画同步](screen-sync-lab.md)、[动态码率](screen-rate-lab.md)、[按需观看](peer-watch-lab.md)、[网络分工与故障交接](room-network-roles.md)、[共用出口与切换实测](screen-handover.md)、[H.264 单次硬编转发](h264-relay.md)、[低上行智能编码](low-uplink.md)、[自动选编码和观众银幕反馈](smart-encoding.md)、[自适应投屏与实测](adaptive-video.md)。
- 银幕和画质参阅 [画面增强](picture-enhancement.md)、[RTX 视频](rtx-video.md)、[接收端超分与 HDR 实验](receiver-super-resolution.md)、[银幕抗锯齿](screen-antialiasing.md)、[超采样](scene-supersampling.md)、[缓存与 SMAA](scene-cache-smaa.md)。
- 空间与材质参阅 [影院设计](theater-salon.md) 和 [烘焙](theater-bake.md)。
- 历史基线参阅 [早期测量](phase0-baseline.md) 和 [WebView2 体积计划](webview2-size-reduction-plan.md)。这些数字不作为新版承诺。

## 维护约定

每个用户可见改动在台账有归属，在专项文档有验证方法，正式发布后在更新日志有版本号。网络改动分别标记客户端、协调服务和媒体节点的部署状态。新增文档从本页链接，移动文件后在仓库根目录运行 `node scripts/check-docs.mjs`。不要提交邀请码、私钥、完整邀请、Cookie、带令牌的 URL 或未经脱敏的日志。
