# SyncStage 3D (v5.0 零知识端到端加密全栖终版) — 本地 Agent 全量构建、部署与打包执行手册

> **给本地执行 Agent 的指令说明**：
> 你正在执行 **SyncStage 3D (v5.0 零知识端到端加密全栖终版)** 的工程落地、构建验证、部署与桌面客户端打包任务。
> 本执行包包含 **46 个 100% 完整无空缺的前后端、Web Crypto + LiveKit 帧级零知识端到端加密引擎、家庭 Linux NAS 影库点播引擎、三栖网络拓扑切换、等候室即时敲门审批、Three.js 21 座 3D 阶梯电影院与 Electron 独立桌面程序源码**。
> 请严格按 **Phase 1 → Phase 5** 执行并向用户汇报验收结果。

---

## 1. v5.0 终版架构全景

### 1.1 云服务器「零知识盲中继」全链路端到端加密（Zero-Knowledge E2EE）
当连接云服务器（`DEPLOY_MODE=cloud` 默认强制启用 `CLOUD_FORCE_E2EE=true`）或在登录框填入本场端到端加密暗语时，云服务提供商对房间内发生的一切 **100% 不可见**：
1. **密钥永不触碰服务器 (`web/src/utils/e2eeCrypto.ts`)**：
   - 用户输入或随机生成的 128-bit 暗语仅在客户端本地通过 `PBKDF2-HMAC-SHA256`（100,000 次迭代）派生 256-bit `AES-GCM` 密钥，顶栏显示 6 位安全核对指纹（如 `#A94F2C`）。
   - 支持一键复制 `#e2ee=<暗语>` 邀请链接（根据 HTTP 规范，URL `#` 锚点绝不会随 HTTP 请求发给服务器或 Caddy，前端读取到内存后立即从地址栏抹除）。
2. **语音 + 1080p60 带声桌面投屏逐帧加密 (`useVoiceAndScreen.ts`)**：
   - 集成 LiveKit `ExternalE2EEKeyProvider` 与独立 `livekit-client/e2ee-worker`，麦克风音频（经 RNNoise 降噪编码后）与 1080p60 投屏画面在离开本地网卡前完成逐帧 AES-GCM 加密，云端 SFU 内存仅见密文帧。
3. **播什么流 URL / 节目名 / 文字聊天弹幕全密文信封**：
   - 房主选流时将 `{ streamUrl, streamTitle, referer, secondaryStream }` 加密为 `encryptedMediaEnvelope`，发送给云端的是 `streamUrl: ""`；服务端仅同步 `baseMediaTime` 纯数字时钟。
   - 聊天与弹幕加密为 `encryptedChatEnvelope`，当 `CLOUD_FORCE_E2EE=true` 时服务端直接拒绝任何未加密明文流设置与明文聊天，并默认关闭 Fastify 访问日志。
4. **5 秒座位喊话零落盘 & 自定义道具云盘零明文**：
   - 5 秒座位语音喊话彻底取消服务端文件上传，在本地加密为 `AES-256-GCM` 二进制后经内存事件直转，0 字节写盘，播完即释放内存。
   - 自定义上传的梗语音/中场战歌在浏览器本地加密为 `.enc` 二进制密文块并加密名称元数据后再上传，云盘中仅保存乱码 `.enc` 文件，观众拉取到内存解密为临时 `Blob URL` 播放。
5. **配合本地 Electron 桌面客户端防前端投毒**：
   - 使用打包出的本地桌面程序连接云服务器时，前端代码与加解密逻辑 100% 运行在本地机器，彻底封死云端静态网页被篡改窃取密钥的理论可能。

### 1.2 三栖拓扑自由切换 + 家庭 Linux NAS 智能分流拉片 + 每次进房即时敲门审批
- **三栖一键切换**：首屏书签槽支持一键切换 **🏠 家庭局域网千兆直连**（不走云、不占公网，Caddy `tls internal` + Electron 自动信任私有网段自签证书）、**🏡 家宽少人直连 + NAS 拉片**（实时监控家宽公网出站 Mbps 防 PCDN，内网走原盘 `206 Range` / `DTS->AAC` 无损直出，外网 2~4 名好友自动走 `4Mbps/8Mbps` 限码率输出 + WebVTT 字幕提取）、**☁️ 云服务器大包间**（8~20 人大型观赛与 E2EE 投屏）。
- **每次进房即时审核**：`/lobby` 隔离等候室，房主听到门铃实时点击批准前绝不签发任何房间或音视频 Token；退出或断线超时立即吊销单次许可。

---

## 2. 完整工程目录结构（共 46 个文件，全部就绪）

