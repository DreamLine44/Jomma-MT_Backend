'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const LedgerEntry = require('../../src/models/LedgerEntry');
const { postLedgerTransaction } = require('../../src/services/ledgerService');

test('posts multiple ledger lines in order within the transaction session', async t => {
  const session = {};
  const lines = [
    { transactionId: 'ADJ-TEST', account: 'WALLET_ADJUSTMENT_CLEARING', currency: 'EUR', debitMinor: 1000 },
    { transactionId: 'ADJ-TEST', account: 'AGENT_WALLET_AVAILABLE', owner: 'agent-1', currency: 'EUR', creditMinor: 1000 }
  ];
  let received;
  t.mock.method(LedgerEntry, 'create', async (...args) => {
    received = args;
    return [];
  });

  await postLedgerTransaction({ lines, session });

  assert.deepEqual(received, [lines, { session, ordered: true }]);
});
