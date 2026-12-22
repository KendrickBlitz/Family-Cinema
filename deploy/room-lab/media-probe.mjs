// Executed inside the coordinator container. Only the result leaves the process.
import { RoomServiceClient, AccessToken } from 'livekit-server-sdk';
import { SignalResponse } from '@livekit/protocol';
import { randomUUID } from 'node:crypto';

const [, , action, ip, tlsHost] = process.argv;
const { LIVEKIT_INTERNAL_HOST: host, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = process.env;
const admin = new RoomServiceClient(host, key, secret);
const empty = async () => {
  const state = await fetch('http://127.0.0.1:3407/internal/idle', {signal:AbortSignal.timeout(2500)});
  return state.ok && (await state.json()).idle === true && !(await admin.listRooms()).length;
};
if (!await empty()) console.log('busy');
else if (action === 'idle') console.log('idle');
else if (action === 'probe') {
  const room = 'health-' + randomUUID();
  const access = new AccessToken(key,secret,{identity:'probe',ttl:'30s'});
  access.addGrant({roomJoin:true,room,canPublish:false,canSubscribe:true,canPublishData:false});
  const ws = new WebSocket(host.replace('http:', 'ws:') + '/rtc?protocol=13&sdk=js&auto_subscribe=0&access_token=' + encodeURIComponent(await access.toJwt()));
  ws.binaryType = 'arraybuffer';
  let tls = !tlsHost, turn = false, udp = false, tcp = false;
  try {
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 4500);
      function done(){clearTimeout(timer); resolve()}
      ws.onerror = ws.onclose = done;
      ws.onmessage = event => {
        const {case:kind,value} = SignalResponse.fromBinary(new Uint8Array(event.data)).message;
        if (kind === 'join') {
          const urls = value.iceServers.flatMap(s=>s.urls);
          turn = urls.some(url=>url.split('?')[0]==='turn:'+ip+':13478');
          if (tlsHost) tls = urls.includes('turns:'+tlsHost+':443?transport=tcp');
        }
        const lines = kind === 'offer' ? value.sdp.split(/\r?\n/) :
          kind === 'trickle' && value.candidateInit ? [JSON.parse(value.candidateInit).candidate || ''] : [];
        for (const line of lines) {
          const [, , protocol, , addr, port] = line.split(' ');
          if (addr !== ip) continue;
          if (protocol?.toLowerCase()==='udp' && port==='17882') udp = true;
          if (protocol?.toLowerCase()==='tcp' && port==='17881') tcp = true;
        }
        if(turn && udp && tcp && tls) done();
      };
    });
    console.log(turn && udp && tcp && tls ? 'verified' : 'candidate-mismatch');
  } finally {
    ws.close();
    await admin.deleteRoom(room).catch(()=>{});
  }
}