```text
syncstage-3d-open-pack/
├── AGENT_EXECUTION_GUIDE.md          # 本执行手册
├── README.md                         # 开源说明文档
├── LICENSE                           # MIT 许可证
├── .env.example                      # 三栖拓扑、E2EE 与 NAS 配置模板
├── docker-compose.yml                # 容器编排文件
├── config/
│   ├── Caddyfile.template            # 公网域名 + 局域网 IP 双模 HTTPS 反代
│   └── livekit.yaml.template         # 单端口 UDP 7882 + 拓扑感知 ICE 配置
├── scripts/
│   ├── init.sh                       # 自动探测 LAN_IP / PUBLIC_IP 并按拓扑渲染配置
│   ├── start-portable-win.ps1        # Windows 免 Docker 原生便携启动脚本
│   └── verify.sh                     # 全链路自动化验收脚本
├── server/
│   ├── Dockerfile
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── types.ts
│       ├── nasLibrary.ts             # NAS 影库浏览、ffprobe、206 直出、外网限流与字幕转换
│       ├── livekit.ts
│       ├── soundboard.ts             # 支持 .enc 客户端密文直存与局域网 FFmpeg loudnorm
│       ├── roomStore.ts
│       └── index.ts
├── web/
│   ├── Dockerfile
│   ├── nginx.conf
│   ├── package.json
│   ├── tsconfig.json
│   ├── vite.config.ts
│   ├── tailwind.config.js
│   ├── postcss.config.js
│   ├── index.html
│   └── src/
│       ├── vite-env.d.ts
│       ├── index.css
│       ├── types.ts
│       ├── main.tsx
│       ├── utils/
│       │   └── e2eeCrypto.ts         # Web Crypto PBKDF2 + AES-256-GCM JSON/二进制零知识加解密
│       ├── hooks/
│       │   ├── useSyncPlayer.ts
│       │   └── useVoiceAndScreen.ts  # LiveKit E2EE Worker + RNNoise WASM + HRTF 3D 空间语音 + 投屏
│       ├── components/
│       │   ├── JoinLobbyModal.tsx    # 三栖节点切换 + E2EE 暗语生成/指纹 + 敲门等候室
│       │   ├── HostApprovalBar.tsx   # 敲门审批 + #e2ee 邀请链接 + 加密选流 & NAS 影库播控
│       │   ├── Theater3DStage.tsx    # Three.js 21 座阶梯电影院 + 无损巨幕 + Ambilight 流光溢彩
│       │   ├── DanmakuOverlay.tsx
│       │   └── SideInteractionDock.tsx
│       └── App.tsx
├── electron/                         # 独立桌面客户端打包工程 (.exe / .dmg / .AppImage)
│   ├── package.json
│   ├── main.cjs
│   └── preload.cjs
└── browser-extension/                # Chrome/Edge 免代理本地防盗链伴侣微扩展
    ├── manifest.json
    ├── content.js
    └── background.js
```

---

## 3. 标准构建、部署与打包步骤（供本地 Agent 执行）

### Phase 1：本地源码静态类型与构建校验
```bash
cd server && npm install && npm run build
cd ../web && npm install && npm run build
cd ..
```

### Phase 2：家庭 Linux NAS 与云服务器部署
1. 运行 `chmod +x scripts/init.sh scripts/verify.sh && ./scripts/init.sh`；
2. 编辑 `.env`：
   - **云服务器部署**：设 `DEPLOY_MODE=cloud`、`CLOUD_FORCE_E2EE=true`、`HTTPS_PORT=443`、`DOMAIN=你的云域名`、`PUBLIC_IP=云服务器公网IP`；
   - **家庭 Linux NAS 部署**：设 `DEPLOY_MODE=home_hybrid`（纯内网设 `lan_only`）、`NAS_MEDIA_DIR=/你的NAS电影目录`、`HTTPS_PORT=8443`、`HOME_UPLOAD_LIMIT_MBPS=30`；
3. 再次运行 `./scripts/init.sh` 刷新配置，执行 `docker compose up -d --build && ./scripts/verify.sh`。

### Phase 3：打包一体化独立桌面程序（强烈推荐用于零知识云端连接）
```bash
cd web && npm run build && cd ..
rm -rf electron/web-dist && cp -r web/dist electron/web-dist
cd electron && npm install && npm run dist
```

### Phase 4：零知识 E2EE 专项验收清单
- [ ] `./scripts/verify.sh` 全部基础接口与未授权 `401` 拦截验收通过；
- [ ] 在云服务器模式下，房主点击骰子随机生成 E2EE 暗语并进入房间，顶栏亮起 `🔒 E2EE 零知识已锁 #指纹`；
- [ ] 房主选流、发弹幕、上传自定义道具音效、录 5 秒座位喊话及开启 1080p60 投屏后，检查云服务器 `data/sounds.json` 与内存快照，确认流地址为空、音效为 `.enc` 密文乱码、无任何语音喊话文件落盘；
- [ ] 填入相同 E2EE 暗语（或通过 `#e2ee=` 链接进入）的好友在获批入场后可正常同步观看、听清 RNNoise 降噪空间语音并解密全部弹幕与道具；故意填错 E2EE 暗语的测试窗口无法解开任何画面、语音和聊天内容。