// Each knock has a fresh, non-exportable private key. Bind the reply to the
// exact invitation and room. Only the two devices see the plaintext passphrase.
const curve = {name:'ECDH', namedCurve:'P-256'};
const bytes = (text:string) => Uint8Array.from(atob(text), c=>c.charCodeAt(0));
const encode = (buffer:ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)));
const context = (room:string, guest:string) => new TextEncoder().encode('SyncStage/join/v1/'+room+'/'+guest);
export type KnockEnvelope = { host:string; iv:string; payload:string };

async function sessionKey(privateKey:CryptoKey, other:string) {
  const key = await crypto.subtle.importKey('raw',bytes(other),curve,false,[]);
  return crypto.subtle.deriveKey({name:'ECDH',public:key},privateKey,
    {name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}

export async function knockFingerprint(publicKey:string) {
  const hash = await crypto.subtle.digest('SHA-256',bytes(publicKey));
  return Array.from(new Uint8Array(hash,0,4),b=>b.toString(16).padStart(2,'0')).join('').toUpperCase();
}

export async function prepareKnock(room:string) {
  const pair = await crypto.subtle.generateKey(curve,false,['deriveKey']);
  const guest = encode(await crypto.subtle.exportKey('raw',pair.publicKey));
  const fingerprint = await knockFingerprint(guest);
  return { guest, fingerprint, async open(envelope:KnockEnvelope) {
    const key = await sessionKey(pair.privateKey,envelope.host);
    const data = await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(envelope.iv),
      additionalData:context(room,guest)},key,bytes(envelope.payload));
    return new TextDecoder('utf-8',{fatal:true}).decode(data);
  }};
}

export async function sealKnock(room:string, guest:string, passphrase:string):Promise<KnockEnvelope> {
  const pair = await crypto.subtle.generateKey(curve,false,['deriveKey']);
  const host = encode(await crypto.subtle.exportKey('raw',pair.publicKey));
  const key = await sessionKey(pair.privateKey,guest);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const payload = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:context(room,guest)},
    key,new TextEncoder().encode(passphrase));
  return { host, iv:encode(iv.buffer), payload:encode(payload) };
}

export function parseRoomInvite(raw:string, coordinator:string) {
  const app = /^syncstage:\/\/join\/([1-9]\d{5})\/?$/.exec(raw.trim());
  if (app) return {code:app[1],secret:''};
  try {
    const url = new URL(raw.trim());
    if (url.username || url.password || url.origin + url.pathname.replace(/\/$/,'') !== coordinator) return;
    const code = url.searchParams.get('room');
    const secret = new URLSearchParams(url.hash.slice(1)).get('e2ee');
    if (code && /^[1-9]\d{5}$/.test(code) && secret && secret.length<=128) return {code, secret};
  } catch { /* Normal text may be a bare room number. */ }
}
