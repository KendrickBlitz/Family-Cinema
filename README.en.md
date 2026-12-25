<p align="center">
  <img src="docs/showcase/icon.png" width="80" height="80" alt="">
</p>
<h1 align="center">SyncStage 3D</h1>
<p align="center">
  Watch together in a 3D cinema on Windows. Sync playback, talk from your seats, or share a screen.
</p>
<p align="center">
  <a href="https://github.com/KendrickBlitz/Family-Cinema/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/KendrickBlitz/Family-Cinema?label=SyncStage%203D&amp;color=29877c"></a>
  <img alt="Windows x64" src="https://img.shields.io/badge/Windows-x64-317da5">
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-b1793d"></a>
</p>
<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
</p>
<p align="center">
  <strong><a href="https://github.com/KendrickBlitz/Family-Cinema/releases/latest/download/SyncStage3D-Windows-x64-webview2.zip">Download for Windows x64</a></strong> ·
  <a href="https://github.com/KendrickBlitz/Family-Cinema/releases/latest/download/SyncStage3D-Windows-x64-webview2-slim.zip">Slim build</a> ·
  <a href="https://github.com/KendrickBlitz/Family-Cinema/releases/latest/download/SHA256SUMS">Checksums</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

## Get started

The **full build** includes a standalone decoder. The slim build downloads some components on demand. Extract the entire ZIP, keep the `resources` folder next to `SyncStage3D.exe`, and run the executable.

At the 5.4.0 launch, the minimum client version for smart rooms was 5.3.0. On 5.3.0, check for updates under Settings → Components & Updates (设置 → 组件与更新).

### Watch with friends

1. **Host a room.** Sign in with an account that has hosting access, enter a nickname, and select Create Room (创建房间). Registration requires an invitation. Hosting access is linked separately. See the [account guide](docs/accounts.md) to transfer an existing device authorization.
2. **Invite friends.** Copy the invitation link or six-digit code from the room menu at the top left. Guests select Join Room (加入房间), paste the link or enter the code, and wait for the host to let them in. Guests don’t need hosting access.
3. **Start the show.** The host can choose a source below the screen and sync playback, pauses, and seeks. To show everyone a window on your desktop, start screen sharing from the control center.

For LAN, home internet, or self-hosted rooms, open Advanced Network Settings (高级网络设置) in the lobby and choose [manual setup](docs/smart-network.md).

## Inside the theater

| Task | How it works |
| --- | --- |
| Look around, change seats, or adjust the lights | Move the mouse in seat view. Right-click while looking around to open the [control center](docs/spatial-stage.md). Press `Tab` to show the cursor or `Home` to face the screen. |
| Hear your friends clearly | Calibrate microphone gain in Settings (麦克风与发言). In the room, open voice controls (语音通话) to set individual volumes. Enable [spatial voice](docs/voice-controls.md) to hear people from the direction of their seats. |
| Take a break from a shared screen | Below the screen or in the control center, stop watching, switch to audio only, or resume. [These controls](docs/spatial-media.md) affect only your device. Voice chat stays connected. |
| Customize your avatar | Open Settings → Appearance (外观与弹幕) to edit facial features, draw bangs in layers, or wear a team jersey. You can save, import, export, and sync [avatar presets](docs/avatar-studio.md) across devices. |

**In 5.4.0** you can find people, send requests, manage friends, and block users. Online status, direct watch invitations, and private messages are currently disabled. Share a room link or code to watch together.

## Room access and privacy

- **Smart rooms** generate a key for each session. New invitations carry only the room code. The host still approves entry. We recommend 5.4.0 or later for everyone. When a host on the new version removes a member, the room key rotates. Turn your microphone or screen share back on as needed. Offline members and older clients may need to request entry again.
- **Network connections** try a direct connection first, which can reveal your IP address to peers. Enable Hide My IP (隐藏我的 IP) in Advanced Network Settings to use a server relay. Home rooms have their own passphrase and invitation settings.
- **Screen sharing** lets you choose what to capture. Check the window and audio source before sharing. Press `Ctrl + Shift + F9` to stop your own share immediately. If another app has claimed the shortcut, stop sharing in the player.

[Media privacy](docs/media-privacy.md) · [Troubleshooting](docs/media-recovery.md) · [Screen sharing performance](docs/cs2-screen-share.md) · [HDR and lighting](docs/hdr-pipeline.md) · [Sound effects and music](docs/room-sounds.md)

## Build from source

The Windows app uses Rust and WebView2, with React for the interface and Three.js for the theater. Install Node.js, Rust with the MSVC toolchain, the Visual Studio x64 C++ desktop tools, the Windows SDK, and the WebView2 Runtime. Run these commands in PowerShell from the repository root.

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

The [release guide](docs/release-runbook.md) covers the separate server build and deployment. See the [documentation index](docs/README.md), [architecture guide](docs/technical-guide.md), and [feature and test matrix](docs/features.md). The detailed guides are in Chinese.

Project code is available under the [MIT license](LICENSE). [Third-party components](web/public/licenses/) retain their own licenses. The full build includes decoder licensing and build instructions in `resources/bin/codec`. The corresponding FFmpeg source is available with the [release](https://github.com/KendrickBlitz/Family-Cinema/releases/latest).
