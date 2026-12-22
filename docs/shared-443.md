# 同一域名的 HTTPS、WSS 与 TURN/TLS 共用 TCP 443

[影院文档](README.md) · [独占 443 的对照](turn-tls.md) · [功能台账](features.md)

**结论**　在同一个域名、同一个公网地址和同一个 TCP 端口上，可以分开建立协调、信令与中继连接。仍需获得网络使用许可，且网络必须允许相应的 TLS 应用流量。只放行网页、要求 HTTP 代理或进行应用协议审查的网络不保证可用。

## 数据路径

```text
客户端 → cinema.superbingbing.cn TCP 443 → 隔离网关 TLS
  ├─ HTTP/1.1（含 WebSocket 升级）→ Caddy 8080
  │    ├─ /lab/api/rooms、/lab/socket.io/ → 隔离协调服务 3407
  │    └─ /lab/livekit/rtc/* → 协调服务鉴权 → LiveKit 7880
  └─ TURN Allocate 或 Binding → LiveKit 5349（external_tls）
```

[实验入口](../deploy/room-lab/shared-443/gateway.mjs) 只监听一个对外端口。TLS 终止后检查首 8 字节，保留原始字节交给固定后端。初始 STUN 消息按 [RFC 8489](https://www.rfc-editor.org/rfc/rfc8489.html#section-5) 和 [TURN 消息格式](https://www.rfc-editor.org/rfc/rfc8656.html) 判断。普通 HTTP 反向代理无法直接按 URL 转发 TURN。这里也不依赖两个子域名或强制 TURN 客户端发送 SNI。

[LiveKit 外部终止 TLS](https://github.com/livekit/livekit/blob/v1.13.11/pkg/service/turn.go#L206) 允许将网关解密的 TURN 交给内网监听器。该段必须保持隔离，不能映射到宿主机公网。一次接入产生多个独立 TCP 连接，语音视频不经过 Socket.IO。网关可见解密后的 HTTP 内容，禁止记录请求体、授权头、查询串或 TURN 数据。网关超时、带宽与故障会同时影响两条路径。

## 复测方式

1. 先做本机测试。需要 Node.js 和 OpenSSL CLI，可通过 OPENSSL_BIN 指定路径。运行 `node --test deploy/room-lab/shared-443/gateway.test.mjs`，用一次性本机证书验证分段、合并、二进制流、WebSocket 升级请求和拒绝未知类型。测试不安装受信根。
2. 使用独立临时目录，复制 [网关](../deploy/room-lab/shared-443/gateway.mjs)、[Compose](../deploy/room-lab/shared-443/compose.lab.yaml)、[Caddyfile](../deploy/room-lab/shared-443/Caddyfile)、[媒体脚本](../deploy/room-lab/shared-443/media.sh) 及 [信令路由](../deploy/room-lab/Caddyfile.inc)。独立项目、独立网络、空闲端口，禁止直接叠加到正式 Compose。启动前核对健康状态、监听和端口映射。
3. LAB_APP_DIR 指向只读的协调程序目录，LAB_MEDIA_BIN 指向 LiveKit 二进制，LAB_BIND_IP 指定测试机器地址，TURN_CERT_DIR 指向含 fullchain.pem、privkey.pem 的本机目录。LAB_ACCESS 与 LAB_MEDIA_SECRET 分别使用独立强随机临时值。禁止复用正式密钥。验证 `docker compose -f compose.lab.yaml config --quiet`，仅在授权隔离环境启动。进程限时 900 秒，映射须另设更短租约并主动清理。
4. 测试构建以 VITE_ROOM_COORDINATOR 指定 `https://cinema.superbingbing.cn/lab`，输出到单独目录。该构建走临时开房码，未借用正式设备授权。客户端选隐藏 IP，隔离节点以 ICE Lite 公布容器私网地址，TURN 仅额外允许容器自身 /32。普通 UDP 与 RTC TCP 都不映射。该配置只用于复现，不要移入正式节点。
5. 局域网轮次仅覆盖测试进程的域名解析。回环轮次移除覆盖，通过真实域名访问短时映射。检查两个客户端实际请求路径和 ICE 选中候选，确认发送和接收均为 relay、tls、443。浏览器的 protocol=udp 可描述 TURN 至 SFU 的内部媒体段。不能以健康接口返回 200 代替媒体实测。
6. 结束时核对端口、目标主机及描述后撤销本次映射，关闭独立 Compose 项目并清理临时目录。复查原来的三个媒体映射、正式协调与 LiveKit 运行状态。

## 2026-12-21 本机、局域网和同出口回环

测试使用 Windows Rust 外壳、两份独立 WebView2 配置、服务器独立 Compose 网络。只有网关发布 TCP 443。默认客户端、线上部署与 12443 均未修改。测试开麦使用双向不同频率合成音，测试投屏使用 1920×1080、60 fps、H.264、6 Mbps 上限、清晰度优先的移动色块。两端从 WebRTC 统计取实际候选、视频字节和解码帧数。

- WebView2 记录到 HTTPS /lab/api/rooms、WSS /lab/socket.io/、WSS /lab/livekit/rtc/v1 同用 443。完整邀请和六位号都能敲门、审批、入房。健康检查 200，缺少授权的 LiveKit 请求 403，内部检查与更新路径均 404。
- 局域网和回环的成功会话均检出两端 relay + tls + 443，并且远端单路音频有信号。测试未在整个操作系统封锁端口，也未限制外部 DNS 或 STUN 探测。只验证媒体连接及房间信令不依赖其他对外监听端口。
- 前一段统计约 7.1 秒，后一段约 9.7 秒。下面为接收端解码 fps 与视频有效载荷 Mbps，不是银幕呈现帧率或宽带总开销。成功采样的接收尺寸为 1920×1080。

| 条件 | 前段 fps / Mbps | 后段 fps / Mbps |
| --- | --- | --- |
| 局域网初版，第一次 | 3 / 0.38 | 未继续采样 |
| 局域网初版，第二次 | 46 / 3.82 | 57 / 5.29 |
| 局域网，两端 TCP_NODELAY | 51 / 4.64 | 56 / 5.43 |
| 回环，完整邀请 | 49 / 4.39 | 56 / 5.36 |
| 回环，六位号，第一次 | 4 / 0.38 | 14 / 1.31 |
| 回环，六位号，第二次 | 0 / 0，解码停在 22 帧 | 此轮提前结束 |
| 回环，六位号，第三次 | 52 / 4.55 | 57 / 5.52，另两段 57 / 5.46 和 58 / 5.53 |

第三次六位号测试额外观察了两段约 9 秒的投屏，共收到 2206 个解码帧，结束时两端无报告的音频丢包或隐藏采样，观众无报告的视频丢包。双向非零电平不代表实际人声听感。

**稳定性未通过。** 四次回环都能完成审批并检测到双向音频，但其中两次视频明显异常。一轮编码器提示 bandwidth，另一轮虽然语音仍有信号，视频字节和解码帧均无增长。停帧样本在断言失败后结束，未知其后能否恢复。出现过 701 警告，同一会话也收到有效 relay 候选。没有证据确定是入口、TCP 队列、编码器还是订阅层所致。启用 TCP_NODELAY 不能保证消除波动。测试中一次采样网关 CPU 0.05%、媒体进程 2.01%，单点读数不能排除瞬时排队。

测试结束后核对归属并删除了本次 TCP 443 映射，隔离项目及其网络已移除。服务器无 443 监听。原三个媒体映射仍存在，正式协调服务健康，正式 LiveKit 未重启。

## 后续验证

见[独占与共享 443 交替对照及低帧恢复](turn-443-recovery.md)。已复现发送端带宽估计长期偏低的情况，并验证了分辨率保护。仍未确认所有停帧都由相同原因引起。

## 暂不推广到正式版

- 先用同一客户端和时间轴做直接 TURN/TLS 与共用入口的交替多轮对照。每秒记录发送端可用带宽、编码限制、实际编码帧与字节、网关写入积压、LiveKit 订阅层、接收帧和关键帧请求。按首次停滞环节定位。不要单凭某次高帧率推断稳定。
- 再使用获授权的异地网络验证公网入站、NAT 回程、限制 UDP、带宽突降、多人持续投屏和语音。没有异地网络证据，无法承诺真实校园网可用。即使 443 可达也需要网络允许 TURN 流量。
- 目前只改了隔离构建目标。正式改造需要单独处理 [客户端入口](../web/src/components/RoomLabEntry.tsx)、[设备授权的来源限制](../desktop/src/sys/device_access.rs)、[邀请解析](../desktop/src/sys/invites.rs) 和媒体令牌刷新。当前正式客户端仍指向 12443。新旧来源只能按受控域名和端口明确配对，禁止把授权凭据交给任意地址。
- 正式上线前还需证书轮换、连接配额和超时、压力测试、失败时回到 12443 的兼容策略。保留原 UDP、普通 TCP 和 P2P。测试入口只支持 HTTP/1.1 和 TURN 的指定首消息，不承担通用 HTTPS 代理或更新服务。
