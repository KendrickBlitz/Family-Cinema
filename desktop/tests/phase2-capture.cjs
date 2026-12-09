// Run each receiver on the active desktop, one at a time, against a new SFU.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const desktop = path.resolve(__dirname, '..');
const target = path.join(desktop, 'target');
const runtimes = ['electron', 'webview2'];
const failures = [];
const receivers = {};
let reference;
for (const runtime of runtimes) {
  if (runtime === 'webview2') {
    const build = spawnSync('cargo', ['build', '--release', '--locked', '--example', 'phase2-viewer'],
      { cwd: desktop, stdio: 'inherit', windowsHide: true });
    if (build.status !== 0) { failures.push('Independent WebView2 receiver build failed'); continue; }
  }
  const file = path.join(target, 'phase2-' + runtime + '-results.json');
  const start = Date.now();
  const child = spawnSync(process.execPath, [path.join(__dirname,'phase2-capture-run.cjs')], {
    stdio: 'inherit', env: { ...process.env, PHASE2_RECEIVER: runtime },
  });
  if (!fs.existsSync(file) || fs.statSync(file).mtimeMs < start - 1) {
    failures.push(runtime + ' did not produce a fresh report');
    continue;
  }
  const report = JSON.parse(fs.readFileSync(file, 'utf8'));
  reference ??= report;
  receivers[runtime] = { runtime: report.receiverRuntime, passed: report.passed, runs: report.runs, failures: report.failures };
  for (const reason of report.failures) {
    const message = report.receiverRuntime + ': ' + reason;
    if (!failures.includes(message)) failures.push(message);
  }
  if ((child.status !== 0 || report.passed !== true) && report.failures.length === 0)
    failures.push(runtime + ' did not pass');
}
const combined = { ...reference, receivers, passed: failures.length === 0, failures };
fs.writeFileSync(path.join(target, 'phase2-results.json'), JSON.stringify(combined, null, 2));
console.log('Phase 2', { passed: combined.passed, failures });
if (failures.length) process.exitCode = 1;
