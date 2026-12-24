'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const BusinessSettings = require('../../src/models/BusinessSettings');
const controller = require('../../src/controllers/businessSettingsController');

test('validates required name, optional contact fields and normalized settings', () => {
  assert.deepEqual(controller.validateSettings({
    businessName: '  Jomma Transfers  ',
    businessAddress: '  12 Main Street  ',
    businessPhone: ' +220 123 4567 '
  }), {
    businessName: 'Jomma Transfers',
    businessAddress: '12 Main Street',
    businessPhone: '+220 123 4567',
    agentAgentChatEnabled: false
  });
  assert.deepEqual(controller.validateSettings({
    businessName: 'Jomma',
    businessAddress: '',
    businessPhone: ''
  }), { businessName: 'Jomma', businessAddress: '', businessPhone: '', agentAgentChatEnabled: false });
  assert.equal(controller.validateSettings({
    businessName: 'Jomma',
    businessAddress: '',
    businessPhone: ''
  }, true).agentAgentChatEnabled, true);
});

test('rejects invalid business profile values instead of silently ignoring them', () => {
  for (const body of [
    { businessName: ' ', businessAddress: '', businessPhone: '' },
    { businessName: 'J'.repeat(121), businessAddress: '', businessPhone: '' },
    { businessName: 'Jomma', businessAddress: 'A'.repeat(301), businessPhone: '' },
    { businessName: 'Jomma', businessAddress: '', businessPhone: 'call me' },
    { businessName: 'Jomma', businessAddress: '', businessPhone: '', unknown: true },
    { businessName: 'Jomma', businessAddress: '' }
  ]) {
    assert.throws(() => controller.validateSettings(body));
  }
});

test('uses a stable singleton key for the business profile document', () => {
  assert.equal(BusinessSettings.schema.path('_id').instance, 'String');
  assert.equal(BusinessSettings.schema.path('_id').defaultValue, 'business-profile');
});

test('uses environment branding until the profile is first saved', () => {
  assert.deepEqual(controller.publicSettings(null, {
    businessName: 'Configured Business',
    businessAddress: 'Configured Address',
    businessPhone: '+220 0000000'
  }), {
    businessName: 'Configured Business',
    businessAddress: 'Configured Address',
    businessPhone: '+220 0000000',
    agentAgentChatEnabled: false,
    updatedAt: null
  });
});
