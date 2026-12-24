const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Transfer = require('../../src/models/Transfer');
const User = require('../../src/models/User');
const Wallet = require('../../src/models/Wallet');
const LedgerEntry = require('../../src/models/LedgerEntry');
const AuditLog = require('../../src/models/AuditLog');
const Notification = require('../../src/models/Notification');
const paymentController = require('../../src/controllers/paymentController');

function mockTransaction(t) {
  const previousReadyState = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  t.after(() => { mongoose.connection.readyState = previousReadyState; });
  t.mock.method(mongoose, 'startSession', () => ({
    withTransaction: async work => work({}),
    endSession: async () => {}
  }));
}

function invoke(handler, req) {
  return new Promise((resolve, reject) => {
    handler(req, { json: resolve }, reject);
  });
}

test('recording a payout debits the reserved wallet exactly once at customer payout', async t => {
  mockTransaction(t);
  const agentId = new mongoose.Types.ObjectId();
  const transferId = new mongoose.Types.ObjectId();
  const transfer = {
    id: transferId.toString(),
    reference: 'TRF-ACCEPTED-PAYOUT',
    assignedAgent: agentId,
    status: 'PROCESSING',
    payoutAmountMinor: 1250,
    payoutCurrency: 'EUR',
    createdBy: new mongoose.Types.ObjectId(),
    recipientName: 'Recipient Example',
    recipientPhone: '+2201234567',
    fundsCommittedAt: new Date(),
    save: async () => {}
  };
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Transfer, 'findOne', filter => ({
    session: async () => filter.payoutIdempotencyKey ? null : transfer
  }));
  const wallet = { reservedMinor: 1250, paidOutMinor: 0, version: 1, save: async () => {} };
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  t.mock.method(LedgerEntry, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);
  const notificationCreate = t.mock.method(Notification, 'create', async () => []);
  const controller = paymentController({});

  const response = await invoke(controller.recordPayout, {
    params: { transferId: transferId.toString() },
    body: {
      recipientConfirmed: true,
      recipientName: 'Recipient Example',
      recipientPhone: '+2201234567'
    },
    user: { _id: agentId, role: 'AGENT' },
    get: name => name === 'Idempotency-Key' ? 'payout-after-acceptance' : undefined,
    ip: '127.0.0.1'
  });

  assert.equal(response.data.status, 'PAID');
  assert.equal(transfer.status, 'PAID');
  assert.equal(transfer.recipientConfirmed, true);
  assert.equal(wallet.reservedMinor, 0);
  assert.equal(wallet.paidOutMinor, 1250);
  assert.equal(wallet.version, 2);
  assert.equal(notificationCreate.mock.calls[0].arguments[0][0].user.toString(), transfer.createdBy.toString());
});

test('recording payout for a legacy processing transfer consumes its existing reservation', async t => {
  mockTransaction(t);
  const agentId = new mongoose.Types.ObjectId();
  const transferId = new mongoose.Types.ObjectId();
  const transfer = {
    id: transferId.toString(),
    reference: 'TRF-LEGACY-PAYOUT',
    assignedAgent: agentId,
    status: 'PROCESSING',
    payoutAmountMinor: 1250,
    payoutCurrency: 'EUR',
    recipientName: 'Recipient Example',
    recipientPhone: '+2201234567',
    save: async () => {}
  };
  const wallet = { reservedMinor: 1250, paidOutMinor: 0, version: 1, save: async () => {} };
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Transfer, 'findOne', filter => ({
    session: async () => filter.payoutIdempotencyKey ? null : transfer
  }));
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  const ledgerCreate = t.mock.method(LedgerEntry, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);
  const controller = paymentController({});

  const response = await invoke(controller.recordPayout, {
    params: { transferId: transferId.toString() },
    body: {
      recipientConfirmed: true,
      recipientName: 'Recipient Example',
      recipientPhone: '+2201234567'
    },
    user: { _id: agentId, role: 'AGENT' },
    get: name => name === 'Idempotency-Key' ? 'legacy-payout' : undefined,
    ip: '127.0.0.1'
  });

  assert.equal(response.data.status, 'PAID');
  assert.equal(wallet.reservedMinor, 0);
  assert.equal(wallet.paidOutMinor, 1250);
  assert.equal(wallet.version, 2);
  assert.equal(ledgerCreate.mock.calls.length, 1);
});

