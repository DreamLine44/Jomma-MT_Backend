'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Transfer = require('../../src/models/Transfer');
const User = require('../../src/models/User');
const AuditLog = require('../../src/models/AuditLog');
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
    assignedAgent: '507f191e810c19729de860eb'
  };
  t.mock.method(Transfer, 'findById', () => ({ session: async () => record }));
  t.mock.method(User, 'updateOne', async () => assert.fail('Cancellation must not release a processing transfer reservation'));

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
    assignedAgent: '507f191e810c19729de860eb'
  };
  t.mock.method(Transfer, 'findById', () => ({ session: async () => record }));
  t.mock.method(User, 'updateOne', async () => assert.fail('Legacy held transfers must not release funds during cancellation'));

  let failure;
  await transferController({}).cancelTransfer({
    params: { id: record.id },
    body: { reason: 'Cancel legacy held transfer' },
    user: { _id: '507f191e810c19729de860ec', id: '507f191e810c19729de860ec', role: 'SUPER_ADMIN' }
  }, { json: () => assert.fail('Legacy held transfer must not be cancelled') }, error => { failure = error; });

  assert.equal(failure.statusCode, 409);
});
