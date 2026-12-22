// Offline checks for the handbook, its source pointers and the release baseline.
import {readFileSync, readdirSync, existsSync} from 'node:fs';
import {resolve, relative, isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../',import.meta.url));
const read = path => readFileSync(resolve(root,path),'utf8');
const index = read('docs/README.md');
const pages = readdirSync(resolve(root,'docs')).filter(f=>f.endsWith('.md'));
const errors = [];
let checked = 0;
for (const name of pages) {
  if(name!=='README.md' && !index.includes(']('+name+')')) errors.push('Missing index entry: '+name);
  const source = read('docs/'+name).replace(/^\x60{3}[\s\S]*?^\x60{3}/gm,'');
  for (const [,url] of source.matchAll(/\]\(([^)\s]+)\)/g)) {
    if(/^(?:[a-z]+:|#)/i.test(url)) continue;
    const file = resolve(root,'docs',decodeURIComponent(url.split('#')[0]));
    const rel = relative(root,file);
    if(isAbsolute(rel)||rel.startsWith('..')||!existsSync(file)) errors.push(name+' -> '+url);
    checked++;
  }
}
const release=read('CHANGELOG.md').match(/^## \[(\d+\.\d+\.\d+)\]/m)?.[1];
if(!release||!index.split('\n').some(l=>l.includes('Windows 正式版')&&l.includes(release)))
  errors.push('Review stable version in docs/README.md against CHANGELOG.md');
if(!read('README.md').includes('](docs/README.md)')) errors.push('Missing documentation link in README');
console.log(pages.length+' pages, '+checked+' local links, stable '+release);
if(errors.length) {console.error(errors.join('\n')); process.exitCode=1}
