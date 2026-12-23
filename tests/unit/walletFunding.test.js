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
const realtimeIntegration = require('../../src/services/realtimeIntegration');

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
  const realtimeEvent = t.mock.method(realtimeIntegration, 'emitActivity', () => {});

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
  assert.deepEqual(realtimeEvent.mock.calls[0].arguments[0].keys, [
    'fundings', 'pendingFundingCount', 'wallets', 'summary', 'ledger', 'audit', 'notifications'
  ]);
});

test('agent funding confirmation rejects an exhausted wallet version without applying the funding', async t => {
  mockTransaction(t);
  const funding = {
    _id: '507f191e810c19729de860ea',
    reference: 'FND-VERSION-LIMIT',
    agent: '507f191e810c19729de860eb',
    createdBy: '507f191e810c19729de860ec',
    currency: 'EUR',
    amountMinor: 500,
    status: 'PENDING_CONFIRMATION',
    save: async () => assert.fail('Funding must remain pending when wallet versioning is exhausted.')
  };
  const wallet = {
    availableMinor: 1000,
    reservedMinor: 0,
    version: Number.MAX_SAFE_INTEGER,
    save: async () => assert.fail('An exhausted wallet version must not be saved.')
  };
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(WalletFunding, 'findOne', () => ({ session: async () => funding }));
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  t.mock.method(LedgerEntry, 'create', () => assert.fail('No ledger entry should be posted.'));

  await assert.rejects(walletController({}).confirmFunding({
    params: { id: funding._id },
    user: { _id: funding.agent, id: funding.agent, role: 'AGENT' },
    ip: '127.0.0.1'
  }, { json: () => assert.fail('Funding should not be confirmed.') }, error => { throw error; }), {
    statusCode: 409
  });

  assert.equal(wallet.availableMinor, 1000);
  assert.equal(funding.status, 'PENDING_CONFIRMATION');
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

test('wallet adjustment rejects an exhausted wallet version before recording a financial entry', async t => {
  mockTransaction(t);
  const agentId = '507f191e810c19729de860eb';
  const wallet = {
    availableMinor: 2000,
    reservedMinor: 0,
    version: Number.MAX_SAFE_INTEGER,
    save: async () => assert.fail('An exhausted wallet version must not be saved.')
  };
  const priorQuery = {
    session: async () => null,
    then: (resolve, reject) => Promise.resolve(null).then(resolve, reject)
  };
  t.mock.method(User, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(WalletAdjustment, 'findOne', () => priorQuery);
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  t.mock.method(WalletAdjustment, 'create', () => assert.fail('No adjustment record should be created.'));
  t.mock.method(LedgerEntry, 'create', () => assert.fail('No ledger entry should be posted.'));

  await assert.rejects(walletController({}).createWalletAdjustment({
    params: { agentId },
    body: { currency: 'EUR', amount: 10, direction: 'DEBIT', reason: 'Correct an audited cash error' },
    user: { _id: '507f191e810c19729de860ea', id: '507f191e810c19729de860ea', role: 'SUPER_ADMIN' },
    ip: '127.0.0.1',
    get: name => name === 'Idempotency-Key' ? 'wallet-version-limit-key' : undefined
  }, {
    status: () => ({ json: () => assert.fail('Adjustment should not be recorded.') }),
    json: () => assert.fail('Adjustment should not be recorded.')
  }, error => { throw error; }), { statusCode: 409 });

  assert.equal(wallet.availableMinor, 2000);
});

test('Super Admin wallet summary includes every account and repairs missing currency wallets', async t => {
  mockTransaction(t);
  const actorId = '507f191e810c19729de860ea';
  const agent = { _id: '507f191e810c19729de860eb', id: '507f191e810c19729de860eb', name: 'Legacy Agent', email: 'legacy@example.com', phone: '', status: 'ACTIVE', role: 'AGENT' };
  const otherAdmin = { _id: '507f191e810c19729de860ec', id: '507f191e810c19729de860ec', name: 'Other Admin', email: 'admin@example.com', phone: '', status: 'ACTIVE', role: 'ADMIN' };
  const customer = { _id: '507f191e810c19729de860ed', id: '507f191e810c19729de860ed', name: 'Customer', email: 'customer@example.com', phone: '', status: 'PENDING', role: 'CUSTOMER' };
  const superAdmin = { _id: actorId, id: actorId, name: 'Super Admin', email: 'super@example.com', phone: '', status: 'ACTIVE', role: 'SUPER_ADMIN' };
  let userFilter;
  t.mock.method(User, 'find', filter => {
    userFilter = filter;
    return {
    select: () => ({
      sort: () => ({
        session: async () => [agent, otherAdmin, customer, superAdmin]
      })
    })
    };
  });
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
            [agent._id, otherAdmin._id, customer._id, actorId].map(owner => ({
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
    user: superAdmin
  }, {
    json: body => { response = body; }
  }, error => { throw error; });

  assert.equal(response.success, true);
  assert.deepEqual(userFilter, {});
  assert.equal(createDocuments.length, 12);
  assert.equal(response.data.length, 4);
  assert.deepEqual(response.data.map(row => row.agent.role), ['AGENT', 'ADMIN', 'CUSTOMER', 'SUPER_ADMIN']);
  assert.ok(response.data.every(row => row.wallets.length === 3));
});

test('Super Admin can retrieve another administrator wallet by account ID', async t => {
  mockTransaction(t);
  const targetId = '507f191e810c19729de860eb';
  const account = {
    _id: targetId,
    id: targetId,
    name: 'Other Admin',
    email: 'admin@example.com',
    status: 'ACTIVE',
    role: 'ADMIN'
  };
  let targetFilter;
  t.mock.method(User, 'findOne', async filter => {
    targetFilter = filter;
    return account;
  });
  t.mock.method(Wallet, 'find', () => ({
    sort: () => ({
      session: async () => ['EUR', 'GBP', 'GMD'].map(currency => ({
        agent: targetId,
        currency,
        availableMinor: 0,
        reservedMinor: 0,
        paidOutMinor: 0
      }))
    })
  }));
  t.mock.method(WalletFunding, 'aggregate', () => ({
    session: async () => []
  }));

  let response;
  await walletController({}).getAgentWallets({
    params: { agentId: targetId },
    user: { _id: '507f191e810c19729de860ea', role: 'SUPER_ADMIN' }
  }, {
    json: body => { response = body; }
  }, error => { throw error; });

  assert.deepEqual(targetFilter, { _id: targetId });
  assert.equal(response.success, true);
  assert.equal(response.data.agent.role, 'ADMIN');
  assert.equal(response.data.wallets.length, 3);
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

test('Super Admin can reduce another administrator wallet with immutable ledger and audit records', async t => {
  mockTransaction(t);
  const actorId = '507f191e810c19729de860ea';
  const targetId = '507f191e810c19729de860eb';
  let targetFilter;
  t.mock.method(User, 'updateOne', async filter => {
    targetFilter = filter;
    return { modifiedCount: 1 };
  });
  const wallet = {
    agent: targetId,
    currency: 'EUR',
    availableMinor: 5000,
    reservedMinor: 0,
    paidOutMinor: 0,
    version: 2,
    save: async () => {}
  };
  t.mock.method(Wallet, 'findOne', () => ({ session: async () => wallet }));
  t.mock.method(WalletAdjustment, 'findOne', () => ({
    session: async () => null,
    then: (resolve, reject) => Promise.resolve(null).then(resolve, reject)
  }));
  t.mock.method(WalletAdjustment, 'create', async ([record]) => [{
    ...record,
    id: '507f191e810c19729de860f1',
    reference: 'ADJ-ADMIN-DEBIT'
  }]);
  let ledgerLines;
  t.mock.method(LedgerEntry, 'create', async lines => {
    ledgerLines = lines;
    return [];
  });
  let auditRecord;
  t.mock.method(AuditLog, 'create', async ([record]) => {
    auditRecord = record;
    return [];
  });

  let response;
  await walletController({}).createWalletAdjustment({
    params: { agentId: targetId },
    body: { currency: 'EUR', amount: 25, direction: 'DEBIT', reason: 'Correct an approved over-credit' },
    user: { _id: actorId, id: actorId, role: 'SUPER_ADMIN' },
    ip: '127.0.0.1',
    get: () => 'super-admin-other-admin-debit'
  }, {
    status: code => ({ json: body => { response = { ...body, statusCode: code }; } }),
    json: body => { response = body; }
  }, error => { throw error; });

  assert.deepEqual(targetFilter, { _id: targetId });
  assert.equal(response.success, true);
  assert.equal(wallet.availableMinor, 2500);
  assert.equal(wallet.version, 3);
  assert.equal(response.data.agent, targetId);
  assert.equal(response.data.createdBy, actorId);
  assert.equal(ledgerLines[0].debitMinor, 2500);
  assert.equal(ledgerLines[1].creditMinor, 2500);
  assert.equal(auditRecord.action, 'WALLET_ADJUSTED');
  assert.deepEqual(auditRecord.before, { availableBalanceMinor: 5000 });
  assert.equal(auditRecord.after.availableBalanceMinor, 2500);
  assert.equal(auditRecord.reason, 'Correct an approved over-credit');
});

test('regular administrators cannot adjust another administrator wallet', async t => {
  mockTransaction(t);
  let targetFilter;
  t.mock.method(User, 'updateOne', async filter => {
    targetFilter = filter;
    return { modifiedCount: 0 };
  });
  t.mock.method(WalletAdjustment, 'findOne', () => ({
    session: async () => null,
    then: (resolve, reject) => Promise.resolve(null).then(resolve, reject)
  }));

  await assert.rejects(walletController({}).createWalletAdjustment({
    params: { agentId: '507f191e810c19729de860eb' },
    body: { currency: 'EUR', amount: 25, direction: 'CREDIT', reason: 'A regular administrator request' },
    user: { _id: '507f191e810c19729de860ea', id: '507f191e810c19729de860ea', role: 'ADMIN' },
    get: () => 'regular-admin-other-admin'
  }, {
    status: () => ({ json: () => {} }),
    json: () => {}
  }, error => { throw error; }), error => error.statusCode === 409);

  assert.deepEqual(targetFilter, {
    _id: '507f191e810c19729de860eb',
    role: 'AGENT',
    status: 'ACTIVE'
  });
});
