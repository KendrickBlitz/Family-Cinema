# SyncStage 3D

**Windows 5.4.0**　[下载完整版](https://github.com/KendrickBlitz/Family-Cinema/releases/download/v5.4.0/SyncStage3D-Windows-x64-webview2.zip) · [更新日志](CHANGELOG.md) · [智能房音效和中场音乐](docs/room-sounds.md)

[影院文档中心](docs/README.md) · [技术总览](docs/technical-guide.md) · [HDR 与漫反射](docs/hdr-pipeline.md) · [功能与验收](docs/features.md) · [智能开房](docs/device-host.md) · [连接排障](docs/media-recovery.md) · [发布与回滚](docs/release-runbook.md) · [版本记录](CHANGELOG.md)

智能房房主请先阅读[账号注册与旧开房授权迁移](docs/accounts.md)。房主和来宾最低支持 5.3.0，建议同房使用 5.4.0。

以下保留早期部署说明。Windows 5.1.5 起默认进入智能开房，常规房间在「高级网络设置」。各模式的加密和直连隐私边界请按实际设置判断。

SyncStage 3D 是一款**开源（MIT）、技术中立、支持可选端到端加密（E2EE）且支持三栖网络拓扑（家庭局域网 / 家庭公网 NAS 直连 / 云服务器大包间）**的多人 3D 虚拟放映厅、同步观赛/观影与 1080p60 带声投屏协作系统。

桌面端的游戏投屏设置和性能验证方法见 [CS2 投屏与帧时间验收](docs/cs2-screen-share.md)。

好友通话默认使用普通语音，声音居中，换座不会改变音量。在房间右侧的「语音」里打开「空间语音」，即可按座位方向和距离听到好友。此设置只影响自己的收听，会保存在本机，与电影和投屏的环绕声设置相互独立。

## 零知识云服务器盲中继（云服务商 100% 不可见）

当接入云服务器（`DEPLOY_MODE=cloud`）或填写本场端到端暗语时，全系统进入**零知识盲中继模式**（暗语仅在客户端本地通过 PBKDF2-SHA256 派生 256-bit AES-GCM 密钥，或经永不发往服务器的 `#e2ee=` URL 哈希锚点分享）：

- **语音与 1080p60 带声投屏**：通过 LiveKit `ExternalE2EEKeyProvider` + Web Worker (`RTCRtpScriptTransform`) 在离开本地设备前逐帧 AES-GCM 加密，云端 SFU 内存仅盲转发密文帧。
- **播放流地址、标题、Referer 与副路解说流**：房主本地加密为 `encryptedMediaEnvelope` 密文信封，服务端仅同步数字播放秒数，完全不知晓正在播放的网址或节目。
- **实时文字聊天与悬浮弹幕**：全量客户端 `AES-256-GCM` 加密后再发送，云端内存零聊天明文。
- **5 秒座位语音喊话 & 自定义幽默道具/歌曲上传**：5 秒喊话采用纯内存密文直转（0 磁盘落盘，播完即焚）；自定义上传音效在本地加密为 `.enc` 密文块后再上传，云盘快照中无任何明文音频与明文文件名。
