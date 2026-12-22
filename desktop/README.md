# SyncStage 3D Windows 桌面端（阶段 1）

在 Windows x64 上使用 MSVC Rust 工具链、Windows SDK 和 WebView2 Evergreen Runtime。从仓库根目录构建并启动：

```powershell
npm.cmd --prefix web ci
npm.cmd --prefix web run build
cargo build --release --locked --manifest-path desktop/Cargo.toml
.\desktop\target\release\SyncStage3D.exe
```

开发时宿主可直接读取已有的 `web/dist`。移动可执行文件时，将同一份前端放在其旁边的 `resources/web-dist/`。外站解析可将 `yt-dlp.exe` 放入 `resources/bin/`，或用 `YTDLP_PATH` 指定路径。发布包使用系统的 WebView2，MSVC 构建静态链接 WebView2 Loader。

启动后填写已有房间的服务器地址。桌面 UI 首选 `http://127.0.0.1:17321`，实际地址记录在 `%LOCALAPPDATA%\SyncStage3D\ui-origin.txt`。本地防盗链规则、媒体中继和解析器都在客户端运行。原生屏幕采集与内嵌开服分别属于阶段 2 和阶段 3。

## 验收

```powershell
cargo test --release --locked --manifest-path desktop/Cargo.toml
npm.cmd --prefix server ci
npm.cmd --prefix server run build
node desktop/tests/phase1-smoke.cjs
```

集成测试需要已构建的前端和桌面宿主、`bin/livekit-server.exe`、可用的 `yt-dlp.exe`（可设置 `YTDLP_PATH`）、PATH 中支持 flite 的 FFmpeg，以及空闲的测试端口（TCP 7880、17881、17883 和 UDP 17882）。先退出已运行的 WebView2 桌面宿主。测试创建独立的本地房间和 WebView2 用户目录，用合成音轨验证两端加密语音、RNNoise 和空间混音，同时检查回环端口冲突、HLS、Range、CORS、3D 影厅、弹幕及加密播放。

深度降噪使用 `@sapphi-red/web-noise-suppressor` 0.4.2 提供的 RNNoise AudioWorklet。RNNoise 与原声直通使用同一套 WebView2 采集参数，均关闭浏览器自动增益和浏览器降噪，并保留回声消除。加载失败时会回退到浏览器标准降噪并显示提示。

传入可公开播放、含独立音轨的 B 站视频地址可追加真实 CDN 与双轨同步验收：

```powershell
$env:SYNCSTAGE_TEST_BILI = 'https://www.bilibili.com/video/BV1xx411c7mD'
node desktop/tests/phase1-smoke.cjs
```

## Phase 2B capture

For a selected window, Windows Graphics Capture supplies a D3D11 texture. For a monitor, DXGI Desktop Duplication supplies it. The GPU video processor converts and scales the texture to NV12 on the capture adapter. An asynchronous hardware HEVC Media Foundation Transform accepts immutable DXGI surfaces and reports completed compressed access units. Only compressed bytes cross into CPU memory on this path. The sender applies the LiveKit frame transform before RFC 7798 packetization and sends the packets through `str0m`, ICE, DTLS and SRTP. The ICE client supports host UDP, active ICE-TCP and server-provided TURN credentials, including TLS with Windows certificate validation.

The browser opens a LiveKit publish-only signaling connection with the current participant token. LiveKit derives a companion identity ending in `#syncstage-screen`. The original room publishes the microphone and WASAPI track and receives remote audio. The sharer's own video subscription follows preview visibility. A receiver request for the H.264 backup triggers republication through the SDK. WASAPI excludes the live WebView2 browser PID tree and rejects that tree and the desktop host as window-audio targets.

**Web changes.** `web/src/utils/nativeScreenShare.ts` handles the companion signaling connection. `web/src/utils/codecCapabilities.ts` combines the desktop MFT probe with the browser's capabilities for the existing OBS selector. `web/src/hooks/useVoiceAndScreen.ts` owns track lifecycle, preview, telemetry and fallback. `web/src/utils/wasapiPcmWorklet.js` moves the existing mixer worklet to a same-origin asset allowed by the desktop content policy. `web/src/vite-env.d.ts` types the optional bridge. `web/package.json` and `web/package-lock.json` declare the LiveKit signaling protocol dependency. Vite bundles these changes in `web/dist`.

| Desktop files changed in Phase 2B | Responsibility |
| --- | --- |
| `Cargo.toml`, `Cargo.lock`, `src/lib.rs` | Native media, cryptography and ICE dependencies and library exports |
| `src/hevc/{mod,encoder,cryptor,rtp}.rs` | Hardware encoding, frame encryption and RTP packetization |
| `src/capture/{mod,wasapi,gpu,wgc_window,dxgi_screen,native_share,ice_io,turn_relay}.rs`, `src/sys/config.rs` | Process-tree isolation, GPU capture and publisher transport |
| `resources/preload.js`, `src/main.rs`, `src/webview/{bridge,controller,host}.rs` | Bridge API, encoder probe and WebView2 controller shared with the independent test receiver |
| `tests/hevc_transport.rs`, `tests/hevc-e2ee-interop.cjs` | RTP reassembly and SDK worker tests |
| `tests/phase1-browser.js`, `tests/phase2-{capture,capture-run,receiver}.cjs`, `tests/phase2-browser.jsx`, `examples/phase2-viewer.rs` | Bridge schema, independent LiveKit receivers, media measurements and combined acceptance report |
| `README.md` | Architecture, file inventory and verification instructions |

