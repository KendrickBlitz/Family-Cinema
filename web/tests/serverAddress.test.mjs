import test from 'node:test';
import assert from 'node:assert/strict';
import {localHostCredential, normalizeServerAddress, passwordForServer} from '../src/utils/serverAddress.ts';

test('only the running built-in server may supply a password for its own address', () => {
  const own = {localUrl:'http://localhost:3001/', running:true, external:false, hostPassword:'fixture'};
  const bound = localHostCredential(own);
  assert.equal(passwordForServer(bound, normalizeServerAddress('localhost', 'lan')), 'fixture');
  for (const other of ['https://localhost:3001','http://localhost:3002','http://localhost:3001/other','http://example.test','']) {
    assert.equal(passwordForServer(bound, other), '');
  }
  for (const change of [{external:true}, {running:false}, {localUrl:''}]) {
    assert.equal(localHostCredential({...own,...change}).value,'');
  }
});
