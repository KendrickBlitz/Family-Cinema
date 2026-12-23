import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { SoundCategory } from './types.js';

const execFileAsync = promisify(execFile);

export interface SoundItem {
  id: string;
  name: string;
  category: SoundCategory;
  emoji: string;
  url: string;
  builtin?: boolean;
  encrypted?: boolean;
  encryptedMeta?: string;
  mimeType?: string;
  uploadedBy?: string;
  uploadedByUserId?: string;
  createdAt?: number;
}

export const STARTER_SOUNDS: Array<{
  id: string;
  name: string;
  category: SoundCategory;
  emoji: string;
  lavfiArgs: string[];
}> = [
  {
    id: 'builtin_ooooh',
    name: '😮哦！哦！哦！',
    category: 'meme',
    emoji: '😮',
    lavfiArgs: [
      '-f', 'lavfi',
      '-i', 'aevalsrc=0.35*sin(2*PI*(240+110*t)*t):d=1.8',
      '-af', 'afade=t=out:st=1.4:d=0.4',
    ],
  },
  {
    id: 'builtin_airhorn',
    name: '赛场空气喇叭',
    category: 'cheer',
    emoji: '📯',
    lavfiArgs: [
      '-f', 'lavfi',
      '-i', 'aevalsrc=0.35*sin(2*PI*440*t)+0.25*sin(2*PI*554*t)+0.2*sin(2*PI*659*t):d=0.9',
      '-af', 'afade=t=out:st=0.55:d=0.35',
    ],
  },
  {
    id: 'builtin_fail',
    name: '下饭悲伤长号',
    category: 'meme',
    emoji: '🎺',
    lavfiArgs: [
      '-f', 'lavfi',
      '-i', 'aevalsrc=0.4*sin(2*PI*(380*exp(-0.55*t))*t):d=1.25',
      '-af', 'afade=t=out:st=0.85:d=0.4',
    ],
  },
  {
    id: 'builtin_rimshot',
    name: '冷场鼓点 Ba-Dum-Tss',
    category: 'meme',
    emoji: '🥁',
    lavfiArgs: [
      '-f', 'lavfi',
      '-i', 'anoisesrc=color=white:duration=0.8:amplitude=0.3',
      '-af', 'afade=t=out:st=0.4:d=0.4',
    ],
  },
  {
    id: 'builtin_laugh',
    name: '全场爆笑罐头',
    category: 'meme',
    emoji: '🤣',
    lavfiArgs: [
      '-f', 'lavfi',
      '-i', 'anoisesrc=color=pink:duration=1.2:amplitude=0.28',
      '-af', 'bandpass=f=1100:width_type=h:w=700,afade=t=out:st=0.8:d=0.4',
    ],
  },
  {
    id: 'builtin_crickets',
    name: '尴尬冷场蟋蟀',
    category: 'meme',
    emoji: '🦗',
    lavfiArgs: [
      '-f', 'lavfi',
      '-i', 'aevalsrc=0.25*sin(2*PI*4200*t)*abs(sin(2*PI*6*t)):d=1.4',
      '-af', 'afade=t=out:st=1.0:d=0.4',
    ],
  },
  {
    id: 'builtin_gong',
    name: '卧槽震撼铜锣',
    category: 'meme',
    emoji: '💥',
    lavfiArgs: [
      '-f', 'lavfi',
      '-i', 'aevalsrc=0.4*sin(2*PI*140*t)*exp(-1.5*t)+0.25*sin(2*PI*295*t)*exp(-2.0*t):d=1.5',
      '-af', 'afade=t=out:st=1.1:d=0.4',
    ],
  },
  {
    id: 'builtin_alert',
    name: '高能警报拉响',
    category: 'meme',
    emoji: '🚨',
    lavfiArgs: [
      '-f', 'lavfi',
      '-i', 'aevalsrc=0.35*sin(2*PI*(820+200*sin(2*PI*4*t))*t):d=1.0',
      '-af', 'afade=t=out:st=0.75:d=0.25',
    ],
  },
  {
    id: 'builtin_cheer',
    name: '球场雷动欢呼',
    category: 'cheer',
    emoji: '🎉',
    lavfiArgs: [
      '-f', 'lavfi',
      '-i', 'anoisesrc=color=pink:duration=1.4:amplitude=0.32',
      '-af', 'bandpass=f=1250:width_type=h:w=850,afade=t=in:st=0:d=0.15,afade=t=out:st=0.9:d=0.5',
    ],
  },
  {
    id: 'builtin_clap',
    name: '666 全场掌声',
    category: 'cheer',
    emoji: '👏',
    lavfiArgs: [
      '-f', 'lavfi',
      '-i', 'anoisesrc=color=white:duration=1.3:amplitude=0.28',
      '-af', 'bandpass=f=1600:width_type=h:w=900,afade=t=out:st=0.9:d=0.4',
    ],
  },
  {
    id: 'builtin_fireworks',
    name: '绝杀巨幕烟花',
    category: 'cheer',
    emoji: '🎆',
    lavfiArgs: [
      '-f', 'lavfi',
      '-i', 'anoisesrc=color=brown:duration=1.5:amplitude=0.4',
      '-af', 'lowpass=f=900,afade=t=out:st=0.9:d=0.6',
    ],
  },
  {
    id: 'builtin_boo',
    name: '全场倒彩嘘声',
    category: 'boo',
    emoji: '🍅',
    lavfiArgs: [
      '-f', 'lavfi',
      '-i', 'aevalsrc=0.35*sin(2*PI*(210-65*t)*t)+0.18*sin(2*PI*(105-32*t)*t):d=1.2',
      '-af', 'afade=t=out:st=0.8:d=0.4',
    ],
  },
];

