# 影院功能台账

[当前交付状态与待办](release-readiness.md) · [技术总览](technical-guide.md) · [分阶段验证](handoff.md)

## 本地开发与独立交付

下表按改动定位代码。5.4.0 的[制品与实测范围](qa1-rc1.md)单独记录。协调服务已开放基础好友，在线状态、定向邀请和私聊暂时关闭。管理程序单独交付。

| 模块 | 入口与行为 | 主实现 | 验收说明 |
| --- | --- | --- | --- |
| A12 | 签名、隐私、信任登录与设备记录 | [账号面板](../web/src/components/AccountCenter.tsx) · [会话](../desktop/src/sys/device_access.rs) | [账号协议](accounts.md) |
| M3.1～7 | 用户与权限、注册邀请、实时房间、版本管理。M3.7 已安装并部署 | [私有管理中心](private-console.md) | [存储和恢复](storage-backup.md) |
| B1～4 | 好友、在线、观影邀请 | [界面](../web/src/components/FriendsCenter.tsx) · [关系](../server/src/friends.ts) · [活动](../server/src/friendActivity.ts) | [好友](friends.md) |
| B5～9 | 文字私聊、引用、撤回、设备同步 | [会话](../web/src/components/PrivateChat.tsx) · [原生处理](../desktop/src/sys/chat.rs) · [投递](../server/src/privateMessages.ts) | [私聊](private-messages.md) |
| UI1～9、AV1～2 | 玻璃面板、播放条、座椅、原生环视与人物转向 | [面板](../web/src/components/SpatialPanel.tsx) · [场景](../web/src/components/Theater3DStage.tsx) · [鼠标](../desktop/src/webview/seat_mouse.rs) | [空间界面](spatial-interface.md) · [场景交互](spatial-stage.md) |
| UI10～13 | 敲门、匿名消息提醒、投屏和选流 | [提醒](../web/src/components/CinemaNotice.tsx) · [投屏](../web/src/components/ScreenSharePanel.tsx) · [选流](../web/src/components/SourceShelf.tsx) | [提醒隐私](cinema-notifications.md) · [媒体面板](spatial-media.md) |
| AUDIO1～2 | 增益、校准、空间语音控制 | [麦克风](../web/src/components/MicControls.tsx) · [校准](../web/src/utils/micTuning.ts) | [双机和回环验证](voice-controls.md) |
| AV3～17 | 造型存档、导入导出、账号同步、撤销与重做、按住对比、局部预设、脸型与五官精调、妆容、分层彩绘、手绘前发、三项目 47 套队服、头像、坐姿、应援收纳与环视 | [造型存档](../web/src/components/AvatarArchive.tsx) · [编辑器](../web/src/components/LobbySettings.tsx) · [五官](../web/src/components/FaceControls.tsx) · [模型](../web/src/utils/theaterAvatar.ts) · [头像](../web/src/components/FriendPortrait.tsx) | [外观、裁片和动作](audience-design.md) · [精调与分层彩绘](avatar-studio.md) · [AV14～17 存档保护、编辑与手绘曲面](avatar-compatibility.md) |
| PERF3 | 语音按需初始化、默认设备去重、控制中心及子页展开 | [混音输出](../web/src/utils/voiceOutput.ts) · [面板过渡](../web/src/hooks/usePanelTransition.ts) | [入口对照与设备验收](perf3.md) |
| PERF2 | 影院满座更新预算、手绘曲面复用、镜头外人物和控制中心准心优化 | [预算](../web/src/utils/audienceBudget.ts) · [影院](../web/src/components/Theater3DStage.tsx) · [准心](../web/src/utils/spatialAim.ts) | [本机对照与剩余性能验收](perf2.md) |
| FIX1～5、PERF1 | 权限、媒体释放、采集、同步与首开性能 | [权限和音视频](fix1-fix2.md) · [采集和播放](fix3-fix4.md) | [稳定性和性能](fix5-perf1.md) |
| FIX6～7 | 社交模块开关、私聊代理、跨版外观保存 | [协调服务](../server/src/coordinator.ts) · [账号](../server/src/accounts.ts) · [客户端](../web/src/hooks/useCinemaAccount.ts) | [隔离测试与回退](fix6-fix7.md) |

