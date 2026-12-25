import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {version} from './package.json';

export default defineConfig({
  base: './',
  plugins: [react(), {
    name: 'syncstage-player-build',
    apply: 'build',
    // Include public assets copied by Vite as well as the generated chunks.
    writeBundle({dir}) {
      if (!dir) throw new Error('Missing player output directory');
      const files: Record<string,string> = {};
      for (const name of readdirSync(dir, {recursive:true,encoding:'utf8'}).sort()) {
        const file = join(dir,name);
        if (name === 'player-build.json' || !statSync(file).isFile()) continue;
        files[name.replaceAll('\\','/')] = createHash('sha256').update(readFileSync(file)).digest('hex');
      }
      writeFileSync(join(dir,'player-build.json'),JSON.stringify({version,files}));
    },
  }],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3001',
      '/uploads': 'http://localhost:3001',
      '/socket.io': {
        target: 'http://localhost:3001',
        ws: true,
      },
    },
  },
});
