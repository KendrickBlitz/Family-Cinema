# SyncStage 3D 技术总览与维护指南

[文档中心](README.md) · [功能台账](features.md) · [发布手册](release-runbook.md) · [已发布版本](../CHANGELOG.md)

本页对应 Windows 5.3.0。[影院账号](accounts.md)与[升级和授权迁移](account-rollout.md)单独维护。更新内容见[更新日志](../CHANGELOG.md)。早期实验报告中的版本与数据保留原始测试口径，实际分发以正式构建为准。

## 1　修改入口与职责

[A1～A8.5 影院账号](accounts.md) 使用邮箱验证与一次性账号邀请。已有账号可以绑定通行密钥。正式节点使用托管邮件，测试使用模拟收件箱。密钥撤销记录需随主库一起备份。智能开房权限绑定永久 UID，用户确认迁移后原设备凭据失效。Windows 只对明确选择信任的电脑持久化会话。[DirectMail 本机验收](account-rollout.md)覆盖注册、再次登录及找回。首次恢复提醒未收到，专项复测确认送达。账号版首发最低支持 5.3.0，按[切换步骤](account-rollout.md)验证更新、旧版拒绝与存量授权迁移。

管理侧的存储预算、快照、恢复演练和账号系统迁移前置条件见 [M0 运维手册](storage-backup.md)。备份任务与影院进程独立运行。部署配置、凭据、恢复工具及私有管理脚本不进入公开源码和桌面包。

[私有管理中心](private-console.md) 独立安装在管理电脑。[M2 安全中心](management-identity.md) 通过受限 SSH 通道分别处理 TPM 设备签名和 AI 健康摘要。手机验证、设备授权及撤销在服务器执行。影院开房设备、管理电脑、观众账号和平台登录各自独立。

| 运行位置 | 关键代码 | 职责和边界 |
|---|---|---|
| Windows 主进程 | [启动](../desktop/src/main.rs)、[窗口生命周期](../desktop/src/webview/host.rs)、[桥接](../desktop/src/webview/bridge.rs) | 建立 WebView2、本地资源服务、原生会话。页面切换、窗口关闭、异步回复和资源释放要一起检查 |
| 桌面界面 | [Web 入口](../web/src/main.tsx)、[预加载接口](../desktop/resources/preload.js)、[类型声明](../web/src/vite-env.d.ts) | React 管理房间状态、交互和设备偏好。桥接接口变更需同步 Rust、预加载脚本和 TypeScript |
| 家庭房 | [本机服务](../desktop/src/server/)、[路由器映射](../desktop/src/sys/upnp.rs)、[常规服务](../server/src/index.ts) | 分开诊断房间 HTTP、信令与 ICE 媒体。公网地址回环只能验证回环 |
| 道具、音效与音乐 | [上传约定与实测](room-sounds.md) · [房间音效库](../server/src/labSounds.ts) · [接收端](../web/src/utils/roomSounds.ts) | 智能房按会话鉴权，临时密文随关房清理。音乐按服务器时钟定位，房主控制全场播放 |
| 智能房 | [部署目录](../deploy/room-lab/)、[直连](../web/src/utils/pairMedia.ts)、[网络策略](../web/src/utils/roomNetwork.ts) | 协调服务负责授权与发现。真实媒体路径按成员确认。服务器能被访问不代表 UDP 或中继可用 |
| 投屏发送 | [窗口列表](../web/src/utils/captureCatalog.ts)、[采集](../desktop/src/capture/)、[编码](../desktop/src/hevc/encoder.rs) | 获取窗口、选择采集模式、编码与主动降载。修改时检查模式切换、权限差异和前台游戏帧时间 |
| 播放与影院 | [观众播放](../web/src/hooks/useViewerStream.ts)、[解码](../web/src/utils/webcodecsScreen.ts)、[影院场景](../web/src/components/Theater3DStage.tsx) | 画面和字幕根据本地视角合成。发送时的分辨率、接收时的帧数、显示时的分辨率分别记录 |
| 人物与队服 | [编辑器](../web/src/components/LobbySettings.tsx)、[外观合成](../web/src/utils/favoriteTeams.ts)、[角色动作](../web/src/utils/theaterAvatar.ts)、[协议](audience-design.md) | 便装和主队分开保存。成员快照携带外观，队服、背号与动作由各端生成 |
| 本机更新 | [更新器](../desktop/src/updater.rs)、[打包](../scripts/build-desktop-win.ps1) | 原生二进制和 Web 静态资源保持配套。独立 AI 组件按完整包规则处理，单独核验清单和组件授权 |

## 2　从用户动作追到实现

### 开房与入场

1. 先记录智能房、局域网、家庭公网或云端模式。智能房首次授权、已授权设备、房间号与协议邀请分别见[设备授权](device-host.md)。一次性开房凭据不可出现在问题报告中。
2. 记录房主和来宾的房间状态及真实连接路径。若能敲门、发消息、听喊话而实时语音或投屏缺失，检查[媒体恢复](media-recovery.md)和[网络识别](smart-network.md)。先确认双方是否发布或订阅轨道，再看候选对、接收字节增量与丢包。
3. 直连、观众协助转发、服务器中继分别按[网络职责](room-network-roles.md)和[切换](screen-handover.md)验证。关闭观看时保留仍在服务下游的转发任务。隐藏 IP 时检查是否发生意外的好友直连。
4. [共享 443](shared-443.md)和[受限网络](turn-443-recovery.md)属于隔离实验。修改客户端与正式启用监听、修改证书或映射分开验收。未取得异地对端时不得填写跨网通过。

