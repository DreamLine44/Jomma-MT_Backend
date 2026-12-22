const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable, Writable } = require('node:stream');
const LedgerEntry = require('../../src/models/LedgerEntry');
const WalletAdjustment = require('../../src/models/WalletAdjustment');
const WalletFunding = require('../../src/models/WalletFunding');
const walletController = require('../../src/controllers/walletController');

function createResponse() {
  let output = '';
  const headers = {};
  const response = new Writable({
    write(chunk, encoding, callback) {
      output += chunk.toString();
      callback();
    }
  });
  response.setHeader = (name, value) => { headers[name.toLowerCase()] = value; };
  return {
    response,
    headers,
    getOutput: () => output
  };
}

test('exports a sorted statement from the latest confirmed admin funding with a running balance', async t => {
  let fundingFilter;
  const fundingQuery = {
    sort(value) { assert.deepEqual(value, { confirmedAt: -1, _id: -1 }); return this; },
    select(value) { assert.equal(value, 'confirmedAt'); return this; },
    lean: async () => ({ confirmedAt: new Date('2026-03-10T12:00:00.000Z') })
  };
  t.mock.method(WalletFunding, 'findOne', filter => {
    fundingFilter = filter;
    return fundingQuery;
  });
  t.mock.method(WalletAdjustment, 'findOne', () => ({
    sort() { return this; },
    select() { return this; },
    lean: async () => null
  }));

  const aggregateCalls = [];
  t.mock.method(LedgerEntry, 'aggregate', pipeline => {
    aggregateCalls.push(pipeline);
    if (pipeline.some(stage => stage.$sort)) {
      return {
        cursor: () => Readable.from([
          {
            _id: { transactionId: 'ACC-1', reference: 'TRF-ACCEPTED', entryType: 'TRANSFER_ACCEPTANCE' },
            createdAt: new Date('2026-03-11T12:30:00.000Z'),
            paidOutCreditMinor: 100,
            reservedDebitMinor: 100,
            changeMinor: -100
          },
          {
            _id: { transactionId: 'PAY-1', reference: 'TRF-1', entryType: 'CUSTOMER_PAYOUT' },
            createdAt: new Date('2026-03-11T12:00:00.000Z'),
            paidOutCreditMinor: 300,
            reservedDebitMinor: 300,
            changeMinor: -300
          },
          {
            _id: { transactionId: 'FUND-1', reference: 'FND-1', entryType: 'WALLET_FUNDING' },
            createdAt: new Date('2026-03-10T12:00:00.000Z'),
            availableCreditMinor: 500,
            changeMinor: 500
          }
        ])
      };
    }
    if (pipeline[0].$match.createdAt?.$lt) {
      return Promise.resolve([{ creditMinor: 400, debitMinor: 0 }]);
    }
    return Promise.resolve([{
      count: 3,
      netChangeMinor: 100,
      fundingMinor: 500,
      adjustmentNetMinor: 0,
      paidOutMinor: 400
    }]);
  });

  const { response, headers, getOutput } = createResponse();
  await walletController({}).exportWalletStatement({
    user: { role: 'AGENT', _id: 'agent-id' },
    query: { currency: 'EUR', sinceLastFunding: 'true', sortOrder: 'desc' }
  }, response, error => { throw error; });

  assert.deepEqual(fundingFilter, {
    agent: 'agent-id',
    currency: 'EUR',
    status: 'CONFIRMED'
  });
  const ledgerMatch = aggregateCalls.find(pipeline => pipeline[0].$match.createdAt?.$gte)?.[0].$match;
  const statementPipeline = aggregateCalls.find(pipeline => pipeline.some(stage => stage.$sort));
  const balanceChange = statementPipeline.find(stage => stage.$addFields)?.$addFields.changeMinor;
  assert.equal(ledgerMatch.createdAt.$gte.toISOString(), '2026-03-10T12:00:00.000Z');
  assert.equal(ledgerMatch.owner, 'agent-id');
  assert.equal(ledgerMatch.currency, 'EUR');
  assert.deepEqual(balanceChange, {
    $subtract: [
      { $add: ['$availableCreditMinor', '$reservedCreditMinor'] },
      { $add: ['$availableDebitMinor', '$reservedDebitMinor'] }
    ]
  });
  assert.match(headers['content-type'], /^text\/csv/);
  assert.match(headers['content-disposition'], /wallet-statement-agent-id-EUR\.csv/);
  assert.match(getOutput(), /"SUMMARY","Opening balance","","","4\.00","EUR"/);
  assert.match(getOutput(), /"SUMMARY","Closing balance","","","5\.00","EUR"/);
  assert.match(getOutput(), /"ACTIVITY","2026-03-11T12:30:00\.000Z","TRF-ACCEPTED","Transfer accepted; payout balance committed","1\.00","EUR","'-1\.00","5\.00"/);
  assert.match(getOutput(), /"ACTIVITY","2026-03-11T12:00:00\.000Z","TRF-1","Agent payout","3\.00","EUR","'-3\.00","6\.00"/);
  assert.match(getOutput(), /"ACTIVITY","2026-03-10T12:00:00\.000Z","FND-1","Admin funding confirmed","5\.00","EUR","5\.00","9\.00"/);
});

