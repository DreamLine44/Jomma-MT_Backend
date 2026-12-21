const test = require('node:test');
const assert = require('node:assert/strict');
const ExchangeRate = require('../../src/models/ExchangeRate');
const Transfer = require('../../src/models/Transfer');
const rateController = require('../../src/controllers/rateController');
const transferController = require('../../src/controllers/transferController');

function currentRateQuery(t, response = null) {
  let filter;
  const query = { sort: () => response };
  t.mock.method(ExchangeRate, 'findOne', value => {
    filter = value;
    return query;
  });
  return () => filter;
}

test('current rate lookup excludes rates older than the configured maximum age', async t => {
  const getFilter = currentRateQuery(t);
  const controller = rateController({ rateMaxAgeHours: 12 });

  await assert.rejects(controller.getCurrentRates({
    query: { from: 'EUR', to: 'GMD' }
  }, {
    json: () => assert.fail('A stale rate must not be returned.')
  }, error => { throw error; }), /No current exchange rate/i);

  const filter = getFilter();
  assert.equal(filter.status, 'ACTIVE');
  assert.equal(filter.effectiveAt.$lte instanceof Date, true);
  assert.equal(filter.effectiveAt.$gte instanceof Date, true);
  assert.ok(Date.now() - filter.effectiveAt.$gte.getTime() >= 12 * 60 * 60 * 1000);
  assert.ok(Date.now() - filter.effectiveAt.$gte.getTime() < 12 * 60 * 60 * 1000 + 1000);
});

test('rate history identifies active rates outside the configured freshness window', async t => {
  const rows = [
    { toObject: () => ({ status: 'ACTIVE', effectiveAt: new Date(Date.now() - 25 * 60 * 60 * 1000) }) },
    { toObject: () => ({ status: 'ACTIVE', effectiveAt: new Date(Date.now() - 60 * 60 * 1000) }) },
    { toObject: () => ({ status: 'INACTIVE', effectiveAt: new Date() }) }
  ];
  const query = {
    sort: () => query,
    skip: () => query,
    limit: async () => rows
  };
  t.mock.method(ExchangeRate, 'find', () => query);
  t.mock.method(ExchangeRate, 'countDocuments', async () => rows.length);
  const response = {};
  const controller = rateController({ rateMaxAgeHours: 24 });

  await controller.listRates({ query: {} }, {
    json: body => { response.body = body; }
  }, error => { throw error; });

  assert.deepEqual(response.body.data.map(rate => rate.isFresh), [false, true, false]);
});

test('transfer creation refuses an exchange rate older than the configured maximum age', async t => {
  const getFilter = currentRateQuery(t);
  t.mock.method(Transfer, 'findOne', async () => null);
  const controller = transferController({ rateMaxAgeHours: 6 });

  await assert.rejects(controller.createTransfer({
    body: {
      recipientName: 'Recipient Example',
      recipientPhone: '+220 1234567',
      sourceCurrency: 'EUR',
      sourceAmount: '10.00',
      payoutCurrency: 'GMD'
    },
    user: {
      _id: '507f1f77bcf86cd799439012',
      id: '507f1f77bcf86cd799439012',
      role: 'CUSTOMER',
      name: 'Customer Example'
    },
    get: name => name === 'Idempotency-Key' ? 'rate-freshness-test' : undefined
  }, {
    status: () => ({ json: () => assert.fail('A transfer cannot use a stale rate.') }),
    json: () => assert.fail('A transfer cannot use a stale rate.')
  }, error => { throw error; }), /No current exchange rate/i);

  const filter = getFilter();
  assert.equal(filter.effectiveAt.$gte instanceof Date, true);
  assert.ok(Date.now() - filter.effectiveAt.$gte.getTime() >= 6 * 60 * 60 * 1000);
  assert.ok(Date.now() - filter.effectiveAt.$gte.getTime() < 6 * 60 * 60 * 1000 + 1000);
});