function findBuiltinAssetsDir(): string {
  const candidates = [
    process.env.BUILTIN_SOUNDS_DIR || '',
    path.resolve(process.cwd(), 'assets', 'builtin-sounds'),
    path.resolve(process.cwd(), 'server', 'assets', 'builtin-sounds'),
    path.resolve(process.cwd(), '..', 'server', 'assets', 'builtin-sounds'),
  ];
  for (const c of candidates) {
    if (c && fsSync.existsSync(c)) return c;
  }
  return '';
}

export class SoundboardStore {
  private soundsDir: string;
  private metaPath: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.soundsDir = path.join(dataDir, 'sounds');
    this.metaPath = path.join(dataDir, 'sounds.json');
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async init() {
    await fs.mkdir(this.soundsDir, { recursive: true });

    const assetsDir = findBuiltinAssetsDir();
    const existing = await this.list();
    const customOnly = existing.filter((item) => !item.builtin);
    const builtinList: SoundItem[] = [];

    for (const starter of STARTER_SOUNDS) {
      const outFile = `${starter.id}.mp3`;
      const outPath = path.join(this.soundsDir, outFile);
      const bundledPath = assetsDir ? path.join(assetsDir, outFile) : '';

      if (bundledPath && fsSync.existsSync(bundledPath)) {
        // 自动升级为内置公开素材库真实录音（若大小变化则覆盖旧版合成音效）
        let needCopy = true;
        try {
          const [srcSt, dstSt] = await Promise.all([fs.stat(bundledPath), fs.stat(outPath)]);
          if (srcSt.size === dstSt.size) needCopy = false;
        } catch {}
        if (needCopy) {
          await fs.copyFile(bundledPath, outPath);
        }
      } else {
        try {
          await fs.access(outPath);
        } catch {
          try {
            await execFileAsync('ffmpeg', ['-y', '-loglevel', 'error', ...starter.lavfiArgs, outPath]);
          } catch {}
        }
      }

      builtinList.push({
        id: starter.id,
        name: starter.name,
        category: starter.category,
        emoji: starter.emoji,
        url: `/uploads/sounds/${outFile}`,
        builtin: true,
        encrypted: false,
      });
    }

    // 同步分发快捷键与纯享投掷道具专用的短促拟声文件 (sfx_*.mp3)，不混入热梗按钮列表
    if (assetsDir) {
      try {
        const assetFiles = await fs.readdir(assetsDir);
        for (const f of assetFiles) {
          if (!f.startsWith('sfx_') || !f.endsWith('.mp3')) continue;
          const srcPath = path.join(assetsDir, f);
          const dstPath = path.join(this.soundsDir, f);
          let needCopy = true;
          try {
            const [sSt, dSt] = await Promise.all([fs.stat(srcPath), fs.stat(dstPath)]);
            if (sSt.size === dSt.size) needCopy = false;
          } catch {}
          if (needCopy) {
            await fs.copyFile(srcPath, dstPath);
          }
        }
      } catch {}
    }

    await this.withLock(async () => {
      const latest = await this.list();
      const latestCustom = latest.filter((item) => !item.builtin);
      await this.saveList([...builtinList, ...(latestCustom.length ? latestCustom : customOnly)]);
    });
  }

