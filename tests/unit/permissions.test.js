const test = require('node:test');
const assert = require('node:assert/strict');
const { requiredPermission } = require('../../src/utils/permissions');

function route(method, baseUrl, path) { return { method, baseUrl, path }; }

test('maps Admin transfer permissions to the correct actions', () => {
  assert.equal(requiredPermission(route('POST', '/api/v1/transfers', '/')), 'TRANSFERS_CREATE');
  assert.equal(requiredPermission(route('POST', '/api/v1/transfers', '/abc/approve')), 'TRANSFERS_APPROVE');
  assert.equal(requiredPermission(route('POST', '/api/v1/transfers', '/abc/reject')), 'TRANSFERS_APPROVE');
  assert.equal(requiredPermission(route('POST', '/api/v1/transfers', '/abc/assign')), 'TRANSFERS_ASSIGN');
  assert.equal(requiredPermission(route('POST', '/api/v1/transfers', '/abc/cancel')), 'TRANSFERS_CANCEL');
  assert.equal(requiredPermission(route('GET', '/api/v1/transfers', '/')), 'TRANSFERS_READ');
  assert.equal(requiredPermission(route('GET', '/api/v1/transfers', '/archive')), 'TRANSFERS_READ');
  assert.equal(requiredPermission(route('PATCH', '/api/v1/transfers', '/abc/archive')), 'TRANSFERS_READ');
  assert.equal(requiredPermission(route('PATCH', '/api/v1/transfers', '/abc/important')), 'TRANSFERS_READ');
});

test('maps Admin wallet, user, ledger, payment, rate and audit permissions', () => {
  assert.equal(requiredPermission(route('POST', '/api/v1/wallets', '/fundings')), 'WALLETS_FUND');
  assert.equal(requiredPermission(route('POST', '/api/v1/wallets', '/agents/abc/adjustments')), 'WALLETS_ADJUST');
  assert.equal(requiredPermission(route('GET', '/api/v1/wallets', '/agents/abc/adjustments')), 'WALLETS_READ');
  assert.equal(requiredPermission(route('GET', '/api/v1/users', '/')), 'USERS_READ');
  assert.equal(requiredPermission(route('PATCH', '/api/v1/users', '/abc/status')), 'USERS_WRITE');
  assert.equal(requiredPermission(route('GET', '/api/v1/ledger', '/')), 'LEDGER_READ');
  assert.equal(requiredPermission(route('GET', '/api/v1/payments', '/')), 'TRANSFERS_READ');
  assert.equal(requiredPermission(route('GET', '/api/v1/rates', '/')), 'RATES_READ');
  assert.equal(requiredPermission(route('POST', '/api/v1/rates', '/')), 'RATES_WRITE');
  assert.equal(requiredPermission(route('GET', '/api/v1/business-settings', '/')), 'BUSINESS_SETTINGS_WRITE');
  assert.equal(requiredPermission(route('PUT', '/api/v1/business-settings', '/')), 'BUSINESS_SETTINGS_WRITE');
  assert.equal(requiredPermission(route('GET', '/api/v1/audit-logs', '/')), 'AUDIT_READ');
});
