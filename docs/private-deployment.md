# 私有部署配置

部署当前协调服务前核对 [FIX6 与 FIX7](fix6-fix7.md) 的配置矩阵。新社交能力默认关闭，启用私聊时需配套更新代理并单独验证 WebSocket。现有账号、媒体和播放器更新独立安排。

## Windows 构建与发布

在当前用户的 `%APPDATA%\SyncStage3D-Release\workstation.json` 保存本机配置。此文件不随源码、客户端、更新包分发。以下为格式示例，替换后才能用于发布。

```json
{
  "SshTarget": "updates-host",
  "RemoteDir": "/srv/updates"
}
```

- 发布目标按命令行 `-SshTarget`、`-RemoteDir`，环境变量 `SYNCSTAGE_UPDATE_SSH`、`SYNCSTAGE_UPDATE_DIR`，本机 JSON 的顺序解析。缺少目标时停止上传。签名密钥仍由原来的独立文件提供，请勿写入 JSON。
- 构建优先使用 `RUSTUP_HOME`、`CARGO_HOME`，也可设置 JSON 中的 `RustupHome` 和 `CargoHome`。标准安装直接使用 PATH。两个 PowerShell 入口都需保留同目录的 `workstation.ps1`。
- `-DryRun` 会生成本地签名文件，跳过上传。客户端使用的公开下载地址、签名格式、补丁路径不受本机配置迁移影响。

## 现有服务器首次迁移

1. 在替换部署文件前，备份服务器工作目录中的原配置。向已有 `.env` **合并**下列两项，每项只能出现一次。保留 `LAB_LIVEKIT_URL`、证书路径及其他原有配置。不要覆盖 `.env`，不要改动 `media.env`、`secrets.env`。限定部署用户读写。
2. `SYNCSTAGE_LAN_IP` 填当前 LiveKit 端口绑定的服务器局域网 IPv4，`SYNCSTAGE_GATEWAY_IP` 填原 UPnP 网关局域网 IPv4。使用不带引号的纯地址。两者须为不同的 RFC 1918 地址。确认部署环境没有同名变量覆盖。Compose 即使只操作协调服务也可能提前解析媒体端口。
3. 将 `lab_network.py`、`media-ports.py` 和 `compose.yaml` 作为一组部署。在隔离目录校验后再替换。保留原来的覆盖文件和配置，勿直接同步整个源码目录。守护脚本如有启用也须能导入同目录的 `lab_network.py`。
4. 在部署目录运行 `python3 lab_network.py`、`docker compose --profile media config --quiet` 和只读的 `python3 media-ports.py check`。对照原来的三条绑定及可选的 TLS 绑定核对 IP、端口、协议。任何一步不符均停止部署并恢复原文件。不要把完整的 Compose 渲染结果发到日志中。

仅更新 Windows 客户端或发布补丁无需迁移服务器。禁止将真实网络配置、管理脚本、密钥和授权数据库加入版本库。
