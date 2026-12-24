'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const BusinessSettings = require('../../src/models/BusinessSettings');
const chatController = require('../../src/controllers/chatController');

test('workspace chat is unrestricted for users when enabled and admin requests always remain allowed', async t => {
  t.mock.method(BusinessSettings, 'findById', () => ({
    lean: async () => ({ chatEnabled: true })
  }));

  assert.equal(await chatController.canChat(
    { role: 'AGENT' },
    { role: 'AGENT' }
  ), true);
  assert.equal(await chatController.canChat(
    { role: 'CUSTOMER' },
    { role: 'ADMIN' }
  ), true);
  assert.equal(await chatController.canChat(
    { role: 'ADMIN' },
    { role: 'CUSTOMER' }
  ), true);
});

test('admin control disables normal-user chat while admin chat remains available', async t => {
  t.mock.method(BusinessSettings, 'findById', () => ({
    lean: async () => ({ chatEnabled: false })
  }));

  assert.equal(await chatController.canChat(
    { role: 'AGENT' },
    { role: 'CUSTOMER' }
  ), false);
  assert.equal(await chatController.canChat(
    { role: 'CUSTOMER' },
    { role: 'SUPER_ADMIN' }
  ), false);
  assert.equal(await chatController.canChat(
    { role: 'ADMIN' },
    { role: 'AGENT' }
  ), true);
});
