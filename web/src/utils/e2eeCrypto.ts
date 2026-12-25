const SALT_TEXT = 'SyncStage-3D-ZeroKnowledge-Salt-v5';
const ENVELOPE_PREFIX = 'e2ee:v1:';
const BIN_MAGIC = new Uint8Array([0x53, 0x53, 0x33, 0x44, 0x45, 0x32, 0x45, 0x31]); // "SS3DE2E1"

const keyCache = new Map<string, Promise<CryptoKey>>();
export function forgetRoomKey(passphrase:string){keyCache.delete(passphrase)}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * 从用户本地输入的端到端暗语派生 256-bit AES-GCM 密钥（暗语与密钥永不离开本地设备）
 */
export function deriveRoomCryptoKey(passphrase: string): Promise<CryptoKey> {
  const cached = keyCache.get(passphrase);
  if (cached) return cached;

  const promise = (async () => {
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey(
      'raw',
      enc.encode(passphrase),
      'PBKDF2',
      false,
      ['deriveKey']
    );
    return await crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: enc.encode(SALT_TEXT),
        iterations: 100_000,
        hash: 'SHA-256',
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  })();

  if(keyCache.size>=16)keyCache.delete(keyCache.keys().next().value!);
  keyCache.set(passphrase, promise);
  return promise;
}

/**
 * 计算 6 位大写十六进制密钥安全指纹（供房间内好友核对彼此密钥一致，不泄露原暗语）
 */
export async function computeE2eeFingerprint(passphrase: string): Promise<string> {
  if (!passphrase) return '';
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest(
    'SHA-256',
    enc.encode(`fingerprint:${SALT_TEXT}:${passphrase}`)
  );
  const arr = new Uint8Array(digest).subarray(0, 3);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

export function generateRandomPassphrase(): string {
  const rnd = new Uint8Array(16);
  crypto.getRandomValues(rnd);
  return Array.from(rnd)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * 加密任意 JSON 对象（流地址 URL、节目名、Referer、聊天文字与弹幕等）
 */
export async function encryptJsonPayload<T>(passphrase: string, payload: T): Promise<string> {
  const key = await deriveRoomCryptoKey(passphrase);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const plainBytes = new TextEncoder().encode(JSON.stringify(payload));
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plainBytes);
  return `${ENVELOPE_PREFIX}${toBase64(iv)}:${toBase64(new Uint8Array(cipherBuf))}`;
}

export async function decryptJsonPayload<T>(passphrase: string, envelope: string): Promise<T | null> {
  if (!passphrase || !envelope || !envelope.startsWith(ENVELOPE_PREFIX)) return null;
  try {
    const rest = envelope.slice(ENVELOPE_PREFIX.length);
    const sep = rest.indexOf(':');
    if (sep <= 0) return null;
    const iv = fromBase64(rest.slice(0, sep));
    const cipher = fromBase64(rest.slice(sep + 1));
    const key = await deriveRoomCryptoKey(passphrase);
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      cipher as BufferSource
    );
    return JSON.parse(new TextDecoder().decode(plainBuf)) as T;
  } catch {
    return null;
  }
}

/**
 * 加密二进制音频数据（用于自定义道具音效上传云盘零明文存储 & 5秒座位喊话纯内存密文广播）
 */
export async function encryptBinaryBuffer(
  passphrase: string,
  plainBuffer: ArrayBuffer
): Promise<ArrayBuffer> {
  const key = await deriveRoomCryptoKey(passphrase);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plainBuffer);
  const cipherBytes = new Uint8Array(cipherBuf);

  const out = new Uint8Array(BIN_MAGIC.length + iv.length + cipherBytes.length);
  out.set(BIN_MAGIC, 0);
  out.set(iv, BIN_MAGIC.length);
  out.set(cipherBytes, BIN_MAGIC.length + iv.length);
  return out.buffer;
}

export async function decryptBinaryBuffer(
  passphrase: string,
  encryptedBuffer: ArrayBuffer
): Promise<ArrayBuffer | null> {
  if (!passphrase || encryptedBuffer.byteLength <= BIN_MAGIC.length + 12 + 16) return null;
  const view = new Uint8Array(encryptedBuffer);
  for (let i = 0; i < BIN_MAGIC.length; i++) {
    if (view[i] !== BIN_MAGIC[i]) return null;
  }
  try {
    const iv = view.slice(BIN_MAGIC.length, BIN_MAGIC.length + 12);
    const cipher = view.slice(BIN_MAGIC.length + 12);
    const key = await deriveRoomCryptoKey(passphrase);
    return await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      cipher as BufferSource
    );
  } catch {
    return null;
  }
}

export function arrayBufferToBase64(buf: ArrayBuffer): string {
  return toBase64(new Uint8Array(buf));
}

export function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bytes = fromBase64(b64);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
