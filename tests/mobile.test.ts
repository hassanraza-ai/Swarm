import assert from 'node:assert/strict';
import test from 'node:test';
import { coordinator, connectPhone, native } from '../src/web/mobile.js';

test('phone pairing uses HTTPS origins and refuses to put credentials into browser storage', async () => {
  assert.equal(coordinator(' https://HQ.example.com:8443/ '), 'https://hq.example.com:8443');
  for (const input of ['http://hq.example.com', 'https://localhost', 'https://name:secret@hq.example.com',
    'https://hq.example.com/other', 'https://hq.example.com?x=y', 'https://hq.example.com/#key', 'file:///tmp']) {
    assert.throws(() => coordinator(input));
  }
  assert.equal(native, false);
  await assert.rejects(connectPhone('https://hq.example.com', 'Test', '1111-2222-3333-4444-5555'), /Secure device storage/);
});
