// Install the legacy worker into the disposable build directory before running:
// npm install --prefix desktop/target/interop --no-save --ignore-scripts livekit-client@2.15.4
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

// Run the actual distributed workers. Only the message port and frame metadata
// are provided by the harness. Key derivation and both transforms run in the SDK.
async function transform(bundle, kind, codec, bytes, frameType = 'delta') {
  const done = Promise.withResolvers();
  let output;
  let cryptorError;
  const context = vm.createContext({
    self: {}, onmessage: null, crypto: webcrypto, console, TextEncoder,
    TransformStream, Uint8Array, ArrayBuffer, AbortController, setTimeout, clearTimeout,
    postMessage(msg) {
      if (msg.kind === 'error') cryptorError = msg.data.error?.message;
    },
  });
  vm.runInContext(fs.readFileSync(bundle, 'utf8'), context, { filename: bundle });
  const send = (kind, data) => context.onmessage({ data: { kind, data } });
  const participantIdentity = 'interop';
  send('init', { loglevel: 'silent', keyProviderOptions: {
    sharedKey: true, ratchetSalt: 'LKFrameEncryptionKey', ratchetWindowSize: 0,
    keyringSize: 16, failureTolerance: -1, keySize: 128,
  } });
  const key = await webcrypto.subtle.importKey('raw', new TextEncoder().encode('test phrase'),
    'PBKDF2', false, ['deriveKey', 'deriveBits']);
  send('setKey', { key, keyIndex: 0, updateCurrentKeyIndex: true });
  send('enable', { enabled: true, participantIdentity, local: true });
  send(kind, {
    codec, encrypted: true, participantIdentity, trackId: 'screen',
    readableStream: new ReadableStream({ start(controller) {
      controller.enqueue({ data: Uint8Array.from(bytes).buffer, type: frameType,
        timestamp: 90000, getMetadata: () => ({ synchronizationSource: 42, payloadType: 96 }) });
      controller.close();
    } }),
    writableStream: new WritableStream({
      write(frame) { output = Buffer.from(frame.data); },
      close() { done.resolve(); },
      abort(error) { done.reject(error); },
    }),
  });
  const timer = setTimeout(() => done.reject(Error('Worker transform timed out')), 5000);
  try { await done.promise; } finally { clearTimeout(timer); }
  return { output, cryptorError };
}

const web = path.resolve(__dirname, '../../web');
function shippedWorker() {
  const assets = path.join(web, 'dist/assets');
  const matches = fs.readdirSync(assets).filter(name => /^livekit-client\.e2ee\.worker-[\w-]+\.js$/.test(name));
  assert.equal(matches.length, 1, 'Build web/dist before testing the shipped worker');
  return path.join(assets, matches[0]);
}
async function interoperability() {
  const legacy = path.resolve(__dirname, '../target/interop/node_modules/livekit-client');
  const version = require(path.join(web, 'node_modules/livekit-client/package.json')).version;
  assert.equal(version, '2.26.2');
  assert.equal(require(path.join(web, 'package.json')).dependencies['livekit-client'], version);
  const legacyVersion = require(path.join(legacy, 'package.json')).version;
  assert.equal(legacyVersion, '2.15.4');
  const current = shippedWorker();
  const legacyWorker = path.join(legacy, 'dist/livekit-client.e2ee.worker.js');
  const rows = [];
  const start = [0, 0, 0, 1];
  const cases = [
    ['h264', 'delta', [...start, 0x41, 0x9a]],
    ['h265', 'delta', [...start, 0x02, 0x01]],
    // VPS, SPS and PPS followed by the two-byte IDR slice header.
    ['h265', 'key', [...start, 0x40, 1, 12, ...start, 0x42, 1, 1, ...start, 0x44, 1, 0xc0, ...start, 0x26, 1]],
  ];
  for (const [codec, frameType, header] of cases) {
    const raw = Buffer.from([...header, 0xe0, 0x51, 0xf2, 0x14, 0xa5, 0x24, 0x80]);
    const { output: encrypted } = await transform(current, 'encode', codec, raw, frameType);
    assert(encrypted && encrypted.length > raw.length);
    assert.deepEqual(encrypted.subarray(0, header.length), Buffer.from(header));
    for (const [receiver, worker] of [[version, current], [legacyVersion, legacyWorker]]) {
      const decoded = await transform(worker, 'decode', codec, encrypted, frameType);
      const supported = receiver === version || codec === 'h264';
      const decrypted = !!decoded.output?.equals(raw);
      if (supported) assert(decrypted && !decoded.cryptorError, receiver + ' failed to decrypt ' + codec);
      else {
        assert.equal(decoded.output, undefined, 'Legacy HEVC must reject this frame');
        assert.match(decoded.cryptorError ?? '', /InvalidKey: Decryption failed/);
      }
      rows.push({ codec, frameType, clearBytes: header.length, sender: version, receiver, supported, decrypted, error: decoded.cryptorError });
    }
  }
  return rows;
}
async function main() {
  if (process.argv.includes('--decrypt-native')) {
    const wire = Buffer.from(fs.readFileSync(0, 'utf8'), 'hex');
    const decoded = await transform(shippedWorker(), 'decode', 'h265', wire);
    assert(decoded.output, decoded.cryptorError || 'Native HEVC frame dropped');
    process.stdout.write(decoded.output);
    return;
  }
  const rows = await interoperability();
  console.table(rows);
}
module.exports = { interoperability, shippedWorker };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
