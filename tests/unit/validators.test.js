const test = require('node:test');
const assert = require('node:assert/strict');
const { isValidEmail, isValidObjectId, isValidPassword, isValidTemporaryPassword, isValidPhone, pagination } = require('../../src/validators/commonValidators');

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

test('validates optional phone numbers without accepting unsupported characters', () => {
  assert.equal(isValidPhone('+220 123-4567'), true);
  assert.equal(isValidPhone('(220) 123.4567'), true);
  assert.equal(isValidPhone(''), true);
  assert.equal(isValidPhone('+220abc123'), false);
  assert.equal(isValidPhone('1'.repeat(31)), false);
  assert.equal(isValidPhone(null), false);
});

test('accepts only scalar 24-character hexadecimal MongoDB IDs', () => {
  assert.equal(isValidObjectId('507f1f77bcf86cd799439011'), true);
  assert.equal(isValidObjectId({ $ne: null }), false);
  assert.equal(isValidObjectId('not-an-object-id'), false);
});

test('accepts temporary passwords with twelve or more Unicode characters and a letter', () => {
  assert.equal(isValidTemporaryPassword('abc123456789'), true);
  assert.equal(isValidTemporaryPassword('ABC123456789'), true);
  assert.equal(isValidTemporaryPassword('ñ12345678901'), true);
  assert.equal(isValidTemporaryPassword('abc12345678'), false);
  assert.equal(isValidTemporaryPassword('a😀'.repeat(3)), false);
  assert.equal(isValidTemporaryPassword('1234567'), false);
  assert.equal(isValidTemporaryPassword('a'.repeat(73)), false);
  assert.equal(isValidTemporaryPassword(null), false);
});

test('validates account passwords by Unicode character count and UTF-8 byte limit', () => {
  assert.equal(isValidPassword('a'.repeat(12)), true);
  assert.equal(isValidPassword('😀'.repeat(12)), true);
  assert.equal(isValidPassword('😀'.repeat(6)), false);
  assert.equal(isValidPassword('😀'.repeat(18)), true);
  assert.equal(isValidPassword('😀'.repeat(19)), false);
  assert.equal(isValidPassword('é'.repeat(37)), false);
  assert.equal(isValidPassword(null), false);
});