## 已发布基线和专项实验

**5.4.0**　空间控制、第一人称环视、语音增益、投屏接收与隐私操作、新版人物与存档、基础好友、智能房换钥和分批更新已交付。见[正式发布与旧版升级实测](qa1-rc1.md)。

**5.3.0**　[影院账号](accounts.md)支持邀请码注册、固定影院 ID、通行密钥、资料同步、设备管理、账号恢复和开房名额迁移。

**5.2.0**　[驱动超分与 HDR 校准](driver-video.md)涵盖画质面板、组件与更新、单屏观感确认、联合处理及性能回退。验收时分开记录驱动可用、实际激活和回退三种状态。

[文档中心](README.md) · [发布手册](release-runbook.md)

[账号 A1～A8.5](accounts.md) 包含凭邀请注册、邮箱与通行密钥登录、可信电脑、换绑、一次性恢复和账号开房授权。私有管理中心可暂停注册、发放邀请并调整发信上限。5.3.0 已对账号、开房和入场执行最低版本检查，正式切换后仅支持 5.3.0 及以上。本页下表的音频编号独立。

运维基线单独追踪 [M0.1～M0.6 存储与备份](storage-backup.md)。它运行在管理电脑和服务器上，不依赖客户端升级。

[M1.1～M1.5 管理中心](private-console.md) 已在管理机提供本地登录、运行总览、服务与容量告警、设备授权、操作审计与隔离还原。独立恢复口令和离线密钥由管理员自行启用。

[M2.1～M2.7 安全中心](management-identity.md) 已提供 TPM 签名登录、手机动态码、服务端白名单、操作分级、AI 只读摘要、设备撤销和管理恢复码。首次绑定需管理员本人完成。现有独立运维及发版通道保持原权限。

台账按用户操作定位代码。默认以 Windows 5.4.0 为发布基线。标有预览、隔离的能力单独验收。源码路径可点击，验收列同时涵盖自动测试和真机操作。

