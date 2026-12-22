// Run the isolated client pair from the local checkout after building the lab.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createCoordinator } from '../server/dist/coordinator.js';

const audioPreview = process.argv.includes('--sounds');
const lab = fileURLToPath(new URL(audioPreview?'../data/preview-sounds-local/':'../data/coord-lab/',import.meta.url));
const cwd = path.join(lab,'SyncStage3D');
const exe = path.join(cwd,'SyncStage3D.exe');
const webRoot = path.join(cwd,'resources','web-dist');
if (!existsSync(exe) || !existsSync(path.join(webRoot,'index.html'))) {
  throw Error('Build the lab first. See docs/room-lab.md');
}
const app = await createCoordinator({webRoot});
const windows = [];
try {
  const address = await app.listen({host:'127.0.0.1',port:3407});
  console.log('实验服务已启动', address);
  console.log('在第一个窗口创建房间并复制分享链接，在第二个窗口选择「加入房间」并粘贴。');
  console.log('本机实验期间请保留此窗口，两个客户端退出后服务自动停止。');
  for (const name of ['host','guest']) {
    const profile = path.join(lab,'profiles',name);
    mkdirSync(profile,{recursive:true});
    const child = spawn(exe,[],{cwd,stdio:'ignore',env:{
      ...process.env, APPDATA:profile, LOCALAPPDATA:profile,
      WEBVIEW2_USER_DATA_FOLDER:path.join(profile,'webview'),
    }});
    windows.push(once(child,'exit'));
  }
  await Promise.all(windows);
} finally {
  await app.close();
}