Run the capture fixture on the active 2560×1440, 280 Hz desktop. It uses the controlled D3D11 game, FFmpeg/ffplay, the local LiveKit server, the installed WebView2 runtime and the Phase 0 Electron runtime as independent receivers. The server fixture mints its own disposable tokens. Production clients only use the supplied room URL and participant token.

```powershell
npm.cmd install --prefix desktop/target/interop --no-save --ignore-scripts livekit-client@2.15.4
npm.cmd --prefix web run build
Push-Location desktop
cargo test --locked
cargo test --locked gpu_surface_to_hardware_hevc -- --ignored --nocapture
cargo build --release --locked
Pop-Location
node desktop/tests/phase1-smoke.cjs
node desktop/tests/phase2-capture.cjs
```

`target/phase2-results.json` contains the combined gate. The two runtime reports contain the receiver codec capabilities, inbound measurements and encrypted H.264 fallback check.

The shipped web app pins `livekit-client` to 2.26.2. Its worker and the Rust publisher both authenticate the Annex B prefix through the first HEVC slice's two-byte NAL header, including preceding parameter sets. The 2.15.4 worker has no HEVC parser. For the tested HEVC frames it uses the VP8 defaults of 10 clear bytes for a keyframe and 3 for a delta frame. AES-GCM rejects both. Use 2.26.2 for encrypted HEVC. An older peer that negotiates H.264 can decrypt the encrypted backup. A peer that advertises HEVC with a 2.15.4 worker must upgrade or select H.264. Codec negotiation does not communicate the worker version.

The transport test passes reassembled Rust ciphertext to the worker built into `web/dist`. The capture fixture also loads that worker in its independent modern receiver. A separate 2.15.4 SDK and worker join the encrypted room with H.264-only preferences to verify the backup through actual decoded frames.

WebView2 158.0.4370.61 on the test machine exposes H.264 receive with its normal WebRTC capabilities. Forcing HEVC features advertised H.265 Main in SDP, then the renderer exited with `0xc0000005` on its WebRTC worker/network thread as the first stream arrived. The host now uses the runtime's own HEVC capabilities. Its native MFT publisher can still send HEVC to capable receivers. The Phase 2 HEVC gate requires `video/H265` in inbound RTP stats on each runtime, so a successful H.264 fallback is reported separately.

## Live platform bridge

- `openPlatformLogin(platform)` opens a persistent WebView2 profile for Bilibili, Huya, Douyu, Douyin, YouTube or Twitch. Each platform normally uses its own folder below `%LOCALAPPDATA%\SyncStage3D\PlatformProfiles` and its own named profile. Automatic password saving and form autofill are disabled. Closing the window submits the platform session to the local resolver. Reopening the window can reuse website sessions until the platform expires or revokes them.
- `getPlatformLoginStatus({force?: boolean})` returns metadata only. The `verification` field distinguishes `none`, `saved`, `verified`, `invalid` and `unknown`. Only a verified Bilibili session sets `loggedIn` to true. A network failure preserves the local record. Other sites report saved status without claiming verification.
- `savePlatformCookie(platform, cookie)` accepts a Cookie header, JSON array or Netscape text. Imports update only the local resolver snapshot. The login window keeps its own account and can replace this snapshot after a successful login. Snapshots in `%APPDATA%\SyncStage3D\login-cookies.dat` use user-scoped Windows DPAPI. The embedded server's resolve endpoint does not read this store.
- `clearPlatformCookie(platform)` clears that platform's WebView2 browsing data and resolver snapshot. The default browser and other platform profiles remain untouched. Concurrent sign-in, import and clear requests for the same platform are rejected while a write is pending.
- To verify isolation on Windows, run `cargo test --locked --bin SyncStage3D webview::login::tests::persistence_and_clear_across_processes -- --exact --ignored` from `desktop`. This test uses temporary profiles and a synthetic domain across four processes, with no website navigation.
- `resolveStreamLocal({ url, cookie? })` accepts HTTP(S) and `bili:`, `bilibili:`, `huya:`, `douyu:`, `douyin:`, and `twitch:` shortcuts. Omit `cookie` to use saved credentials; pass an empty string for an anonymous lookup. Native platform results expose actual available CDN lines and qualities; the existing yt-dlp fallback remains usable when present or through the existing download path. Separate CDN origins receive the platform Referer, not first-party account cookies.
- `buildTimeshiftUrl(url, delaySec, referer?)` returns a synchronous loopback URL; `getTimeshiftProxyUrl({ url, delaySec, referer? })` validates it in Rust. Use an FLV option, not an HLS or VOD manifest. Each request fills its buffer from its own live edge, waits for the requested delay (0–90 seconds) and a keyframe, and plays the retained tags at their rebased timestamps. A very high bitrate or unusually long GOP can make the full delay unavailable within the 64 MiB / 95-second limit.
- `startLiveDanmaku({ slot, platform, roomId, url })` and `stopLiveDanmaku(slot)` manage independent `primary` and `secondary` subscriptions. `onLiveDanmaku(callback)` and `onLiveDanmakuStatus(callback)` deliver `{ kind, slot, ... }` event envelopes and return unsubscribe functions. Native wire support covers Bilibili, Douyu and best-effort Huya; Douyin reports `unsupported` instead of attempting an unsigned protobuf connection.