  async list(): Promise<SoundItem[]> {
    try {
      const raw = await fs.readFile(this.metaPath, 'utf-8');
      return JSON.parse(raw) as SoundItem[];
    } catch {
      return [];
    }
  }

  async getById(id: string): Promise<SoundItem | undefined> {
    const items = await this.list();
    return items.find((i) => i.id === id);
  }

  private async saveList(items: SoundItem[]) {
    const tmp = `${this.metaPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify(items, null, 2), 'utf-8');
      await fs.rename(tmp, this.metaPath);
    } catch (err) {
      await fs.unlink(tmp).catch(() => {});
      throw err;
    }
  }

  async addUploadedAudio(params: {
    tempFilePath: string;
    name: string;
    category: SoundCategory;
    emoji: string;
    uploadedBy: string;
    uploadedByUserId?: string;
    encrypted?: boolean;
    encryptedMeta?: string;
    mimeType?: string;
  }): Promise<SoundItem> {
    const id = `snd_${crypto.randomBytes(6).toString('hex')}`;

    if (params.encrypted) {
      const outFile = `${id}.enc`;
      const outPath = path.join(this.soundsDir, outFile);
      await fs.rename(params.tempFilePath, outPath);

      const item: SoundItem = {
        id,
        name: '[E2EE 加密音频]',
        category: params.category,
        emoji: '🔒',
        url: `/uploads/sounds/${outFile}`,
        builtin: false,
        encrypted: true,
        encryptedMeta: params.encryptedMeta || '',
        mimeType: params.mimeType || 'audio/webm',
        uploadedBy: params.uploadedBy,
        uploadedByUserId: params.uploadedByUserId,
        createdAt: Date.now(),
      };
      await this.withLock(async () => {
        const items = await this.list();
        items.push(item);
        await this.saveList(items);
      });
      return item;
    }

    const outFile = `${id}.mp3`;
    const outPath = path.join(this.soundsDir, outFile);

    try {
      await execFileAsync('ffmpeg', [
        '-y',
        '-loglevel', 'error',
        '-protocol_whitelist', 'file',
        '-t', '600',
        '-i', params.tempFilePath,
        '-vn',
        '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11',
        '-codec:a', 'libmp3lame',
        '-b:a', '128k',
        outPath,
      ], {
        timeout: 15_000,
        maxBuffer: 4 * 1024 * 1024,
      });
    } catch (err) {
      await fs.unlink(outPath).catch(() => {});
      throw err;
    }

    await fs.unlink(params.tempFilePath).catch(() => {});

    const item: SoundItem = {
      id,
      name: params.name.trim().slice(0, 32) || '自定义音频',
      category: params.category,
      emoji: params.emoji || '🔊',
      url: `/uploads/sounds/${outFile}`,
      builtin: false,
      encrypted: false,
      uploadedBy: params.uploadedBy,
      uploadedByUserId: params.uploadedByUserId,
      createdAt: Date.now(),
    };

    await this.withLock(async () => {
      const items = await this.list();
      items.push(item);
      await this.saveList(items);
    });
    return item;
  }

  async remove(id: string): Promise<boolean> {
    const target = await this.withLock(async () => {
      const items = await this.list();
      const found = items.find((i) => i.id === id);
      if (!found || found.builtin) return undefined;
      await this.saveList(items.filter((i) => i.id !== id));
      return found;
    });
    if (!target) return false;
    await fs.unlink(path.join(this.soundsDir, path.basename(target.url))).catch(() => {});
    return true;
  }
}