| 编号 | 入口与行为 | 主实现 | 最小验收 |
| --- | --- | --- | --- |
| R1 | 首页创建、加入、设备授权、敲门、结束房间 | [协调服务](../server/src/coordinator.ts) · [授权](../server/src/deviceAccess.ts) | 首次兑换、重复使用被拒、次次免码、访客六位号、旧版完整邀请、房主退出。[房间用例](../web/tests/smartRoom.test.mjs) |
| R2 | 高级网络中的局域网、家庭公网、云服务器 | [本地服务](../desktop/src/server/) · [常规房间](../server/src/index.ts) | 不依赖智能房授权。确认本机服务关闭后端口回收，外网分别看信令和媒体 |
| R3 | 信号面板、直连、隐藏 IP、按成员回退 | [路径采样](../web/src/utils/roomNetwork.ts) · [双端媒体](../web/src/utils/pairMedia.ts) | [候选对判定](../web/tests/networkPath.test.mjs) 和 [直连切换](../web/tests/pairMedia.test.mjs)。隐私模式不建立好友直连 |
| R4 | 预览版独立信令和断网恢复 | [恢复策略](../web/src/utils/mediaRecovery.ts) · [维护器](../deploy/room-lab/media-watch.py) | [恢复用例](../web/tests/mediaRecovery.test.mjs)。断开 LiveKit 后健康直连继续，有人时禁止重建 |
| R5 | 隔离验证的 TURN/TLS 443 | [可选配置](../deploy/room-lab/compose.turn-tls.yaml) · [探针](../deploy/room-lab/media-probe.mjs) | [完整矩阵](turn-tls.md) 和 [信令共用 443](shared-443.md)。[低帧保护和启动提示](turn-443-recovery.md) 验证开麦顺序、导播台排队指标、受限和恢复画质 |
| R6 | 智能房视频预算、分配和交接 | [调度器](../web/src/utils/videoTree.ts) · [预算](../web/src/utils/roomNetwork.ts) | [分配策略](room-network-roles.md)、[交接与共用出口实测](screen-handover.md) 和 [单元用例](../web/tests/videoTree.test.mjs)。验证退出、拥塞、恢复、旧版和主动停看 |
| A1 | 开麦、静音、按键说话、输入设备、降噪与监听 | [输入](../web/src/hooks/useVoiceInput.ts) · [音视频](../web/src/hooks/useVoiceAndScreen.ts) | 戴耳机，两端交替说话。检查前台游戏、松键静音、切换设备、麦克风测试后无残留监听 |
| A2 | 普通与空间语音、个人音量、电影声和投屏声 | [音视频](../web/src/hooks/useVoiceAndScreen.ts) | 每人一路可听输入，换座只改变空间语音。无自己的回声，检查独立音量、暂停通话和短喊话 |
| S1 | 选窗口、显示器、编码和音频 | [原生采集](../desktop/src/capture/) · [分片](../web/src/utils/webcodecsScreen.ts) | H.264、H.265、AV1 分开测。核验真实接收尺寸、解码帧率、银幕更新、声音和游戏帧时间 |
| S2 | 停看、后台、协助转发、同步、动态码率 | [观看状态](../web/src/hooks/useScreenWatching.ts) · [观众管理](../web/src/utils/screenAudience.ts) | [按需观看](peer-watch-lab.md) 和 [弱网](screen-rate-lab.md)。转发者关闭本地画面后下游仍可看 |
| S3 | 智能房 H.264 单次硬编转发（实验） | [硬件编码](../desktop/src/hevc/encoder.rs) · [协商](../web/src/utils/pairMedia.ts) | [七端测试与操作](h264-relay.md)。验证旧版回退、转发者停看、退出和拥塞恢复 |
| S4 | 低上行智能编码、单入口分发 | [原生硬编](../desktop/src/hevc/encoder.rs) · [预算](../web/src/utils/roomNetwork.ts) · [选路](../web/src/utils/videoTree.ts) | [四档限速和接收端 VMAF](low-uplink.md)。验证旧成员回退、转发者退出、接收端冷启动 |
| S6 | 直播中编码切换、游戏 GPU 保护 | [发送](../desktop/src/capture/switch_encoder.rs) · [保护](../desktop/src/capture/gpu_guard.rs) · [播放](../web/src/utils/webcodecsScreen.ts) | [切换与压力实测](smart-encoding.md)。检查交接首帧、保护恢复、手动路径隔离 |
| S5 | 自动选编码、硬件试编试解、银幕反馈 | [选择策略](../web/src/utils/smartCodec.ts) · [硬编探测](../desktop/src/capture/codec_probe.rs) · [接收探测](../web/src/utils/decoderProbe.ts) | [七端画质和性能](smart-encoding.md)。核对混合设备、慢解码、路由变化与停看 |
| V1 | 选流、赛程、直播间搜索、平台登录、切换线路 | [桌面解析](../desktop/src/stream_resolver/) · [房内选流](../web/src/hooks/useRoomStreamSelection.ts) · [访客播放](../web/src/hooks/useViewerStream.ts) | 访客无登录与独立登录各测一次，不共享 Cookie。确认本地换清晰度、主播换源、停止播放 |
| V2 | 同步观影、本地媒体、时移、暂停和恢复 | [同步](../web/src/hooks/useSyncPlayer.ts) · [媒体库](../server/src/nasLibrary.ts) · [时移](../desktop/src/timeshift.rs) | 快进、迟到入房、暂停不闪占位画面，恢复后主客时间收敛 |
| V3 | 弹幕、截图、GIF | [实时弹幕](../web/src/hooks/useLiveDanmaku.ts) · [画面捕获](../web/src/hooks/useFrameCapture.tsx) | 调整密度、区域和字号，换源后旧弹幕停止。核实导出内容、取消和长时观看的流畅度 |
| C1 | 座位、主队、人物动作、昵称、道具与音效 | [场景交互](../web/src/hooks/useCinemaControls.ts) · [音效](../server/src/soundboard.ts) | 两端换座、主队和动作同步，昵称本地开关。道具不会抢占语音设备 |
| C1a | 智能房特殊音效、加密上传、BGM 与发送房子独立音效 | [房间音效库](../server/src/labSounds.ts) · [音频调度](../web/src/utils/roomSounds.ts) · [交互面板](../web/src/components/SideInteractionDock.tsx) | [三端验收](room-sounds.md)，覆盖房间隔离、晚入房、重连、禁言及停止 |
| C2 | 开关灯、银幕漫反射、材质、抗锯齿和画质增强 | [银幕光](../web/src/hooks/useScreenLight.ts) · [场景质量](../web/src/hooks/useSceneQuality.ts) · [画面设置](../web/src/hooks/usePicture.ts) | 固定机位检查暗场、移动高光和摩尔纹，房间灯光同步。静态烘焙排除动态银幕光。验证投屏时降载 |
| C2a | 5.2 驱动增强、联合调度与校准 | [D3D11 处理](../desktop/rtx/driver-probe.cpp) · [银幕调度](../web/src/utils/hdrCinema.ts) | [当前验证矩阵](driver-video.md)。区分关闭、单开、联合、超载、发灰和重试 |
| C3 | 接收端超分、双引擎与 GPU 共享纹理 | [超分策略](../web/src/utils/receiverSR.ts) · [共享纹理](../desktop/src/webview/texture.rs) | [画质对照与部署范围](receiver-super-resolution.md)。原画、增强、禁用、超载和组件缺失分别测 |
| C4 | 3.7D–3.8I 本机 HDR、按需解码、共享纹理、H.264 回退、漫反射和采集白点 | [组件校验](../desktop/src/codec.rs) · [D3D11VA](../desktop/codec/decode.cpp) · [原生硬解](../desktop/src/webview/hdr_decode.cpp) · [FP16](../web/src/utils/hdrRenderer.ts) · [光照探针](../web/src/utils/hdrLight.ts) | [验收条件与复测](hdr-pipeline.md)。检查扩展引导、白点、10 级灰阶、全黑、半屏闪光、关键帧接管与设备丢失 |
| C5 | 基础人物造型、视线与应援、27 套 CS2 队服、分组编辑及房间同步。三项目 47 套见上表 AV3～17 | [偏好](../web/src/utils/avatarPreferences.ts) · [模型](../web/src/utils/theaterAvatar.ts) · [裁片](../web/src/utils/jerseyCuts.ts) · [房间协议](audience-design.md) | 两端进房、换座、取消主队、只重置五官、旧服降级、转头与靠背间距 |
| C6 | 3.9～3.13 本地 HDR 输出、SDR 高光增强、系统状态恢复和显示器检测（预览） | [HDR 面板](../web/src/components/HdrPanel.tsx) · [显示链路与限制](hdr-pipeline.md) | 分别核对 Windows 信号、显示器菜单、影院实际输出、发灰回退与退出恢复，记录未确认项 |
| U1 | 检查更新、完整包与补丁 | [UPDATE1～5 版本准入、自动更新、迁移、恢复与灰度发布](update-policy.md) · [更新器](../desktop/src/updater.rs) · [发布脚本](../scripts/publish-update.ps1) | 用旧版副本更新、重启、核对版本与新增功能，错误签名必须拒绝 |

## 发现问题时

记录构建来源、房间类型、角色、对端版本、前后台和观看开关，再记录复现步骤与前后两次统计。语音检查实际音轨和电平，投屏同时检查接收字节、解码帧和银幕更新。房间已连接、五秒喊话可用、节点延迟很低都不能单独证明实时媒体正常。