### 实时语音与投屏

- 输入设备、降噪、语音触发和按键说话从[语音输入](../web/src/hooks/useVoiceInput.ts)进入。对端实听、静音、暂停通话和本地监听分别验证。普通与空间语音共用同一份远端音频，复测时确认单次播放，避免叠加两个监听路径。
- 投屏要区分媒体轨道与按编码访问单元传输的画面。后者接收时先完成分片、认证、补包和调度，再交给解码器。不要在转发节点套用本地超分、HDR 映射或画面滤镜。
- 编码能力取[实际试编和试解](smart-encoding.md)，结合[内容与带宽](adaptive-video.md)调整。AV1、HEVC、H.264 都要测，保留不能解码的旧设备用例。发生低帧时先比较发送、接收、解码、银幕四处计数，再决定是否调整网络。
- 房主退出、节点断开、最小化或退出房间后分别检查通话、投屏、子进程、映射和定时器。游戏性能结论按[CS2 验收](cs2-screen-share.md)记录，浏览器回放数据不能替代游戏帧时间。

### 选流、播放与渲染

- [平台解析](../desktop/src/stream_resolver/)和[访客本地播放](../web/src/hooks/useViewerStream.ts)决定每端可用的清晰度。跨平台搜索、登录和切换线路要覆盖访客未登录的情况。只同步必要的媒体标识与时间，排障时不收集完整带签名地址。
- [播放同步](../web/src/hooks/useSyncPlayer.ts)与投屏队列分别调试。测试快进、暂停、切源、时移、迟到加入和恢复。暂停时仍应保留最后可用的影片画面。
- [驱动超分与 HDR 校准](driver-video.md)覆盖当前 5.2 接收端、首播停顿排查、组件边界和验证步骤。NVIDIA 增强使用内置驱动进程，公开包排除 RTX SDK。
- SDR 画面按[超分策略](receiver-super-resolution.md)处理，场景抗锯齿、字幕与影片采样分开。HDR 按[10 位解码与漫反射](hdr-pipeline.md)处理。检查遮挡与弹幕时应采集最终窗口，单独导出 WebGL 画布可能只有透明银幕。
- 静态建筑光见[烘焙](theater-bake.md)，不含动态影片发光。房间开关灯同步，全局播放不应被观众自己的显示模式、音量、光效或低负载选项修改。

### 外观、主队与房间同步

- 在[个人设置](personal-settings.md)编辑外观。先区分便装、当前主队覆盖后的造型、服务端返回的成员快照和查看者本地渲染。发型为 0、勾选主队时戴眼镜、取消主队后恢复原帽、分组清空都要覆盖。
- 维护[字段约定](audience-design.md)时同时检查 Rust 内置房间和 TypeScript 常规服务、协调服务。旧版协调服务可能丢弃新字段。先在新版内置房间做同版对照，再排查智能房。同步外观不需要改动 LiveKit。
- 只改造型时核对打包后的 Web 资源。涉及房间状态还要核对房主 EXE 或独立服务构建。外观与昵称的显示选项由查看方控制。

## 3　开发与验证

在 desktop 目录运行 Cargo，以加载 [.cargo/config.toml](../desktop/.cargo/config.toml) 的 x64 MSVC 静态运行库设置。使用锁文件对应的 Node、Rust MSVC 工具链、Windows SDK 和 WebView2。桌面端新增 C++ 构建步骤，需要 Visual Studio 的 x64 C++ 桌面开发组件。命令从仓库根目录执行。完整依赖恢复与服务端步骤见[发布手册](release-runbook.md)。

```powershell
node scripts/check-docs.mjs
npm.cmd --prefix web run build
npm.cmd --prefix server run build
node --test web/tests/*.test.mjs
node --test server/tests/*.mjs
Push-Location desktop
try {
    cargo test --locked --bin SyncStage3D
    cargo build --release --locked --bin SyncStage3D
} finally {
    Pop-Location
}
git diff --check
```

| 改动 | 最少的本地验证 | 需要额外环境的验证 |
|---|---|---|
| 人物与队服 | 分组重置、主队覆盖与恢复、座位间距、双端敲门和外观广播 | 新旧服务混用、真实多人满座、播放中换装和资源回收 |
| 画面与 HDR | SDR、PQ、HLG、暂停、切源、原生解码回退、黑场、减少闪烁 | 多显示器、不同驱动、长时 4K、真实 HDR 源与游戏并发 |
| 采集与编码 | 模式枚举、窗口退出、动态切换、停止释放 | CS2 前台、不同 GPU、不同刷新率与带宽 |
| 信令与传输 | 双端授权、断网、恢复、旧协议、切换路径 | 异地 NAT、受限网络、不同路由器和多端长时负载 |
| 人物与队服 | [编辑器](../web/src/components/LobbySettings.tsx)、[外观合成](../web/src/utils/favoriteTeams.ts)、[角色动作](../web/src/utils/theaterAvatar.ts)、[协议](audience-design.md) | 便装和主队分开保存。成员快照携带外观，队服、背号与动作由各端生成 |
| 本机更新 | 旧副本安装、启动、检查关键资源、故障回滚 | 经授权的测试更新通道与正式通道分别验收 |

## 4　记录与维护

保留输入来源、分辨率、编码、真实路径、复现步骤、预热时间、观测时间、异常日志和未完成项。区分“实验支持”“本机验证”“异地验证”“已发布”。更新功能时维护[功能台账](features.md)、具体专题和必要的回归用例。只有正式发布时才更新发布基线。
