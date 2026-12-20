'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { recipientDetailsMatch } = require('../../src/utils/recipient');

test('matches recipient name and phone after harmless formatting normalization', () => {
  assert.equal(recipientDetailsMatch('  Jane Doe ', '+220 123-4567', { recipientName: 'Jane Doe', recipientPhone: '+2201234567' }), true);
});

test('rejects mismatched or missing recipient details', () => {
  const transfer = { recipientName: 'Jane Doe', recipientPhone: '+2201234567' };
  assert.equal(recipientDetailsMatch('Jane D', '+2201234567', transfer), false);
  assert.equal(recipientDetailsMatch('Jane Doe', '+2209999999', transfer), false);
  assert.equal(recipientDetailsMatch('', '+2201234567', transfer), false);
});
