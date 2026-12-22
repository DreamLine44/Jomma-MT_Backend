const test = require('node:test');
const assert = require('node:assert/strict');
const { encryptPayload, decryptPayload } = require('../../src/services/deliveryOutbox');

test('delivery payload encryption round-trips and uses a different nonce', () => {
  const payload = { token: 'reset-token', email: 'person@example.com' };
  const secret = 'refresh-secret-at-least-32-characters';
  const first = encryptPayload(payload, secret);
  const second = encryptPayload(payload, secret);
  assert.notEqual(first, second);
  assert.deepEqual(decryptPayload(first, secret), payload);
  assert.throws(() => decryptPayload(first, 'different-secret'), /Unsupported state|bad decrypt|authenticate/i);
});
