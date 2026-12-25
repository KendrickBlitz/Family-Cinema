# 影院更新与回滚手册

[文档中心](README.md) · [功能台账](features.md) · [更新日志](../CHANGELOG.md)

**账号版切换**　5.3.0 首发时最低版本固定为 5.3.0，后续发布不得低于此值。先按[试点清单](account-rollout.md)验证旧客户端可收到已签名的更新包、新客户端可授权开房、旧客户端无法入场。未获发布许可前保持正式清单和服务不变。

智能房音效库涉及客户端和协调服务。请按[上线和回滚说明](room-sounds.md)验证新旧客户端、上传预检、房间隔离及跨端停止。新房子拟音随 Web 资源更新，不增加原共享音效目录的文件数。

## 1　决定影响范围

先用下表记录一次变更。把结论放在对应专项文档，正式发布时再把用户可感知的部分写入更新日志。

| 记录项 | 填写内容 |
| --- | --- |
| 标识 | 功能编号、提交、构建日期、旧版本和目标版本 |
| 用户影响 | 角色、房间模式、入口、默认值、权限、开关和降级行为 |
| 发布单元 | Windows 外壳、Web 资源、协调服务、媒体服务、路由器、证书分别填写 |
| 兼容性 | 旧客户端接新服务、新客户端接旧服务、混用时的行为 |
| 证据 | 设备、网络、输入素材、观察时长、实测值、未覆盖项、日志脱敏 |
| 撤回 | 触发条件、上一份可用制品和配置、验证人、回滚结果 |

涉及开房、授权或信令时，先用隔离实例验证旧协议。涉及媒体服务时，检查活动房间与媒体节点后才安排维护。发布客户端不会自动部署协调服务和网络配置。

## 2　本地门禁

在仓库根目录使用 PowerShell。以锁文件恢复依赖。测试依赖服务端编译产物，先构建再运行。每步退出码须为零。

```powershell
npm.cmd --prefix server run build
npm.cmd --prefix web run build
node --test web/tests/*.test.mjs
node --test server/tests/*.mjs
python -B deploy/room-lab/test_media_watch.py
node --check deploy/room-lab/media-probe.mjs
node scripts/check-docs.mjs
git diff --check
```

包含 3.7D–3.8I 时，确认构建机已安装 Windows SDK 和 MSVC C++ x64 工具链。检查 EXE、预加载接口和 Web 资源来自同一次构建。用[原生硬解与 HDR 验收](hdr-pipeline.md)确认缺少系统扩展时可以恢复兼容播放，保留旧版回滚副本。两个 AI 组件的打包、许可及版本约束单独按[超分文档](receiver-super-resolution.md)复核。

### 独立解码组件

