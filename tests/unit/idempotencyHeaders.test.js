'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const request = require('supertest');
const transferController = require('../../src/controllers/transferController');
const walletController = require('../../src/controllers/walletController');
const WalletFunding = require('../../src/models/WalletFunding');
const Transfer = require('../../src/models/Transfer');
const User = require('../../src/models/User');
const Wallet = require('../../src/models/Wallet');
const errorHandler = require('../../src/middleware/errorHandler');

function createApp(handler, route, actor) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = actor;
    next();
  });
  app.post(route, handler);
  app.use(errorHandler);
  return app;
}

test('requires idempotency keys for transfer, funding and adjustment creation', async () => {
  const cases = [
    {
      handler: transferController({}).createTransfer,
      path: '/transfers',
      route: '/transfers',
      actor: { id: '507f1f77bcf86cd799439011', _id: '507f1f77bcf86cd799439011', role: 'CUSTOMER', name: 'Customer' },
      body: { recipientName: 'Recipient', recipientPhone: '+2201234567', sourceCurrency: 'EUR', sourceAmount: 1, payoutCurrency: 'EUR' }
    },
    {
      handler: walletController({}).createFunding,
      path: '/fundings',
      route: '/fundings',
      actor: { id: '507f1f77bcf86cd799439011', _id: '507f1f77bcf86cd799439011', role: 'SUPER_ADMIN' },
      body: { agentId: '507f1f77bcf86cd799439012', currency: 'EUR', amount: 1 }
    },
    {
      handler: walletController({}).createWalletAdjustment,
      path: '/agents/507f1f77bcf86cd799439012/adjustments',
      route: '/agents/:agentId/adjustments',
      actor: { id: '507f1f77bcf86cd799439011', _id: '507f1f77bcf86cd799439011', role: 'SUPER_ADMIN' },
      body: { currency: 'EUR', amount: 1, direction: 'CREDIT', reason: 'Opening correction' }
    }
  ];

  for (const { handler, path, route, actor, body } of cases) {
    const response = await request(createApp(handler, route, actor)).post(path).send(body);
    assert.equal(response.status, 400);
    assert.match(response.body.error.message, /Idempotency-Key/i);
  }
});

test('funding retries replay the original record even if the agent is no longer active', async t => {
  const agentId = '507f1f77bcf86cd799439012';
  const actorId = '507f1f77bcf86cd799439011';
  const payloadHash = crypto.createHash('sha256')
    .update(JSON.stringify({ agentId, currency: 'EUR', amountMinor: 1250, note: 'Cash desk' }))
    .digest('hex');
  const existing = { id: 'funding-1', idempotencyPayloadHash: payloadHash };
  t.mock.method(WalletFunding, 'findOne', async () => existing);
  t.mock.method(User, 'findOne', async () => assert.fail('A replay must not depend on current agent status'));
  t.mock.method(Wallet, 'exists', async () => assert.fail('A replay must not depend on current wallet lookup'));
  let status;
  let response;

  await walletController({}).createFunding({
    body: { agentId, currency: 'EUR', amount: 12.5, note: 'Cash desk' },
    user: { _id: actorId },
    get: name => name === 'Idempotency-Key' ? 'funding-retry-key' : undefined
  }, {
    status(code) { status = code; return this; },
    json(body) { response = body; return this; }
  }, error => { throw error; });

  assert.equal(status, 200);
  assert.equal(response.data, existing);
  assert.equal(response.replayed, true);
});

test('transfer retries replay before checking current source-agent eligibility', async t => {
  const actorId = '507f1f77bcf86cd799439011';
  const agentId = '507f1f77bcf86cd799439012';
  const payloadHash = crypto.createHash('sha256')
    .update(JSON.stringify({
      senderName: 'Jomma Sender',
      senderPhone: '',
      recipientName: 'Receiver',
      recipientPhone: '+2201234567',
      sourceCurrency: 'EUR',
      sourceAmountMinor: 100,
      payoutCurrency: 'EUR',
      manualRate: null,
      manualPayoutMinor: null,
      pricingOverrideReason: '',
      sourceAgentId: agentId,
      recipientAgentId: '507f1f77bcf86cd799439013'
    }))
    .digest('hex');
  const existing = { id: 'transfer-1', idempotencyPayloadHash: payloadHash };
  t.mock.method(Transfer, 'findOne', async () => existing);
  t.mock.method(User, 'findOne', async () => assert.fail('A replay must not depend on current source-agent status'));
  let status;
  let response;

  await transferController({}).createTransfer({
    body: {
      senderName: 'Jomma Sender',
      recipientName: 'Receiver',
      recipientPhone: '+2201234567',
      sourceCurrency: 'EUR',
      sourceAmount: 1,
      payoutCurrency: 'EUR',
      sourceAgentId: agentId,
      recipientAgentId: '507f1f77bcf86cd799439013'
    },
    user: { id: actorId, _id: actorId, role: 'ADMIN', permissions: ['TRANSFERS_ASSIGN'] },
    get: name => name === 'Idempotency-Key' ? 'transfer-retry-key' : undefined
  }, {
    status(code) { status = code; return this; },
    json(body) { response = body; return this; }
  }, error => { throw error; });

  assert.equal(status, 200);
  assert.equal(response.data, existing);
  assert.equal(response.replayed, true);
});
