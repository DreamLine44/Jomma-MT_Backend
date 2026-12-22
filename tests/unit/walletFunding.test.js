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
const WalletAdjustment = require('../../src/models/WalletAdjustment');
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

test('administrator credit adjustment creates a missing wallet and posts ledger and audit records', async t => {
  mockTransaction(t);
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));

  const wallet = {
    agent: '507f191e810c19729de860eb',
    currency: 'EUR',
    availableMinor: 0,
    reservedMinor: 0,
    paidOutMinor: 0,
    version: 0,
    save: async () => {}
  };
  t.mock.method(Wallet, 'findOne', () => ({
    session: async () => null
  }));
  t.mock.method(Wallet, 'create', async () => [wallet]);
  t.mock.method(WalletAdjustment, 'findOne', () => {
    const query = {
      session: async () => null,
      then: (resolve, reject) => Promise.resolve(null).then(resolve, reject)
    };
    return query;
  });
  t.mock.method(WalletAdjustment, 'create', async () => [{
    id: '507f191e810c19729de860f0',
    reference: 'ADJ-TEST',
    agent: wallet.agent,
    currency: 'EUR',
    amountMinor: 1000000,
    direction: 'CREDIT'
  }]);
  t.mock.method(LedgerEntry, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);

  let response;
  await walletController({}).createWalletAdjustment({
    params: { agentId: wallet.agent },
    body: { currency: 'EUR', amount: 10000, direction: 'CREDIT', reason: 'Reconcile an approved cash deposit' },
    user: { _id: '507f191e810c19729de860ea', id: '507f191e810c19729de860ea', role: 'SUPER_ADMIN' },
    ip: '127.0.0.1',
    get: name => name === 'Idempotency-Key' ? 'wallet-adjustment-test-key' : undefined
  }, {
    status: code => ({
      json: body => { response = { ...body, statusCode: code }; }
    }),
    json: body => { response = body; }
  }, error => { throw error; });

  assert.equal(response.success, true);
  assert.equal(wallet.availableMinor, 1000000);
  assert.equal(wallet.version, 1);
});

test('wallet summary repairs missing currency wallets for every agent', async t => {
  mockTransaction(t);
  const actorId = '507f191e810c19729de860ea';
  const agent = {
    _id: '507f191e810c19729de860eb',
    id: '507f191e810c19729de860eb',
    name: 'Legacy Agent',
    email: 'legacy@example.com',
    phone: '',
    status: 'ACTIVE'
  };
  t.mock.method(User, 'find', () => ({
    select: () => ({
      sort: () => ({
        session: async () => [agent]
      })
    })
  }));
  let walletFindCalls = 0;
  t.mock.method(Wallet, 'find', () => {
    walletFindCalls += 1;
    return {
      session: async () => walletFindCalls === 1 ? [] : [
        'EUR', 'GBP', 'GMD'
      ].map(currency => ({
        agent: agent._id,
        currency,
        availableMinor: 0,
        reservedMinor: 0,
        paidOutMinor: 0
      })),
      sort: () => ({
        session: async () => walletFindCalls === 1
          ? []
          : ['EUR', 'GBP', 'GMD'].flatMap(currency =>
            [agent._id, actorId].map(owner => ({
              agent: owner,
              currency,
              availableMinor: 0,
              reservedMinor: 0,
              paidOutMinor: 0
            })))
      })
    };
  });
  let createDocuments;
  t.mock.method(Wallet, 'create', async (documents, options) => {
    createDocuments = documents;
    assert.equal(options.ordered, true);
    return documents;
  });
  t.mock.method(WalletFunding, 'aggregate', () => ({
    session: async () => []
  }));

  let response;
  await walletController({}).getWalletSummary({
    user: { _id: actorId, id: actorId, name: 'Super Admin', email: 'super@example.com', role: 'SUPER_ADMIN', status: 'ACTIVE' }
  }, {
    json: body => { response = body; }
  }, error => { throw error; });

  assert.equal(response.success, true);
  assert.deepEqual(createDocuments.map(row => row.currency), ['EUR', 'GBP', 'GMD', 'EUR', 'GBP', 'GMD']);
  assert.equal(response.data.length, 2);
  assert.equal(response.data[0].wallets.length, 3);
  assert.equal(response.data[1].wallets.length, 3);
});

test('administrators can adjust their own active account', async t => {
  mockTransaction(t);
  const actorId = '507f191e810c19729de860ea';
  t.mock.method(User, 'updateOne', async (_filter, _update) => ({ modifiedCount: 1 }));
  const wallet = {
    agent: actorId,
    currency: 'EUR',
    availableMinor: 100,
    reservedMinor: 0,
    paidOutMinor: 0,
    version: 0,
    save: async () => {}
  };
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  t.mock.method(WalletAdjustment, 'findOne', () => {
    const query = {
      session: async () => null,
      then: (resolve, reject) => Promise.resolve(null).then(resolve, reject)
    };
    return query;
  });
  t.mock.method(WalletAdjustment, 'create', async () => [{
    id: '507f191e810c19729de860f1',
    reference: 'ADJ-OWN',
    agent: actorId,
    currency: 'EUR',
    amountMinor: 1000,
    direction: 'CREDIT'
  }]);
  t.mock.method(LedgerEntry, 'create', async () => []);
  t.mock.method(AuditLog, 'create', async () => []);

  let response;
  await walletController({}).createWalletAdjustment({
    params: { agentId: actorId },
    body: { currency: 'EUR', amount: 10, direction: 'CREDIT', reason: 'Testing my own wallet adjustment' },
    user: { _id: actorId, id: actorId, role: 'SUPER_ADMIN' },
    ip: '127.0.0.1',
    get: () => 'own-adjustment-key'
  }, {
    status: code => ({ json: body => { response = { ...body, statusCode: code }; } }),
    json: body => { response = body; }
  }, error => { throw error; });

  assert.equal(response.success, true);
  assert.equal(wallet.availableMinor, 1100);
  assert.equal(wallet.version, 1);
});
