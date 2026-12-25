<p align="center">
  <img src="docs/showcase/icon.png" width="80" height="80" alt="">
</p>
<h1 align="center">SyncStage 3D</h1>
<p align="center">
  和朋友坐进同一间 3D 影院，同步看电影、看比赛，边看边聊。
</p>
<p align="center">
  <a href="https://github.com/KendrickBlitz/Family-Cinema/releases/latest"><img alt="最新版本" src="https://img.shields.io/github/v/release/KendrickBlitz/Family-Cinema?label=SyncStage%203D&amp;color=29877c"></a>
  <img alt="Windows x64" src="https://img.shields.io/badge/Windows-x64-317da5">
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-b1793d"></a>
</p>
<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</p>
<p align="center">
  <strong><a href="https://github.com/KendrickBlitz/Family-Cinema/releases/latest/download/SyncStage3D-Windows-x64-webview2.zip">下载 Windows x64 完整版</a></strong> ·
  <a href="https://github.com/KendrickBlitz/Family-Cinema/releases/latest/download/SyncStage3D-Windows-x64-webview2-slim.zip">精简版</a> ·
  <a href="https://github.com/KendrickBlitz/Family-Cinema/releases/latest/download/SHA256SUMS">校验文件</a> ·
  <a href="CHANGELOG.md">更新日志</a>
</p>

## 第一次使用

推荐下载**完整版**，内含独立解码器。精简版按需下载部分组件。解压整个 ZIP，保留 `resources` 目录，运行 `SyncStage3D.exe`。

5.4.0 发布时，智能房支持的最低版本为 5.3.0。已有 5.3.0 的用户可在「设置 → 组件与更新」中检查更新。

### 和朋友一起看

1. **房主开房**　在大厅登录有开房授权的账号，填写昵称，点击「创建房间」。首次注册需要注册邀请，开房权限需单独绑定。已有设备授权可按[账号指南](docs/accounts.md)迁移。
2. **朋友入座**　房主从左上角的房间号菜单复制邀请链接或六位房号。朋友点击「加入房间」，粘贴链接或输入房号，等房主批准即可。来宾无需开房授权。
3. **开始放映**　房主在银幕下方选择片源，同步播放、暂停和跳转。想让大家看自己的窗口时，可在控制中心发起投屏。

使用局域网、家庭公网或自建服务器时，从大厅「高级网络设置」进入[手动开房](docs/smart-network.md)。

## 影院里的常用操作

| 想做什么 | 在哪里操作 |
| --- | --- |
| 环视、换座、调灯光 | 在座位上移动鼠标环视，右键打开[控制中心](docs/spatial-stage.md)。按 `Tab` 显示光标，按 `Home` 回到银幕。 |
| 听清朋友的声音 | 先在「设置 → 麦克风与发言」校准增益。房内「语音通话」可以单独调节每位朋友的音量，开启[空间语音](docs/voice-controls.md)后还能听出座位方向。 |
| 暂停观看别人的投屏 | 在银幕下方或控制中心选择「停止观看」「仅收听」或「恢复观看」。[接收设置](docs/spatial-media.md)只影响自己，房间通话继续。 |
| 制作自己的角色 | 在「设置 → 外观与弹幕」调整五官、分层涂鸦、手绘刘海或换上主队队服。[人物造型](docs/avatar-studio.md)支持存档、导入导出和跨设备同步。 |

**5.4.0 好友功能**已开放查找、申请、管理和屏蔽。在线状态、定向观影邀请和私聊暂未开放。约朋友观影时请直接分享房间邀请。

## 入场与隐私

- **智能房**自动生成本场密钥。新版邀请只含房号，入场仍需房主批准。建议全员使用 5.4.0 或更高版本。新版房主移出成员后，房间会自动换钥。换钥完成后，可以重新开麦或投屏。旧版或离线成员可能需要重新敲门。
- **网络连接**默认优先尝试直连，对方可能看到你的 IP。需要避免好友直连时，在「高级网络设置」打开「隐藏我的 IP」，改用服务器中继。家庭房的暗语与邀请方式另有设置。
- **共享屏幕**前确认所选窗口和声音范围。要紧急停止自己的投屏，按 `Ctrl + Shift + F9`。如快捷键被占用，请回到播放器停止共享。

[通话与投屏隐私](docs/media-privacy.md) · [连接排障](docs/media-recovery.md) · [投屏性能](docs/cs2-screen-share.md) · [HDR 与漫反射](docs/hdr-pipeline.md) · [房间音效与音乐](docs/room-sounds.md)

## 从源码构建

桌面端使用 Rust 和 WebView2，界面与影院场景使用 React 和 Three.js。准备 Node.js、Rust MSVC 工具链、Visual Studio 的 x64 C++ 桌面开发组件、Windows SDK 和 WebView2 运行时。在仓库根目录用 PowerShell 构建播放器。

```powershell
npm.cmd --prefix web ci
npm.cmd --prefix web run build
Push-Location desktop
try {
    cargo build --release --locked --bin SyncStage3D
} finally {
    Pop-Location
}
```

独立服务的构建与部署另见[发布手册](docs/release-runbook.md)。更多资料见[文档中心](docs/README.md)、[技术总览](docs/technical-guide.md)和[功能与验收](docs/features.md)。

项目代码采用 [MIT 许可](LICENSE)。[第三方组件](web/public/licenses/)各自遵循原许可。完整版解码器的许可和构建说明在包内的 `resources/bin/codec` 目录，对应的 FFmpeg 源码随[正式版本](https://github.com/KendrickBlitz/Family-Cinema/releases/latest)提供。