test('requires a confirmed deposit to export a since-last-funding statement', async t => {
  t.mock.method(WalletFunding, 'findOne', () => ({
    sort() { return this; },
    select() { return this; },
    lean: async () => null
  }));
  t.mock.method(WalletAdjustment, 'findOne', () => ({
    sort() { return this; },
    select() { return this; },
    lean: async () => null
  }));
  const aggregate = t.mock.method(LedgerEntry, 'aggregate', () => assert.fail('No ledger query should run without a deposit.'));
  await assert.rejects(walletController({}).exportWalletStatement({
    user: { role: 'AGENT', _id: 'agent-id' },
    query: { currency: 'GMD', sinceLastFunding: 'true' }
  }, {}, error => { throw error; }), error => error.code === 'WALLET_FUNDING_NOT_FOUND');
  assert.equal(aggregate.mock.calls.length, 0);
});

test('starts the funding cycle at the latest administrator wallet credit', async t => {
  t.mock.method(WalletFunding, 'findOne', () => ({
    sort() { return this; },
    select() { return this; },
    lean: async () => ({ confirmedAt: new Date('2026-03-10T12:00:00.000Z') })
  }));
  t.mock.method(WalletAdjustment, 'findOne', () => ({
    sort() { return this; },
    select() { return this; },
    lean: async () => ({ createdAt: new Date('2026-03-12T12:00:00.000Z') })
  }));
  const aggregateCalls = [];
  t.mock.method(LedgerEntry, 'aggregate', pipeline => {
    aggregateCalls.push(pipeline);
    if (pipeline.some(stage => stage.$sort)) return { cursor: () => Readable.from([]) };
    if (pipeline[0].$match.createdAt?.$lt) return Promise.resolve([{ creditMinor: 600, debitMinor: 0 }]);
    return Promise.resolve([{ count: 0, netChangeMinor: 0, fundingMinor: 0, adjustmentNetMinor: 0, paidOutMinor: 0 }]);
  });
  const { response } = createResponse();

  await walletController({}).exportWalletStatement({
    user: { role: 'AGENT', _id: 'agent-id' },
    query: { currency: 'GMD', sinceLastFunding: 'true' }
  }, response, error => { throw error; });

  const periodFilter = aggregateCalls.find(pipeline => pipeline[0].$match.createdAt?.$gte)?.[0].$match;
  assert.equal(periodFilter.createdAt.$gte.toISOString(), '2026-03-12T12:00:00.000Z');
});

test('rejects invalid statement currency and malformed date ranges', async t => {
  const aggregate = t.mock.method(LedgerEntry, 'aggregate', () => assert.fail('Invalid filters must not query ledger data.'));
  const controller = walletController({});

  await assert.rejects(controller.exportWalletStatement({
    user: { role: 'AGENT', _id: 'agent-id' },
    query: { currency: 'USD' }
  }, {}, error => { throw error; }), /supported wallet currency/i);
  await assert.rejects(controller.exportWalletStatement({
    user: { role: 'AGENT', _id: 'agent-id' },
    query: { currency: 'EUR', fromDate: '2026-02-31' }
  }, {}, error => { throw error; }), /invalid start date/i);
  assert.equal(aggregate.mock.calls.length, 0);
});
