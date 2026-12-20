const test = require('node:test');
const assert = require('node:assert/strict');
const { isValidEmail, isValidObjectId, isValidTemporaryPassword, pagination } = require('../../src/validators/commonValidators');

test('validates email addresses without accepting malformed values', () => {
  assert.equal(isValidEmail('person@example.com'), true);
  assert.equal(isValidEmail('not-an-email'), false);
  assert.equal(isValidEmail('person@example.com'.repeat(20)), false);
  assert.equal(isValidEmail(null), false);
});

test('normalizes pagination values and enforces maximum page size', () => {
  assert.deepEqual(pagination({ page: '3', limit: '500' }), { page: 3, limit: 100, skip: 200 });
  assert.deepEqual(pagination({ page: '-2', limit: '0' }), { page: 1, limit: 25, skip: 0 });
});

test('accepts only scalar 24-character hexadecimal MongoDB IDs', () => {
  assert.equal(isValidObjectId('507f1f77bcf86cd799439011'), true);
  assert.equal(isValidObjectId({ $ne: null }), false);
  assert.equal(isValidObjectId('not-an-object-id'), false);
});

test('accepts temporary passwords with seven or more characters and a letter', () => {
  assert.equal(isValidTemporaryPassword('abc1234'), true);
  assert.equal(isValidTemporaryPassword('ABC1234'), true);
  assert.equal(isValidTemporaryPassword('ñ123456'), true);
  assert.equal(isValidTemporaryPassword('abc123'), false);
  assert.equal(isValidTemporaryPassword('1234567'), false);
  assert.equal(isValidTemporaryPassword('a'.repeat(73)), false);
  assert.equal(isValidTemporaryPassword(null), false);
});
