# SyncStage 3D 开发入口

本仓库是 Family-Cinema。当前产品是 Windows 上的 Rust + WebView2 桌面影院，React 和 Three.js 在桌面窗口内运行。`electron/` 与 `AGENT_EXECUTION_GUIDE.md` 是早期实现和历史手册。日常开发从下表定位源码。

## 接手任务

1. 在仓库根目录查看 `git status -sb`、`git diff --stat`、`git log -3 --oneline`。保留已有工作，包括未提交的跨模块改动和忽略目录中的私有工具。新对话共享同一工作区，避免同时编辑相同文件。
2. 继续上一阶段时先看[交接记录](docs/handoff.md)。按任务查[文档索引](docs/README.md)和[技术总览](docs/technical-guide.md)的相关部分。无需加载全部历史报告、运行日志和构建产物。
3. 区分本地代码、已发布播放器、自建协调服务、LiveKit 和私有管理中心。版本以 [Windows 清单](desktop/Cargo.toml)、[更新日志](CHANGELOG.md)及相应发布或部署记录交叉核实。功能编号可能在不同模块重复，先确认所属模块。

## 修改入口

| 范围 | 先查这里 |
| --- | --- |
| 窗口、原生能力 | `desktop/src/main.rs`、`desktop/src/webview/`。桥接变更同步检查 `desktop/resources/preload.js` 和 `web/src/vite-env.d.ts` |
| 主菜单、影院、设置 | `web/src/App.tsx`、`web/src/components/` 下的 `Theater3DStage.tsx`、`RoomPanels.tsx`、[设置导航](docs/personal-settings.md) |
| 账号、授权、隐私 | `server/src/accounts.ts`、`desktop/src/sys/device_access.rs`、`web/src/hooks/useCinemaAccount.ts`、`web/src/components/AccountCenter.tsx`、[账号协议](docs/accounts.md) |
| 房间与服务 | Rust 内置家庭房在 `desktop/src/server/`，独立服务在 `server/src/index.ts`，智能房在 `server/src/coordinator.ts`。协议改动检查各端和旧版兼容 |
| 语音、投屏与选流 | `web/src/hooks/useVoiceAndScreen.ts`、`useVoiceInput.ts`、`useViewerStream.ts`、`useSyncPlayer.ts`，原生采集和解析在 `desktop/src/capture/`、`desktop/src/stream_resolver/` |
| 维护、发布 | [管理中心](docs/private-console.md)、[备份与恢复](docs/storage-backup.md)、[发布手册](docs/release-runbook.md)、[私有部署](docs/private-deployment.md) |

## 工作习惯

- 使用简体中文。用户要求调研、建议或先看方案时，先给判断和取舍。实现时沿用已有视觉语言，减少重复入口，保持快捷交互。界面验证覆盖小窗口、缩放、加载、空状态和错误反馈。
- 保护观影与游戏帧时间。账号和管理功能避免进入渲染、采集、编码或音频回调。验证普通与空间语音无重声，区分发送、解码和实际银幕帧率。标明测试是模拟、同机、局域网、回环还是异地。
- 账号、平台登录、智能开房授权和管理设备身份各自独立。会话凭据留在原生层，权限由服务端校验。使用临时库、模拟邮箱和独立用户目录做回归。

## 本地验证

PowerShell 从仓库根目录按变更范围选择。服务端测试依赖最新编译产物。Cargo 在 `desktop` 内运行以加载本项目的构建配置。

```powershell
npm.cmd --prefix server run build
node --test server/tests/*.mjs
npm.cmd --prefix web run build
node --test web/tests/*.test.mjs
Push-Location desktop
try { cargo test --locked --bin SyncStage3D } finally { Pop-Location }
node scripts/check-docs.mjs
git diff --check
```

只改文档时核对链接、路径和差异即可。功能变更补充专项文档、验证结果和未覆盖项。跨阶段交接更新 [handoff.md](docs/handoff.md)，正式发布时再写对应版本的更新日志。

## 私有资料与发布边界

- 按文件审查差异并选择性暂存，检查 `git diff --cached`。不要强行加入被忽略的私有目录。账号数据、管理脚本、工作站路径、部署地址、凭据、带签名的链接及原始日志不得进入公开仓库、发行包或回复。
- 本机私有管理任务可按需查阅已忽略的 `scripts/private-admin/WORKSTATION.md`。公开克隆缺少私有目录属正常情况。使用本机配置解析目标，避免打印配置、验证码或密钥。
- 按当次授权区分本地开发、更新已安装管理端、部署服务、真实发信、GitHub 推送和播放器发布。旧任务的临时许可不自动延续。部署前隔离验证、核对备份与空闲状态，保留回退版本。正式环境核对以只读为先。
- 用户要求管理中心改动通过验证后直接更新到本机已安装的管理中心，核对快捷方式、文件摘要与回退副本。保留正在编辑的内容。此约定不包含服务端部署、真实业务操作或播放器发布。
