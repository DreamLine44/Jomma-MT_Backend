'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildWalletStatementPdf } = require('../../src/utils/walletStatementPdf');

test('wallet statement PDF includes every activity across multiple pages', () => {
  const events = Array.from({ length: 83 }, (_, index) => ({
    createdAt: new Date('2026-01-01T00:00:00Z'),
    reference: `REF-${index + 1}`,
    activity: 'Wallet adjustment',
    amount: '10.00',
    runningBalance: `${index + 1}.00`
  }));
  const pdf = buildWalletStatementPdf({
    accountName: 'Test Agent',
    currency: 'EUR',
    openingBalance: '0.00',
    closingBalance: '83.00',
    totals: { fundingMinor: '83.00', adjustmentNetMinor: '83.00', paidOutMinor: '0.00' },
    events
  });
  const text = pdf.toString('latin1');
  assert.equal(text.includes('/Type /Page'), true);
  assert.equal((text.match(/\/Type \/Page /g) || []).length, 3);
  assert.equal(text.includes('REF-83'), true);
  assert.equal(text.includes('Page 3 of 3'), true);
});
