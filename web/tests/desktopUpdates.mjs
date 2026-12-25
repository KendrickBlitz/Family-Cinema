// Run with node web/tests/desktopUpdates.mjs. Only the injected bridge can
// handle update calls. The isolated loopback page has no access to the installer.
import {build} from 'vite';
import {spawn} from 'node:child_process';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';


const dir=await mkdtemp(join(tmpdir(),'ss-updates-'));
const browser=process.env.SYNCSTAGE_TEST_BROWSER ||
  join(process.env['ProgramFiles(x86)']||'','Microsoft','Edge','Application','msedge.exe');
const [{output}]=await build({configFile:false,logLevel:'error',esbuild:{jsx:'automatic'},
  build:{write:false,lib:{entry:join(import.meta.dirname,'desktopUpdates.jsx'),name:'lab',formats:['iife']}},
  define:{'process.env.NODE_ENV':'"production"'}});
const done=Promise.withResolvers();
const server=createServer((req,res)=>{
  if(req.url==='/test.js') {
    res.writeHead(200,{'Content-Type':'text/javascript'});
    res.end(output[0].code);
  } else if(req.url==='/result' && req.method==='POST'){
    let body='';
    req.on('data',chunk=>body+=chunk);
    req.on('end',()=>{res.end();done.resolve(body)});
  } else if(req.url==='/'){
    res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});
    res.end(`<!doctype html><body><script src="/test.js"></script><script>
      const send=data=>fetch('/result',{method:'POST',body:JSON.stringify(data)});
      (async()=>{try{await send(await lab.verifyUpdates())}catch(e){await send({error:e.stack})}})()
    </script>`);
  } else {res.writeHead(404);res.end()}
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const child=spawn(browser,['--headless','--dump-dom','--virtual-time-budget=14000','--disable-background-networking','--disable-extensions',
  '--disable-gpu','--no-first-run','--no-default-browser-check','--user-data-dir='+dir,
  'http://127.0.0.1:'+server.address().port+'/'],
  {windowsHide:true,stdio:['ignore','ignore','inherit']});
child.on('error',done.reject);
child.on('exit',code=>{if(code)done.reject(Error('Browser exited with code '+code))});
const timer=setTimeout(()=>done.reject(Error('Update interaction timed out')),20000);
try{
  const result=JSON.parse(await done.promise);
  if(result.error) throw Error(result.error);
  console.log('Desktop updates passed',result);
}finally{
  clearTimeout(timer);
  child.kill();
  server.close();
}
