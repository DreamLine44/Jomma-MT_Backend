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
  assert.throws(() => decryptPayload(first, 'different-secret'), /No configured delivery encryption key/);
});

test('delivery payloads support key rotation and decrypt legacy envelopes', () => {
  const payload = { notificationId: 'notification-1' };
  const previousKey = 'previous-delivery-key-at-least-32-characters';
  const currentKey = 'current-delivery-key-at-least-32-characters';
  const currentCiphertext = encryptPayload(payload, currentKey);
  const legacyEnvelope = JSON.parse(encryptPayload(payload, previousKey));
  delete legacyEnvelope.keyId;

  assert.deepEqual(decryptPayload(currentCiphertext, [currentKey, previousKey]), payload);
  assert.deepEqual(decryptPayload(JSON.stringify(legacyEnvelope), [currentKey, previousKey]), payload);
});
