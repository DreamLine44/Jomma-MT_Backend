const test = require('node:test');
const assert = require('node:assert/strict');
const { ensureRateLimitIndex } = require('../../src/config/database');

test('database startup index setup leaves an existing rate-limit TTL index unchanged', async () => {
  let created = false;
  await ensureRateLimitIndex({
    indexes: async () => [
      { key: { _id: 1 } },
      { key: { expiresAt: 1 }, expireAfterSeconds: 0 }
    ],
    createIndex: async () => { created = true; }
  });

  assert.equal(created, false);
});

test('database startup creates the rate-limit TTL index when the collection is new', async () => {
  let createIndexCall;
  const missingCollection = new Error('Namespace not found.');
  missingCollection.code = 26;
  await ensureRateLimitIndex({
    indexes: async () => { throw missingCollection; },
    createIndex: async (...args) => { createIndexCall = args; }
  });

  assert.deepEqual(createIndexCall, [
    { expiresAt: 1 },
    { expireAfterSeconds: 0, name: 'rate_limit_expiry_ttl' }
  ]);
});

test('database startup surfaces rate-limit index permission failures', async () => {
  const permissionError = new Error('not authorized to list indexes');
  permissionError.code = 13;
  let created = false;
  await assert.rejects(ensureRateLimitIndex({
    indexes: async () => { throw permissionError; },
    createIndex: async () => { created = true; }
  }), permissionError);

  assert.equal(created, false);
});
