// An independent Chromium receiver, using the Electron runtime from Phase 0.
const { app, BrowserWindow } = require('electron');
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', process.env.PHASE2_MICROPHONE);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('enable-features', 'WebRtcAllowH265Receive,PlatformHEVCDecoderSupport');
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  window.webContents.on('render-process-gone', () => app.exit(2));
  await window.loadURL(process.argv.at(-1));
});
