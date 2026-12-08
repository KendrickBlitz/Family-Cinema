// Run from the project root with electron/node_modules/.bin/electron electron/tools/test-voice-playback.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../../web/node_modules/typescript');

async function verify() {
  const rate = 48000;
  const context = new OfflineAudioContext(2, rate, rate);
  const playback = createVoicePlayback(context, context.destination);
  const source = context.createBufferSource();
  const stimulus = context.createBuffer(2, rate, rate);
  const left = stimulus.getChannelData(0);
  for (let i = 0; i < rate; i++) left[i] = 0.2 * Math.sin(2 * Math.PI * 440 * i / rate);
  source.buffer = stimulus;
  source.connect(playback.input);
  playback.update(1);
  source.start();
  const changes = [
    [0.2, () => playback.update(1, [-5, 0, -1])],
    [0.4, () => playback.update(1, [5, 0, -1])],
    [0.6, () => playback.update(1.5)],
    [0.8, () => playback.update(0)],
  ].map(([time, update]) => context.suspend(time).then(() => { update(); return context.resume(); }));
  const [rendered] = await Promise.all([context.startRendering(), ...changes]);
  function rms(t, ch) {
    const samples = rendered.getChannelData(ch).subarray(t * rate, (t + 0.06) * rate);
    return Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
  }
  const [plain, leftSeat, rightSeat, plainBoost, mute] =
    [0.1, 0.3, 0.5, 0.7, 0.9].map(t => [rms(t, 0), rms(t, 1)]);
  const near = (a, b) => Math.abs(a - b) < 0.0001;
  if (!near(plain[0], plain[1]) || Math.abs(plain[0] - 0.1 / Math.sqrt(2)) > 0.001 ||
      !(leftSeat[0] > leftSeat[1] && rightSeat[1] > rightSeat[0]) ||
      !near(plainBoost[0], plainBoost[1]) || !near(plainBoost[0], plain[0] * 1.5) ||
      mute.some(v => v !== 0)) throw Error(JSON.stringify({ plain, leftSeat, rightSeat, plainBoost, mute }));
  playback.disconnect();
  return { plain, leftSeat, rightSeat, plainBoost, mute };
}

app.whenReady().then(async () => {
  const source = fs.readFileSync(path.join(__dirname, '../../web/src/utils/voicePlayback.ts'), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  const result = await win.webContents.executeJavaScript(
    `(async()=>{const exports={};${js};return (${verify.toString()})();})()`
  );
  console.log(JSON.stringify(result));
  app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
