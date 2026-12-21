'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../../src/models/User');
const Wallet = require('../../src/models/Wallet');
const WalletFunding = require('../../src/models/WalletFunding');
const LedgerEntry = require('../../src/models/LedgerEntry');
const AuditLog = require('../../src/models/AuditLog');
const Notification = require('../../src/models/Notification');
const walletController = require('../../src/controllers/walletController');

function mockTransaction(t) {
  const previousReadyState = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  t.after(() => { mongoose.connection.readyState = previousReadyState; });
  t.mock.method(mongoose, 'startSession', async () => ({
    withTransaction: async work => work({}),
    endSession: async () => {}
  }));
}

test('agent confirms funding atomically and credits the wallet', async t => {
  mockTransaction(t);
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));

  const funding = {
    _id: '507f191e810c19729de860ea',
    reference: 'FND-CONFIRM-1',
    agent: '507f191e810c19729de860eb',
    createdBy: '507f191e810c19729de860ec',
    currency: 'EUR',
    amountMinor: 50000,
    status: 'PENDING_CONFIRMATION',
    save: async () => {}
  };
  t.mock.method(WalletFunding, 'findOne', () => ({
    session: async () => funding
  }));

  const wallet = {
    agent: funding.agent,
    currency: 'EUR',
    availableMinor: 10000,
    reservedMinor: 2000,
    paidOutMinor: 0,
    version: 3,
    save: async () => {}
  };
  t.mock.method(Wallet, 'findOne', () => ({
    session: async () => wallet
  }));
  t.mock.method(LedgerEntry, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);
  t.mock.method(Notification, 'create', async () => []);

  let response;
  await walletController({}).confirmFunding({
    params: { id: funding._id },
    user: { _id: funding.agent, id: funding.agent, role: 'AGENT' },
    ip: '127.0.0.1'
  }, {
    json: body => { response = body; }
  }, error => { throw error; });

  assert.equal(response.success, true);
  assert.equal(response.data.status, 'CONFIRMED');
  assert.equal(wallet.availableMinor, 60000);
  assert.equal(wallet.version, 4);
  assert.equal(funding.confirmedBy, funding.agent);
});

test('agent confirmation creates a missing wallet instead of returning a generic server error', async t => {
  mockTransaction(t);
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));

  const funding = {
    _id: '507f191e810c19729de860ed',
    reference: 'FND-CONFIRM-2',
    agent: '507f191e810c19729de860eb',
    createdBy: '507f191e810c19729de860ec',
    currency: 'GMD',
    amountMinor: 25000,
    status: 'PENDING_CONFIRMATION',
    save: async () => {}
  };
  t.mock.method(WalletFunding, 'findOne', () => ({
    session: async () => funding
  }));
  t.mock.method(Wallet, 'findOne', () => ({
    session: async () => null
  }));
  const wallet = {
    agent: funding.agent,
    currency: 'GMD',
    availableMinor: 0,
    reservedMinor: 0,
    paidOutMinor: 0,
    version: 1,
    save: async () => {}
  };
  t.mock.method(Wallet, 'create', async () => [wallet]);
  t.mock.method(LedgerEntry, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);
  t.mock.method(Notification, 'create', async () => []);

  let response;
  await walletController({}).confirmFunding({
    params: { id: funding._id },
    user: { _id: funding.agent, id: funding.agent, role: 'AGENT' },
    ip: '127.0.0.1'
  }, {
    json: body => { response = body; }
  }, error => { throw error; });

  assert.equal(response.success, true);
  assert.equal(response.data.status, 'CONFIRMED');
  assert.equal(wallet.availableMinor, 25000);
});
