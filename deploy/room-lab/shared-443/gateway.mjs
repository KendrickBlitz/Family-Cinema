// Experimental single-host TLS terminator. No ALPN or SNI assumptions for TURN.
// Only the two private upstreams are reachable. HTTP authorization stays in Caddy.
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { createServer } from 'node:tls';
import { fileURLToPath } from 'node:url';

const http = {host:'http',port:8080};
const turn = {host:'media',port:5349};
const classifyAfter = 8;

export function classify(header) {
  if(header.length < classifyAfter) return;
  // RFC 8489, RFC 8656. A fresh TCP connection starts with Binding or Allocate.
  const type=header.readUInt16BE(0);
  if((type===1 || type===3) && header.readUInt16BE(2)%4===0 &&
      header.readUInt32BE(4)===0x2112a442) return 'turn';
  if(/^(GET |HEAD |POST |DELETE |OPTIONS )/.test(header.toString('latin1',0,8))) return 'http';
  return 'reject';
}

export function dispatch(client, targets={http,turn}, report=()=>{}) {
  // Both legs carry small audio, feedback and keepalive packets. Avoid Nagle
  // delaying them behind a peer's delayed ACK while video is ramping up.
  client.setNoDelay(true);
  let upstream;
  const abort=()=>{client.destroy(); upstream?.destroy()};
  client.on('error',abort).once('close',()=>upstream?.destroy());
  client.setTimeout(5000,abort);
  client.on('readable',function inspect(){
    const header=client.read(classifyAfter);
    if(!header){
      if(client.readableEnded) abort();
      return;
    }
    client.off('readable',inspect);
    const route=classify(header);
    if(route!=='turn' && route!=='http') return abort();
    upstream=connect(targets[route]);
    upstream.setNoDelay(true);
    upstream.on('error',abort).once('close',()=>client.end());
    upstream.setTimeout(3500,abort);
    upstream.once('connect',()=>{
      if(client.destroyed) return abort();
      report(route);
      // The header may span TLS records. Send the exact bytes once, in order.
      client.setTimeout(180000);
      upstream.setTimeout(180000);
      upstream.write(header);
      client.pipe(upstream).pipe(client);
    });
  });
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const key=readFileSync('/tls/privkey.pem');
  const cert=readFileSync('/tls/fullchain.pem');
  if(process.getuid()===0){
    process.setgroups([]);
    process.setgid(1000);
    process.setuid(1000);
  }
  const counts={http:0,turn:0};
  const server=createServer({key,cert,minVersion:'TLSv1.2',handshakeTimeout:5000,
    ALPNProtocols:['http/1.1','stun.turn','stun.nat-discovery']},
    socket=>dispatch(socket,{http,turn},route=>counts[route]++));
  key.fill(0);
  server.maxConnections=128;
  server.listen(8443,'0.0.0.0');
  // No client addresses, HTTP URLs, tokens or TURN payloads in logs.
  if(process.env.LAB_COUNTERS==='1') setInterval(()=>console.log(JSON.stringify(counts)),10000).unref();
}
