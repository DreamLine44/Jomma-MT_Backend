const test = require('node:test');
const assert = require('node:assert/strict');
const { createTotpSecret, verifyTotp } = require('../../src/utils/totp');

test('creates a valid TOTP secret and rejects malformed codes', () => {
  const secret = createTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.equal(verifyTotp(secret, '123'), false);
  assert.equal(verifyTotp(secret, 'abcdef'), false);
});
