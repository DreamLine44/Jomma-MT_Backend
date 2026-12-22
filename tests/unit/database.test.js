const test = require('node:test');
const assert = require('node:assert/strict');
const { ensureRateLimitIndex, ensureAuthSessionTTLIndex } = require('../../src/config/database');
const { initializeApplicationIndexes } = require('../../src/services/indexSetup');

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

test('database startup creates the auth-session TTL index when missing', async () => {
  let createIndexCall;
  await ensureAuthSessionTTLIndex({
    indexes: async () => [{ key: { _id: 1 } }],
    createIndex: async (...args) => { createIndexCall = args; }
  });
  assert.deepEqual(createIndexCall, [
    { expiresAt: 1 },
    { expireAfterSeconds: 0, name: 'auth_session_expiry_ttl' }
  ]);
});

test('database startup creates application indexes automatically', async () => {
  const created = [];
  const model = name => ({
    modelName: name,
    collection: {
      collectionName: name,
      indexes: async () => [],
      dropIndex: async () => assert.fail('No legacy index should be removed.')
    },
    createIndexes: async () => { created.push(name); }
  });
  const transfer = model('Transfer');
  const ledger = model('LedgerEntry');
  const other = model('Other');

  await initializeApplicationIndexes({
    models: [transfer, ledger, other],
    requiredUniqueIndexes: []
  });

  assert.deepEqual(created, ['Transfer', 'LedgerEntry', 'Other']);
});

test('database startup repairs an outdated required unique index automatically', async () => {
  const dropped = [];
  const created = [];
  const transfer = {
    modelName: 'Transfer',
    collection: {
      collectionName: 'transfers',
      indexes: async () => [{
        name: 'outdated_idempotency',
        key: { createdBy: 1, idempotencyKey: 1 },
        unique: true,
        partialFilterExpression: { idempotencyKey: { $exists: true } }
      }],
      dropIndex: async name => { dropped.push(name); }
    },
    createIndexes: async () => { created.push('Transfer'); }
  };
  const ledger = {
    modelName: 'LedgerEntry',
    collection: {
      collectionName: 'ledgerentries',
      indexes: async () => [],
      dropIndex: async () => assert.fail('No legacy ledger index should be removed.')
    },
    createIndexes: async () => { created.push('LedgerEntry'); }
  };

  await initializeApplicationIndexes({
    models: [transfer, ledger],
    requiredUniqueIndexes: [[
      transfer,
      { createdBy: 1, idempotencyKey: 1 },
      { idempotencyKey: { $type: 'string' } }
    ]]
  });

  assert.deepEqual(dropped, ['outdated_idempotency']);
  assert.deepEqual(created, ['Transfer', 'LedgerEntry']);
});
