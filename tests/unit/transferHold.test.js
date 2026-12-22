'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Transfer = require('../../src/models/Transfer');
const User = require('../../src/models/User');
const Notification = require('../../src/models/Notification');
const AuditLog = require('../../src/models/AuditLog');
const Wallet = require('../../src/models/Wallet');
const LedgerEntry = require('../../src/models/LedgerEntry');
const transferController = require('../../src/controllers/transferController');

function mockTransaction(t) {
  const previousReadyState = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  t.after(() => { mongoose.connection.readyState = previousReadyState; });
  t.mock.method(mongoose, 'startSession', () => ({
    withTransaction: async work => work(),
    endSession: async () => {}
  }));
}

async function call(handler, request) {
  let response;
  let failure;
  await handler(request, { json: body => { response = body; } }, error => { failure = error; });
  if (failure) throw failure;
  return response;
}

test('holding and releasing a processing transfer restores its original state', async t => {
  mockTransaction(t);
  const record = {
    id: '507f191e810c19729de860ea',
    status: 'PROCESSING',
    assignedAgent: '507f191e810c19729de860eb',
    save: async () => {}
  };
  t.mock.method(Transfer, 'findOne', () => ({ session: async () => record }));
  t.mock.method(Notification, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);
  const controller = transferController({});
  const request = {
    params: { id: record.id },
    body: { reason: 'Pause while checking details' },
    user: { _id: '507f191e810c19729de860ec', id: '507f191e810c19729de860ec', role: 'SUPER_ADMIN' }
  };

  await call(controller.holdTransfer, request);
  assert.equal(record.status, 'ON_HOLD');
  assert.equal(record.statusBeforeHold, 'PROCESSING');

  request.body.reason = 'Checks completed and ready';
  await call(controller.releaseTransferHold, request);
  assert.equal(record.status, 'PROCESSING');
  assert.equal(record.statusBeforeHold, undefined);
  assert.equal(record.holdReason, undefined);
});

test('a processing transfer cannot be cancelled while it is on hold', async t => {
  mockTransaction(t);
  const record = {
    id: '507f191e810c19729de860ea',
    status: 'ON_HOLD',
    statusBeforeHold: 'PROCESSING',
    assignedAgent: '507f191e810c19729de860eb',
    payoutCurrency: 'EUR',
    payoutAmountMinor: 10000,
    reference: 'TRF-PROCESSING',
    sender: '507f191e810c19729de860ed',
    sourceAgent: null,
    createdBy: '507f191e810c19729de860ee',
    save: async () => {}
  };
  t.mock.method(Transfer, 'findById', () => ({ session: async () => record }));
  t.mock.method(User, 'updateOne', async () => assert.fail('Processing transfer must not release funds'));

  let failure;
  await transferController({}).cancelTransfer({
    params: { id: record.id },
    body: { reason: 'Cancel processed transfer' },
    user: { _id: '507f191e810c19729de860ec', id: '507f191e810c19729de860ec', role: 'SUPER_ADMIN' }
  }, { json: () => assert.fail('Processing transfer must not be cancelled') }, error => { failure = error; });

  assert.equal(failure.statusCode, 409);
  assert.match(failure.message, /cannot be cancelled after processing/i);
});

test('legacy held assigned transfers cannot be cancelled before release', async t => {
  mockTransaction(t);
  const record = {
    id: '507f191e810c19729de860ea',
    status: 'ON_HOLD',
    assignedAgent: '507f191e810c19729de860eb',
    payoutCurrency: 'EUR',
    payoutAmountMinor: 5000,
    reference: 'TRF-LEGACY-HOLD',
    sender: null,
    sourceAgent: null,
    createdBy: '507f191e810c19729de860ee',
    save: async () => {}
  };
  t.mock.method(Transfer, 'findById', () => ({ session: async () => record }));
  t.mock.method(User, 'updateOne', async () => assert.fail('Legacy held transfer must not release funds'));

  let failure;
  await transferController({}).cancelTransfer({
    params: { id: record.id },
    body: { reason: 'Cancel legacy held transfer' },
    user: { _id: '507f191e810c19729de860ec', id: '507f191e810c19729de860ec', role: 'SUPER_ADMIN' }
  }, { json: () => assert.fail('Legacy held transfer must not be cancelled') }, error => { failure = error; });

  assert.equal(failure.statusCode, 409);
});

test('releasing a legacy hold with an assigned agent requires agent confirmation', async t => {
  mockTransaction(t);
  const record = {
    id: '507f1f77bcf86cd799439011',
    status: 'ON_HOLD',
    assignedAgent: '507f1f77bcf86cd799439012',
    save: async () => {}
  };
  t.mock.method(Transfer, 'findOne', () => ({ session: async () => record }));
  t.mock.method(Notification, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);

  await call(transferController({}).releaseTransferHold, {
    params: { id: record.id },
    body: { reason: 'Resume legacy assignment' },
    user: { _id: '507f1f77bcf86cd799439013', role: 'SUPER_ADMIN' }
  });

  assert.equal(record.status, 'ASSIGNED');
});
