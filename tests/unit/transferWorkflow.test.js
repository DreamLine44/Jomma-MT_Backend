const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Transfer = require('../../src/models/Transfer');
const User = require('../../src/models/User');
const Wallet = require('../../src/models/Wallet');
const Notification = require('../../src/models/Notification');
const AuditLog = require('../../src/models/AuditLog');
const LedgerEntry = require('../../src/models/LedgerEntry');
const transferController = require('../../src/controllers/transferController');

const adminId = new mongoose.Types.ObjectId();
const agentId = new mongoose.Types.ObjectId();
const transferId = new mongoose.Types.ObjectId();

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

function mockTransferQuery(transfer, method = 'findOne') {
  const query = { session: async () => transfer };
  return method === 'findById'
    ? id => id.toString() === transferId.toString() ? query : { session: async () => null }
    : () => query;
}

function makeTransfer(overrides = {}) {
  return {
    _id: transferId,
    id: transferId.toString(),
    reference: 'TRF-TEST-1',
    status: 'PENDING_APPROVAL',
    assignedAgent: null,
    payoutCurrency: 'GMD',
    payoutAmountMinor: 1000,
    save: async () => {},
    ...overrides
  };
}

test('empty transfer submissions are rejected by backend validation', async () => {
  const controller = transferController({});

  await assert.rejects(invoke(controller.createTransfer, {
    body: {},
    user: { role: 'ADMIN', _id: adminId },
    get: () => 'test-idempotency-key'
  }), /senderName is required/i);
});

test('admin approval is rejected until a payout agent is assigned', async t => {
  mockTransaction(t);
  const transfer = makeTransfer();
  t.mock.method(Transfer, 'findOne', mockTransferQuery(transfer));
  const updateOne = t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  const controller = transferController({});

  await assert.rejects(invoke(controller.approveTransfer, {
    params: { id: transferId },
    user: { _id: adminId, role: 'ADMIN' },
    ip: '127.0.0.1'
  }), { code: 'TRANSFER_AGENT_REQUIRED' });

  assert.equal(updateOne.mock.calls.length, 0);
  assert.equal(transfer.status, 'PENDING_APPROVAL');
});

test('assignment reserves agent funds while keeping transfer pending admin approval', async t => {
  mockTransaction(t);
  const transfer = makeTransfer();
  const wallet = {
    availableMinor: 5000,
    reservedMinor: 0,
    version: 0,
    save: async () => {}
  };
  const query = { session: async () => ({ _id: agentId }) };
  t.mock.method(Transfer, 'findById', mockTransferQuery(transfer, 'findById'));
  t.mock.method(User, 'findOne', () => query);
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  t.mock.method(LedgerEntry, 'create', async () => []);
  t.mock.method(Notification, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);
  const controller = transferController({});

  const response = await invoke(controller.assignTransfer, {
    params: { id: transferId },
    body: { agentId: agentId.toString() },
    user: { _id: adminId, role: 'ADMIN' },
    ip: '127.0.0.1'
  });

  assert.equal(response.data.status, 'PENDING_APPROVAL');
  assert.equal(String(transfer.assignedAgent), agentId.toString());
  assert.equal(wallet.availableMinor, 4000);
  assert.equal(wallet.reservedMinor, 1000);
  assert.equal(wallet.version, 1);
});

test('agent assignment rejects insufficient available balance without changing transfer or wallet', async t => {
  mockTransaction(t);
  const transfer = makeTransfer();
  const wallet = { availableMinor: 999, reservedMinor: 0, version: 0, save: async () => {} };
  const query = { session: async () => ({ _id: agentId }) };
  t.mock.method(Transfer, 'findById', mockTransferQuery(transfer, 'findById'));
  t.mock.method(User, 'findOne', () => query);
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  const ledgerCreate = t.mock.method(LedgerEntry, 'create', async () => []);
  const controller = transferController({});

  await assert.rejects(invoke(controller.assignTransfer, {
    params: { id: transferId },
    body: { agentId: agentId.toString() },
    user: { _id: adminId, role: 'ADMIN' },
    ip: '127.0.0.1'
  }), { code: 'INSUFFICIENT_FUNDS' });

  assert.equal(transfer.status, 'PENDING_APPROVAL');
  assert.equal(transfer.assignedAgent, null);
  assert.equal(wallet.availableMinor, 999);
  assert.equal(wallet.reservedMinor, 0);
  assert.equal(ledgerCreate.mock.calls.length, 0);
});

test('agent cannot accept an assigned transfer without its full wallet reservation', async t => {
  mockTransaction(t);
  const transfer = makeTransfer({ status: 'ASSIGNED', assignedAgent: agentId });
  const query = { session: async () => transfer };
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Transfer, 'findOne', () => query);
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => ({ reservedMinor: 999 }) }));
  const controller = transferController({});

  await assert.rejects(invoke(controller.acceptTransfer, {
    params: { id: transferId },
    user: { _id: agentId, role: 'AGENT' },
    ip: '127.0.0.1'
  }), { code: 'INSUFFICIENT_FUNDS' });

  assert.equal(transfer.status, 'ASSIGNED');
});

test('rejecting a pending assigned transfer releases its agent wallet reservation', async t => {
  mockTransaction(t);
  const transfer = makeTransfer({ assignedAgent: agentId });
  const wallet = {
    availableMinor: 4000,
    reservedMinor: 1000,
    version: 1,
    save: async () => {}
  };
  t.mock.method(Transfer, 'findOne', mockTransferQuery(transfer));
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  const ledgerCreate = t.mock.method(LedgerEntry, 'create', async () => []);
  t.mock.method(Notification, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);
  const controller = transferController({});

  const response = await invoke(controller.rejectTransfer, {
    params: { id: transferId },
    body: { reason: 'Rejected after review' },
    user: { _id: adminId, role: 'ADMIN' },
    ip: '127.0.0.1'
  });

  assert.equal(response.data.status, 'REJECTED');
  assert.equal(wallet.availableMinor, 5000);
  assert.equal(wallet.reservedMinor, 0);
  assert.equal(wallet.version, 2);
  assert.equal(ledgerCreate.mock.calls.length, 1);
});
