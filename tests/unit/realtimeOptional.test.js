'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { configureRealtime, emitActivity } = require('../../src/services/realtimeOptional');

test('realtime disabled returns null and activity emission is a no-op', () => {
  assert.equal(configureRealtime(null, { realtimeEnabled: false }), null);
  assert.doesNotThrow(() => emitActivity({
    event: 'transfer-created',
    keys: ['transfers'],
    userIds: ['user-1'],
    roles: ['ADMIN']
  }));
});

test('realtime helper filters unrelated keys', () => {
  const { filterRealtimeKeys } = require('../../src/constants/realtime');
  assert.deepEqual(
    filterRealtimeKeys(['transfers', 'users', 'notifications', 'transfers']),
    ['transfers', 'notifications']
  );
  assert.deepEqual(
    filterRealtimeKeys(['fundings', 'pendingFundingCount', 'wallets', 'summary', 'ledger', 'audit']),
    ['fundings', 'pendingFundingCount', 'wallets', 'summary', 'ledger', 'audit']
  );
});
