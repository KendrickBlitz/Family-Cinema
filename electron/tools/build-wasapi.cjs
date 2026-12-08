const { mkdirSync, existsSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const outputDir = path.resolve(__dirname, '../bin');
const executable = path.join(outputDir, 'wasapi-capture.exe');
if (process.argv.includes('--if-missing') && existsSync(executable)) process.exit(0);

mkdirSync(outputDir, { recursive: true });
const build = spawnSync('rustc', [
  '--edition=2021', '-O', '--target', 'x86_64-pc-windows-msvc',
  path.join(__dirname, 'wasapi-capture.rs'), '-o', executable,
], { stdio: 'inherit' });
if (build.error) console.error('编译 WASAPI 组件需要 Rust x64 MSVC 工具链和 Windows SDK。', build.error.message);
process.exitCode = build.status ?? 1;
