// Isolated interaction check. No desktop shell, capture session or Windows HDR calls.
import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';

const browser=process.env.SYNCSTAGE_TEST_BROWSER||
  join(process.env['ProgramFiles(x86)']||'','Microsoft','Edge','Application','msedge.exe');
const done=Promise.withResolvers();
const server=await createServer({
  root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,
  cacheDir:'node_modules/.vite-picture-tests',esbuild:{jsx:'automatic'},
  server:{host:'127.0.0.1',port:0,hmr:false},optimizeDeps:{entries:['tests/picturePages.jsx']},
  plugins:[{name:'picture-pages-test',configureServer(server){
    server.middlewares.use((req,res,next)=>{
      if(req.url==='/report'&&req.method==='POST'){
        let data='';
        req.on('data',chunk=>data+=chunk);
        req.on('end',()=>{res.end();done.resolve(data)});
      }else if(req.url==='/'){
        res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});
        res.end(`<!doctype html><body><script type="module">
          const send=data=>fetch('/report',{method:'POST',body:JSON.stringify(data)});
          try{
            const {verifyPicturePages}=await import('/tests/picturePages.jsx');
            await send(await verifyPicturePages());
          }catch(e){await send({error:e.stack})}
        </script>`);
      }else next();
    });
  }}],
});
await server.listen();
const child=spawn(browser,[
  '--headless','--dump-dom','--virtual-time-budget=12000','--disable-background-networking','--disable-extensions','--disable-gpu',
  '--no-first-run','--no-default-browser-check','--user-data-dir='+mkdtempSync(join(tmpdir(),'ss-display-test-')),
  'http://127.0.0.1:'+server.httpServer.address().port+'/',
],{windowsHide:true,stdio:['ignore','ignore','inherit']});
child.on('error',done.reject);
child.on('exit',code=>{if(code)done.reject(Error('Browser exited with code '+code))});
const timer=setTimeout(()=>done.reject(Error('Settings test timed out')),20000);
try{
  const result=JSON.parse(await done.promise);
  if(result.error)throw Error(result.error);
  console.log('Picture pages passed',result);
}finally{
  clearTimeout(timer);
  child.kill();
  await server.close();
}
