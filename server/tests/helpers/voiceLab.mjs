// Local integration tests only. Use a disposable mailbox, real grants and
// fresh LiveKit keys. The production coordinator still requires wss.
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import {labMedia} from '../../dist/labMedia.js';
import {fixture} from './accountFixture.mjs';

export async function voiceLab(t,executable){
  const key=randomBytes(12).toString('hex'),secret=randomBytes(32).toString('hex');
  const root=await mkdtemp(join(tmpdir(),'cinema-mic-'));
  const config=join(root,'local.yaml');
  let worker;
  const closing=new Set();
  t.after(async()=>{
    await Promise.allSettled([...closing]);
    if(worker&&worker.pid&&worker.exitCode===null&&worker.signalCode===null){
      const closed=once(worker,'close');
      worker.kill();await closed;
    }
    await rm(root,{recursive:true,force:true,maxRetries:4});
  });
  await writeFile(config,[
    'port: 18780','bind_addresses: ["127.0.0.1"]','rtc:',
    '  node_ip: "127.0.0.1"','  use_external_ip: false','  enable_loopback_candidate: true',
    '  ips:','    includes: ["127.0.0.1/32"]','  udp_port: 18782','  tcp_port: 18781',
    'keys:', '  "'+key+'": "'+secret+'"',''
  ].join('\n'),{mode:0o600});
  const address='127.0.0.1:18780';
  worker=spawn(executable,['--config',config],{stdio:'ignore',windowsHide:true,cwd:root});
  await once(worker,'spawn');
  for(let i=0;i<60;i++){
    await sleep(100);
    if(worker.exitCode!==null)throw new Error('Local media process unavailable');
    const ready=await fetch('http://'+address,{signal:AbortSignal.timeout(500)}).then(r=>r.ok).catch(()=>false);
    if(ready&&worker.exitCode===null){
      const local=labMedia('wss://'+address,'http://'+address,key,secret);
      const close=id=>{
        // A coordinator-only login check never joins the media room.
        const pending=local.close(id).catch(error=>{
          if(error?.status!==404&&error?.code!=='not_found')throw error;
        }).finally(()=>closing.delete(pending));
        closing.add(pending);
        return pending;
      };
      return fixture(t,{media:{...local,url:'ws://'+address,close}});
    }
  }
  throw new Error('Local media startup timed out');
}
