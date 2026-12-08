// Build with node web/tests/remote-voice/build.mjs <dir>, then run via Electron with <dir> as the last argument.
const {app,BrowserWindow}=require('electron');
const {AccessToken}=require('../../server/node_modules/livekit-server-sdk');
const {spawn}=require('node:child_process');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomBytes}=require('node:crypto');
const dir=path.resolve(process.argv[2]), port=17994, url='ws://127.0.0.1:'+port;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const secret=randomBytes(32).toString('hex');
let server,tmp;
app.commandLine.appendSwitch('autoplay-policy','no-user-gesture-required');
const run=(w,s)=>w.webContents.executeJavaScript(s,true);
async function token(identity){const t=new AccessToken('test',secret,{identity});t.addGrant({roomJoin:true,room:'local-audio-test'});return t.toJwt()}
async function ready(fn){for(let i=0;i<60;i++){if(await fn())return;await wait(120)}throw Error('Timed out waiting for test client')}
async function main(){
 const health=()=>fetch('http://127.0.0.1:'+port).then(r=>r.ok,()=>false);
 if(await health())throw Error('Test port is in use');
 tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cinema-voice-'));
 const cfg=path.join(tmp,'room.yaml');
 fs.writeFileSync(cfg,`port: ${port}\nbind_addresses: ["127.0.0.1"]\nrtc:\n  node_ip: 127.0.0.1\n  enable_loopback_candidate: true\n  tcp_port: ${port+1}\n  udp_port: ${port+2}\nkeys:\n  test: "${secret}"\n`);
 server=spawn(path.resolve(__dirname,'../../bin/livekit-server.exe'),['--config',cfg],{windowsHide:true,stdio:'ignore'});
 await ready(health);
 const opts={show:false,webPreferences:{backgroundThrottling:false}};
 const rx=new BrowserWindow(opts),tx=new BrowserWindow(opts);
 for(const w of [rx,tx]){w.webContents.setAudioMuted(true);await w.loadFile(path.join(dir,'index.html'))}
 await run(rx,'window.listen('+JSON.stringify(url)+','+JSON.stringify(await token('listener'))+')');
 await ready(()=>run(rx,"window.testRoom?.state==='connected'"));
 await run(tx,'window.talk('+JSON.stringify(url)+','+JSON.stringify(await token('talker'))+')');
 await ready(()=>run(rx,"!!window.testRoom.remoteParticipants.get('talker')?.getTrackPublication('microphone')?.track"));
 async function check(label,spatial,mute=false){
   await wait(500);
   const result=await run(rx,'window.report()');
   console.log(label,JSON.stringify(result));
   const [l,r]=result.rms;
   if(result.rawOutput||!(mute?Math.max(l,r)<0.0001:spatial?l>r*1.15 && r>0.0001:l>0.001 && Math.abs(l-r)<0.0001))throw Error('Unexpected audio output: '+label);
 }
 await check('normal',false);
 await run(rx,'window.testRoom.startAudio()'); await check('SDK audio resumed',false);
 await run(rx,'window.changeMode(true)'); await check('spatial',true);
 await run(rx,'window.memberVolume(0)'); await check('spatial muted',true,true);
 await run(rx,'window.changeMode(false)'); await check('normal muted',false,true);
 await run(rx,'window.memberVolume(1)'); await check('restored',false);
 await run(rx,'window.resubscribe()'); await run(rx,'window.testRoom.startAudio()'); await check('resubscribed',false);
 console.log('PASS');
}
function end(code){server?.kill();if(tmp){const cfg=path.join(tmp,'room.yaml');fs.rmSync(cfg,{force:true});try{fs.rmdirSync(tmp)}catch{}}app.exit(code)}
app.whenReady().then(main).then(()=>end(0),e=>{console.error(e.message);end(1)});
setTimeout(()=>{console.error('Test timed out');end(1)},35000).unref();
