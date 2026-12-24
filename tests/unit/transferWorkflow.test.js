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

function invokeCreate(handler, req) {
  let statusCode;
  return new Promise((resolve, reject) => {
    handler(req, {
      status(code) { statusCode = code; return this; },
      json(body) { resolve({ statusCode, body }); }
    }, reject);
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

test('payout-agent options are limited to active agents and authorized administrators', async t => {
  const rows = [{ _id: agentId, name: 'Active Agent', email: 'agent@example.com', role: 'AGENT', status: 'ACTIVE' }];
  const query = {
    select(fields) { assert.equal(fields, '_id role status name email'); return this; },
    sort(sort) { assert.deepEqual(sort, { name: 1, _id: 1 }); return this; },
    lean: async () => rows
  };
  t.mock.method(User, 'find', filter => {
    assert.deepEqual(filter, { role: 'AGENT', status: 'ACTIVE' });
    return query;
  });
  const controller = transferController({});
  const response = await invoke(controller.listTransferAgents, {
    user: { role: 'ADMIN', permissions: ['TRANSFERS_CREATE'] }
  });

  assert.equal(response.data, rows);
  await assert.rejects(invoke(controller.listTransferAgents, {
    user: { role: 'ADMIN', permissions: [] }
  }), { code: 'PERMISSION_DENIED' });
});

test('administrator transfer creation requires a payout agent', async () => {
  const controller = transferController({});

  await assert.rejects(invoke(controller.createTransfer, {
    body: {
      senderName: 'Admin Sender',
      recipientName: 'Recipient Example',
      recipientPhone: '+2201234567',
      sourceCurrency: 'EUR',
      sourceAmount: 10,
      payoutCurrency: 'EUR'
    },
    user: { role: 'ADMIN', _id: adminId, permissions: ['TRANSFERS_ASSIGN'] },
    get: () => 'admin-transfer-without-agent'
  }), /Select an active payout agent/i);
});

test('administrator transfer creation reserves funds but still requires administrator approval', async t => {
  mockTransaction(t);
  const wallet = { availableMinor: 5000, reservedMinor: 0, version: 0, save: async () => {} };
  const agent = { _id: agentId };
  const createdTransfer = { id: transferId.toString(), status: 'PENDING_APPROVAL' };
  const query = { session: async () => agent };
  const priorQuery = {
    session: async () => null,
    then(resolve, reject) { return Promise.resolve(null).then(resolve, reject); }
  };
  t.mock.method(Transfer, 'findOne', () => priorQuery);
  t.mock.method(Transfer, 'create', async documents => {
    assert.equal(documents[0].status, 'PENDING_APPROVAL');
    assert.equal(String(documents[0].assignedAgent), agentId.toString());
    createdTransfer.reference = documents[0].reference;
    return [createdTransfer];
  });
  t.mock.method(User, 'findOne', () => query);
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  t.mock.method(LedgerEntry, 'create', async () => []);
  let notification;
  t.mock.method(Notification, 'create', async rows => { notification = rows[0]; });
  t.mock.method(AuditLog, 'create', async () => []);
  const controller = transferController({});

  const response = await invokeCreate(controller.createTransfer, {
    body: {
      senderName: 'Admin Sender',
      recipientName: 'Recipient Example',
      recipientPhone: '+2201234567',
      sourceCurrency: 'EUR',
      sourceAmount: 10,
      payoutCurrency: 'EUR',
      recipientAgentId: agentId.toString()
    },
    user: { role: 'ADMIN', _id: adminId, permissions: ['TRANSFERS_ASSIGN'] },
    get: name => name === 'Idempotency-Key' ? 'admin-transfer-with-agent' : undefined,
    ip: '127.0.0.1'
  });

  assert.equal(response.statusCode, 201);
  assert.equal(response.body.data, createdTransfer);
  assert.equal(wallet.availableMinor, 4000);
  assert.equal(wallet.reservedMinor, 1000);
  assert.equal(notification.title, 'Transfer assigned');
  assert.match(notification.message, /awaits administrator approval/i);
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

test('admin approval makes an assigned pending transfer available for agent confirmation', async t => {
  mockTransaction(t);
  const transfer = makeTransfer({ assignedAgent: agentId });
  const wallet = { reservedMinor: 1000 };
  t.mock.method(Transfer, 'findOne', mockTransferQuery(transfer));
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  t.mock.method(Notification, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);
  const controller = transferController({});

  const response = await invoke(controller.approveTransfer, {
    params: { id: transferId },
    user: { _id: adminId, role: 'ADMIN' },
    ip: '127.0.0.1'
  });

  assert.equal(response.data.status, 'ASSIGNED');
  assert.ok(transfer.approvedAt instanceof Date);
  assert.equal(String(transfer.approvedBy), adminId.toString());
});

test('assignment reserves agent funds while the transfer still awaits administrator approval', async t => {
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
  let notification;
  t.mock.method(Notification, 'create', async rows => { notification = rows[0]; });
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
  assert.equal(notification.title, 'Transfer assigned');
  assert.match(notification.message, /awaits administrator approval/i);
});

test('reconfirming the same agent keeps a pending transfer awaiting administrator approval', async t => {
  mockTransaction(t);
  const transfer = makeTransfer({ assignedAgent: agentId });
  const wallet = { reservedMinor: 1000 };
  const query = { session: async () => ({ _id: agentId }) };
  t.mock.method(Transfer, 'findById', mockTransferQuery(transfer, 'findById'));
  t.mock.method(User, 'findOne', () => query);
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  let notification;
  t.mock.method(Notification, 'create', async rows => { notification = rows[0]; });
  t.mock.method(AuditLog, 'create', async () => []);
  const controller = transferController({});

  const response = await invoke(controller.assignTransfer, {
    params: { id: transferId },
    body: { agentId: agentId.toString() },
    user: { _id: adminId, role: 'ADMIN' },
    ip: '127.0.0.1'
  });

  assert.equal(response.data.status, 'PENDING_APPROVAL');
  assert.equal(notification.title, 'Transfer assigned');
  assert.match(notification.message, /awaits administrator approval/i);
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

test('agent cannot accept an assigned transfer before administrator approval', async t => {
  mockTransaction(t);
  const transfer = makeTransfer({ status: 'PENDING_APPROVAL', assignedAgent: agentId });
  t.mock.method(Transfer, 'findOne', filter => {
    assert.deepEqual(filter, {
      _id: transferId,
      assignedAgent: agentId,
      status: { $in: ['ASSIGNED', 'PROCESSING'] }
    });
    return { session: async () => null };
  });
  const accountLock = t.mock.method(User, 'updateOne', () => assert.fail('An unapproved transfer must not lock or change the agent account.'));
  const controller = transferController({});

  await assert.rejects(invoke(controller.acceptTransfer, {
    params: { id: transferId },
    user: { _id: agentId, role: 'AGENT' },
    ip: '127.0.0.1'
  }), { statusCode: 409 });

  assert.equal(transfer.status, 'PENDING_APPROVAL');
  assert.equal(accountLock.mock.calls.length, 0);
});

test('agent confirmation moves an assigned transfer into processing', async t => {
  mockTransaction(t);
  const transfer = makeTransfer({ status: 'ASSIGNED', assignedAgent: agentId });
  const wallet = { availableMinor: 4000, reservedMinor: 1000, paidOutMinor: 0, version: 1, save: async () => {} };
  const query = { session: async () => transfer };
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Transfer, 'findOne', () => query);
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  const ledgerCreate = t.mock.method(LedgerEntry, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);
  const controller = transferController({});

  const response = await invoke(controller.acceptTransfer, {
    params: { id: transferId },
    user: { _id: agentId, role: 'AGENT' },
    ip: '127.0.0.1'
  });

  assert.equal(response.data.status, 'PROCESSING');
  assert.equal(transfer.status, 'PROCESSING');
  assert.ok(transfer.fundsCommittedAt instanceof Date);
  assert.equal(wallet.reservedMinor, 1000);
  assert.equal(wallet.paidOutMinor, 0);
  assert.equal(wallet.availableMinor, 4000);
  assert.equal(wallet.version, 1);
  assert.equal(ledgerCreate.mock.calls.length, 0);
});

test('retrying agent confirmation returns the committed transfer without debiting again', async t => {
  mockTransaction(t);
  const transfer = makeTransfer({
    status: 'PROCESSING',
    assignedAgent: agentId,
    fundsCommittedAt: new Date()
  });
  t.mock.method(Transfer, 'findOne', mockTransferQuery(transfer));
  t.mock.method(User, 'updateOne', async () => assert.fail('A committed confirmation retry must not change the agent account.'));
  t.mock.method(Wallet, 'findOne', () => assert.fail('A committed confirmation retry must not change the wallet.'));
  t.mock.method(LedgerEntry, 'create', () => assert.fail('A committed confirmation retry must not write ledger entries.'));
  const controller = transferController({});

  const response = await invoke(controller.acceptTransfer, {
    params: { id: transferId },
    user: { _id: agentId, role: 'AGENT' },
    ip: '127.0.0.1'
  });

  assert.equal(response.data, transfer);
  assert.equal(transfer.status, 'PROCESSING');
});

test('reassigning the same agent repairs a legacy approved transfer for agent confirmation', async t => {
  mockTransaction(t);
  const transfer = makeTransfer({ status: 'APPROVED', assignedAgent: agentId });
  const wallet = { reservedMinor: 1000 };
  const query = { session: async () => ({ _id: agentId }) };
  t.mock.method(Transfer, 'findById', mockTransferQuery(transfer, 'findById'));
  t.mock.method(User, 'findOne', () => query);
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  t.mock.method(Notification, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);
  t.mock.method(LedgerEntry, 'create', () => assert.fail('Repairing an existing reservation must not post another reservation.'));

  const response = await invoke(transferController({}).assignTransfer, {
    params: { id: transferId },
    body: { agentId: agentId.toString() },
    user: { _id: adminId, role: 'ADMIN' },
    ip: '127.0.0.1'
  });

  assert.equal(response.data.status, 'ASSIGNED');
  assert.ok(transfer.assignedAt instanceof Date);
});

test('reassignment releases the previous agent reservation before reserving the new agent', async t => {
  mockTransaction(t);
  const nextAgentId = new mongoose.Types.ObjectId();
  const transfer = makeTransfer({ status: 'ASSIGNED', assignedAgent: agentId });
  const oldWallet = { availableMinor: 0, reservedMinor: 1000, version: 0, save: async () => {} };
  const nextWallet = { availableMinor: 3000, reservedMinor: 0, version: 0, save: async () => {} };
  const agentQuery = { session: async () => ({ _id: nextAgentId }) };
  const walletQueries = [
    { session: async () => oldWallet },
    { session: async () => nextWallet }
  ];
  t.mock.method(Transfer, 'findById', mockTransferQuery(transfer, 'findById'));
  t.mock.method(User, 'findOne', () => agentQuery);
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Wallet, 'findOne', () => walletQueries.shift());
  const ledgerCreate = t.mock.method(LedgerEntry, 'create', async () => []);
  t.mock.method(Notification, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);
  const controller = transferController({});

  const response = await invoke(controller.assignTransfer, {
    params: { id: transferId },
    body: { agentId: nextAgentId.toString() },
    user: { _id: adminId, role: 'ADMIN' },
    ip: '127.0.0.1'
  });

  assert.equal(response.data.status, 'ASSIGNED');
  assert.equal(String(transfer.assignedAgent), nextAgentId.toString());
  assert.deepEqual(oldWallet, { availableMinor: 1000, reservedMinor: 0, version: 1, save: oldWallet.save });
  assert.deepEqual(nextWallet, { availableMinor: 2000, reservedMinor: 1000, version: 1, save: nextWallet.save });
  assert.equal(ledgerCreate.mock.calls.length, 2);
});

test('processing transfers cannot be reassigned', async t => {
  mockTransaction(t);
  const transfer = makeTransfer({ status: 'PROCESSING', assignedAgent: agentId });
  t.mock.method(Transfer, 'findById', mockTransferQuery(transfer, 'findById'));
  t.mock.method(User, 'findOne', () => assert.fail('Processing transfers must not query a replacement agent.'));

  await assert.rejects(invoke(transferController({}).assignTransfer, {
    params: { id: transferId },
    body: { agentId: agentId.toString() },
    user: { _id: adminId, role: 'ADMIN' },
    ip: '127.0.0.1'
  }), { statusCode: 409 });

  assert.equal(transfer.status, 'PROCESSING');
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

test('cancelling an assigned transfer releases its wallet reservation', async t => {
  mockTransaction(t);
  const transfer = makeTransfer({ status: 'ASSIGNED', assignedAgent: agentId });
  const wallet = { availableMinor: 4000, reservedMinor: 1000, version: 1, save: async () => {} };
  t.mock.method(Transfer, 'findById', mockTransferQuery(transfer, 'findById'));
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  const ledgerCreate = t.mock.method(LedgerEntry, 'create', async () => []);
  t.mock.method(Notification, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);
  const controller = transferController({});

  const response = await invoke(controller.cancelTransfer, {
    params: { id: transferId },
    body: { reason: 'Cancelled after review' },
    user: { _id: adminId, role: 'ADMIN' },
    ip: '127.0.0.1'
  });

  assert.equal(response.message, 'Transfer cancelled; any wallet reservation was released.');
  assert.equal(transfer.status, 'CANCELLED');
  assert.equal(wallet.availableMinor, 5000);
  assert.equal(wallet.reservedMinor, 0);
  assert.equal(wallet.version, 2);
  assert.equal(ledgerCreate.mock.calls.length, 1);
});
