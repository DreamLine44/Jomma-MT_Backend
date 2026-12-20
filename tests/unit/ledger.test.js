'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateLedgerLines } = require('../../src/utils/ledger');

const base = [
  { account: 'AGENT_WALLET_AVAILABLE', owner: 'agent-1', currency: 'GMD', debitMinor: 1000, creditMinor: 0 },
  { account: 'AGENT_WALLET_RESERVED', owner: 'agent-1', currency: 'GMD', debitMinor: 0, creditMinor: 1000 }
];

test('accepts balanced single-currency ledger transactions', () => {
  assert.equal(validateLedgerLines(base), true);
});

test('rejects unbalanced, mixed-currency, one-sided and ownerless wallet entries', () => {
  assert.throws(() => validateLedgerLines([base[0], { ...base[1], creditMinor: 999 }] ), /not balanced/);
  assert.throws(() => validateLedgerLines([base[0], { ...base[1], currency: 'EUR' }]), /one currency/);
  assert.throws(() => validateLedgerLines([base[0]]), /at least two/);
  assert.throws(() => validateLedgerLines([{ ...base[0], owner: undefined }, base[1]]), /identify their owner/);
  assert.throws(() => validateLedgerLines([{ ...base[0], debitMinor: 0, creditMinor: 0 }, base[1]]), /exactly one/);
});