1. 核对 [FFmpeg 9.1 源码](https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz) 的 SHA-256 为 1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433。解包至 data/codec38/ffmpeg-9.1。在 x64 MSVC 开发者终端使用 Git Bash 和 GNU make，运行 [构建脚本](../scripts/build-codec-libs.sh) 的命令为 `bash scripts/build-codec-libs.sh data/codec38/ffmpeg-9.1 data/codec38/build data/codec38/libs`。每次使用新的构建目录，避免复用旧对象文件。
2. 同一套 MSVC 环境下运行 `./scripts/build-codec-worker.ps1`。完整打包传入 `-CodecDirectory data/codec38/codec`，或设置 SYNCSTAGE_CODEC_DIR。完整包也会识别上述默认目录。确认 resources/bin/codec 内含工作进程、两个可替换 DLL、LGPL、来源说明和构建脚本。发布时在同一下载位置附上对应源码和构建信息，复核 [FFmpeg 分发要求](https://ffmpeg.org/legal.html)。
3. **3.8H 起可以单独分发。** 重新构建组件时，先执行 `python scripts/package-codec.py --pin`，再检查 [客户端内置校验清单](../desktop/codec/codec-lock.json) 并重新编译 Rust。日常校验执行 `python scripts/package-codec.py`，若不匹配请使用已验证的构建产物。不要在重打包后复用不同的旧摘要。已有清单对应的压缩包可直接使用，检查 ZIP 与每个文件的 SHA-256。
4. 只将版本化 ZIP 及对应 FFmpeg 源码发布到自建 HTTPS 更新目录。先临时上传并校验，再按不可变文件名启用。无需修改 latest.json。保留旧版资源以便回滚。当前版本见[下载器](../desktop/src/codec.rs)。构建机需使用与清单一致的组件，否则完整包构建会拒绝。
5. 传入 `-OnDemandCodec` 生成按需包。升级补丁仍仅包含 EXE 和 resources/web-dist，不放宽旧白名单。新客户端首次遇到需要独立硬解的投屏时自动获取，或由用户手动获取。旧程序不会凭空获得下载能力。验证空缓存、关闭自动获取、首次解码、缓存复用、损坏包和离线回退。

### 版本准入与自动更新

按 [UPDATE1～5 方案](update-policy.md)核对版本与触发时机。最低版本来自 [clientPolicy.json](../server/src/clientPolicy.json)。显式传入的 MinSupportedVersion 必须与它一致。改动后重新构建服务和播放器，确认服务端 dist 包含策略文件。脚本同时检查原生版本、网页版本和 EXE 文件版本。

投放时两个更新源都保留原包签名和新增的 policySignature。先验证两源和旧版实际升级，再切换服务准入。首轮优先保留旧门槛，让用户先获得不会中断观影的新更新器。撤回时两源同步恢复，复核客户端点击「重新检查」后恢复准入。全程保留已在运行的本机房间。

首次升级已有账号库前，检查业务库同盘余量与 .migrations 私有目录权限。先完成 M0 快照及隔离恢复记录。新版首次启动须通过本机资料迁移、界面载入和启动确认。另测首启异常、跳过缓存重新下载及按住 Shift 进入恢复工具。回退程序时不得直接回灌账号库或恢复旧私聊设备。详见[迁移与安全模式](update-policy.md)。

### 常规更新与私有文件检查

- 常规补丁只替换 SyncStage3D.exe 和 resources/web-dist。组件清单未变时，现有有效缓存按原摘要复用，无需重新下载。发布普通版本请勿重生成解码包或修改 codec-lock.json。更换组件、丢失、损坏或校验失败时才需要重新获取。解压覆盖、卸载、清空本地用户目录不属于常规更新。
- 在独立测试子进程中运行 `cargo test --offline --locked --manifest-path desktop/Cargo.toml --bin SyncStage3D updater::`。可指定 SYNCSTAGE_TEST_PATCH_ZIP 和 SYNCSTAGE_TEST_CODEC_DIR 两个绝对路径，分别传入真实补丁和已验证的组件目录。测试复制到临时目录，不启动补丁内程序，不使用真实用户凭证。
- [客户端发行检查](../scripts/assert-client-artifact.ps1)同时供完整包和增量包使用，拦截管理脚本、设备凭证、授权数据库，以及常见的内嵌私钥和邀请码格式。发布前仍应核对最终附件。管理工作站的私有文件不可随项目目录手工打包。

正式包还需核对 [Cargo.toml](../desktop/Cargo.toml) 和锁文件版本，运行 `cargo test --manifest-path desktop/Cargo.toml --locked` 并检查原生依赖。不要把 Web 或服务器内部 npm 包版本当作 Windows 发布号。

- 两个独立用户配置，走创建、授权、来宾敲门、批准、换座、开关麦、前后台投屏、停止、退出、重进。场景或播放器改动再按台账增加验证项。
- 以同一台机器和同一段素材做前后对照。投屏记录源尺寸、编码器、实际接收尺寸、解码帧数、银幕更新、丢包、音频、游戏帧时间。仅有同机结果时不能写成跨网通过。
- 网络更新分别测直连、中继、隐藏 IP、服务不可用、恢复和旧版混用。需要 443 时另按 [专项矩阵](turn-tls.md) 验证。出现隐私模式意外直连、重声、无人能开麦、黑屏或更新器拒绝时暂停推广。

## 3　生成和核对制品

5.2.0 候选包按[基础包与画质组件推送方案](picture-components-plan.md)区分新装、常规补丁与可选增强。发布脚本的默认参数不会自动完成这次拆分。

1. 选定提交，核对 Git 变更范围。排除临时测试包、凭证、用户配置、数据库和调试开关。保留上一个可用版本的完整包、清单和服务配置。确认用户已授权目标版本和投放范围。
2. 用 [Windows 构建脚本](../scripts/build-desktop-win.ps1) 生成完整包。需要精简包时使用单独输出目录和 `-SlimOnDemandYtDlp`，并验证按需下载。完整包应能从干净目录独立运行。当前构建默认使用[内置驱动进程](driver-video.md)，拒绝非空 `-RtxDirectory`。保留 `-WithoutRtx` 参数兼容旧构建命令。检查整包和补丁均无 NVIDIA SDK 文件。请勿在正式打包时传入 `-GamingDirectory` 或设置 `SYNCSTAGE_GAMING_DIR`，当前[Gaming SR 组件](receiver-super-resolution.md)仅供开发验证。
3. 在受信发布机执行 `.\scripts\publish-update.ps1 -DryRun -Notes '本次更新摘要'`。该命令会构建并使用本机私钥签名，写入 `data/updates`，不会上传。确认默认工具路径符合发布机。签名密钥不能进入仓库。
4. [补丁脚本](../scripts/publish-update.ps1) 仅包含可执行文件与 `resources/web-dist`。如果改动运行库、采集工具或外部资产，先解决旧客户端缺少依赖的问题，不能只测全量安装。
5. 对照 [更新器](../desktop/src/updater.rs) 检查版本、最低支持版本、补丁长度、摘要、签名及下载域名。用旧版副本在隔离环境完成升级和重启，实际进入影院验证变更。测试中禁止关闭签名校验。

### 整包与补丁交叉检查

[网页构建](../web/vite.config.ts)会在输出目录写入 `player-build.json`，记录版本和各网页资源的 SHA-256。[打包](../scripts/build-desktop-win.ps1)在替换现有整包前、[更新脚本](../scripts/publish-update.ps1)在签名前，使用[同一套检查](../scripts/assert-client-artifact.ps1)核对实际 ZIP，跳过构建、重试或晋级也必须通过。无构建清单的旧网页不能用于新打包。历史原版和已签名回退包保持原样，不修改客户端的旧包读取逻辑。

对当前工作树构建的精简包，在仓库根目录将三个变量指向待核对文件，运行[离线检查](../scripts/check-rc-payload.ps1)及[异常包测试](../scripts/test-client-artifact.ps1)。

```powershell
.\scripts\check-rc-payload.ps1 -PortableZip $portable -PatchZip $patch -Manifest $manifest
.\scripts\test-client-artifact.ps1 -PatchZip $patch
```

核对清单、准入版本、补丁长度与摘要、原生文件版本、网页入口和共享文件。发现新旧混装先清理独立构建目录并重新生成两包，禁止只替换清单。入口版本字符串和签名字段存在性仅作初筛。必须再以旧版播放器实际验签、安装、确认启动和故障回退，按[QA1 实机记录](qa1-rc1.md)分开记录调试样本与正式签名制品。

### 发布前保护

已登记工作站在 [发布脚本](../scripts/publish-update.ps1) 第一次上传前调用[备份检查](../scripts/workstation.ps1)。只有正式发布且存在私有策略时启用。目标不匹配、备份失败或恢复失败均停止上传。预演、普通构建和未登记的机器保持原行为。手动上传、GitHub Release、服务器部署和数据库迁移不经过该脚本，须在第一次变更之前单独执行 [发布前快照与恢复演练](storage-backup.md)。记录两端快照 ID 和时间，勿把私有配置或快照内容贴入更新日志。

### 本机预览的单独交付

1. 在独立的 data 子目录输出本次 Web 资源、Windows 程序和 ZIP。按[技术总览](technical-guide.md)从 desktop 启动 Cargo。若跳过构建步骤，核对传给打包脚本的 EXE 和 Web 目录确实属于本次构建。相同的 5.1.5 版本号不足以识别预览内容。
2. 仅从已校验目录装配所需组件。记录组件清单、摘要和签名检查结果。带 Gaming SR 开发文件或本机 RTX HDR 测试程序的包仅限本地验证。公开分发要重新按正式包规则构建，核验授权与组件来源。
3. 最后一次添加文件后，对最终目录逐文件运行 [Assert-ClientArtifact](../scripts/assert-client-artifact.ps1)。ZIP 顶层保留 SyncStage3D，内含 EXE、LICENSE 和 resources。校验摘要、日志、截图和用户数据放在包外。用空目录解压，比较相对路径、文件数和逐文件 SHA-256。
4. 从解压目录启动，用独立配置检查大厅、人物编辑、主队切换和显示器检测。要验证完整外观同步，另用两端同版接入新版内置房。检查智能房时记录协调服务版本，详见[兼容矩阵](audience-design.md)。单机界面通过不能代替多人验证。
5. 交付时附上本地程序路径、ZIP、校验记录和未验证项。切回旧版时关闭预览，重新启动保留的旧目录。保留个人设置，避免把两个版本的资源混在一起。仅交付预览时不运行发布流程，不改更新清单或线上服务。

## 4　渠道和顺序

### UPDATE5 分批发布

1. 先完成客户端和服务端构建。隔离演练执行 `./scripts/check-update-candidate.ps1 -PreviousPatch <已核验的旧版补丁>`。使用临时密钥、内存渠道库和临时用户目录，测试制品只留在本地演练目录。详见[演练脚本](../scripts/check-update-candidate.ps1)。
2. 获得部署授权后先备份，部署兼容的协调服务、私有管理程序与反代规则，核验状态接口、私有套接字、旧服务提示及渠道库备份。正式切换前保持旧双源不变。首次引入新更新器需要给内部测试人员单独提供已审验的新客户端。
3. 获得制品上传许可后，对新版本运行 `./scripts/publish-update.ps1 -CandidateOnly -SkipBuild`。只上传版本化 ZIP，核对远端 SHA-256，摘要不符禁止覆盖。候选文件按版本保留，重试复用相同 ZIP。把对应目录的 `ticket.json` 粘入「版本管理」。请勿把候选目录的清单同步到公开源。
4. 预览、试点和正式逐级验证同一包。每次扩量先核对最近变更、抽样重启、失败样本及观影。发现异常暂停当前或全部渠道，核实后逐级恢复。只有全量且签名一致才可晋级。
5. 正式渠道达到 100% 并获公开发布许可后，运行 `./scripts/publish-update.ps1 -PromoteCandidate`。脚本复用候选字节并核对正式渠道状态再切换自建公开清单。GitHub 单独核验并按授权同步。5.3.0 优先读取自建公开清单，读取失败时再查 GitHub。自建清单正常返回旧版本时，5.3.0 会显示已是最新版。5.4.0 起支持渠道控制。撤回时同时核对两个旧源和新渠道。协调服务最低版本可在管理中心另行调整。

已完成检查并获全量授权时，可在第 3 步上传后改用[管理中心一键正式发布](private-console.md)，无需手工粘贴票据或重复确认。它合并第 4 步的渠道操作，保留第 5 步的双源推广与验收。若需要在各阶段观察用户样本，请使用原有分批流程。最低版本调整须等自建公开清单已推广并核验旧版升级后单独执行。

### 发布渠道对照

| 渠道 | 必须核对 |
| --- | --- |
| GitHub | 提交与 vX.Y.Z 标签一致。先准备草稿，上传全量包、补丁、对应 latest.json 和更新说明。清单指向同一标签下的补丁，发布后核对 latest/download/latest.json |
| 自建更新服务 | 先上传并验证版本化 ZIP，最后替换 /updates/latest.json。发布脚本不带 -DryRun 会写远端。上传前确认目标及权限 |
| 智能房服务 | 独立部署，先兼容旧协议再开放新能力。记录服务版本、配置差异、空闲检查、恢复方法和健康证据 |

优先复用同一份已验证的补丁。两侧下载 URL 不同，补丁字节、版本、摘要、大小和签名应一致。若重新生成 ZIP，重新核对并签名。客户端查看自建与 GitHub 两个清单。分别下载验证，并用旧版真实点击「检查更新」，核对重启后的版本和功能。不要只看网页上的 Release 标题。

## 5　回滚与收尾

- 服务异常时停止推广，保留脱敏证据。空闲时只恢复受影响服务的上一份程序和配置。保留设备授权数据，撤销本次新增映射后复查原有映射。
- 更新异常时恢复两侧上一份可信清单并核对实际下载。已升级用户不会自动降级，必要时用更高版本号发布修复，或提供上一版完整包。不得复用同一版本号覆盖不同内容。
- 更新 [文档中心](README.md) 的正式版本和部署状态、功能台账、专项测试记录及更新日志。清理本次临时目录、调试端口和短期实例，核对服务状态和客户端升级结果。
