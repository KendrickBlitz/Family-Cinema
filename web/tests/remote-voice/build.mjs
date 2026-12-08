import {build} from 'vite';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
await build({root:fileURLToPath(new URL('.',import.meta.url)),configFile:false,base:'./',build:{outDir:path.resolve(process.argv[2]),emptyOutDir:false}});
