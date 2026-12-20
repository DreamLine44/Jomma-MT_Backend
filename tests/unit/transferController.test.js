const test = require('node:test');
const assert = require('node:assert/strict');
const Transfer = require('../../src/models/Transfer');
const transferController = require('../../src/controllers/transferController');

test('transfer summary returns role-scoped status counts without transfer details', async (t) => {
  const countDocuments = t.mock.method(Transfer, 'countDocuments', async (filter) => {
    if (filter.status === 'PAID') return 2;
    if (filter.status === 'PENDING_APPROVAL') return 3;
    if (filter.sender && !filter.status) return 5;
    return 0;
  });
  let response;
  const controller = transferController({});

  await controller.getTransferSummary({
    user: { role: 'CUSTOMER', _id: 'customer-id' }
  }, {
    json: (body) => { response = body; }
  }, (error) => { throw error; });

  assert.ok(countDocuments.mock.calls.every(({ arguments: [filter] }) => filter.sender === 'customer-id'));
  assert.deepEqual(response, {
    success: true,
    data: {
      total: 5,
      byStatus: {
        PENDING_APPROVAL: 3,
        APPROVED: 0,
        ASSIGNED: 0,
        PROCESSING: 0,
        PAID: 2,
        REJECTED: 0,
        CANCELLED: 0,
        ON_HOLD: 0
      },
      assignedByStatus: {}
    }
  });
});

test('agent transfer summary separates recipient assignments from sender-side visibility', async (t) => {
  const countDocuments = t.mock.method(Transfer, 'countDocuments', async (filter) => {
    if (filter.assignedAgent) return 2;
    if (filter.$or && !filter.status) return 6;
    if (filter.status === 'PROCESSING') return 6;
    return 0;
  });
  let response;
  const controller = transferController({});

  await controller.getTransferSummary({
    user: { role: 'AGENT', _id: 'agent-id' }
  }, {
    json: (body) => { response = body; }
  }, (error) => { throw error; });

  const visibilityFilter = countDocuments.mock.calls[0].arguments[0];
  assert.deepEqual(visibilityFilter, { $or: [{ assignedAgent: 'agent-id' }, { sourceAgent: 'agent-id' }] });
  assert.ok(countDocuments.mock.calls.some(({ arguments: [filter] }) => filter.assignedAgent === 'agent-id' && filter.status === 'PROCESSING'));
  assert.deepEqual(response.data, {
    total: 6,
    byStatus: {
      PENDING_APPROVAL: 0,
      APPROVED: 0,
      ASSIGNED: 0,
      PROCESSING: 6,
      PAID: 0,
      REJECTED: 0,
      CANCELLED: 0,
      ON_HOLD: 0
    },
    assignedByStatus: { ASSIGNED: 2, PROCESSING: 2 }
  });
});

test('admin transfer summary requires transfer-read permission', async (t) => {
  const countDocuments = t.mock.method(Transfer, 'countDocuments', async () => 0);
  const controller = transferController({});

  await assert.rejects(controller.getTransferSummary({
    user: { role: 'ADMIN', _id: 'admin-id', permissions: [] }
  }, { json: () => assert.fail('Must not return transfer summary data.') }, (error) => { throw error; }));

  assert.equal(countDocuments.mock.calls.length, 0);
});

test('receipt search is applied before pagination', async (t) => {
  let receivedFilter;
  const query = {
    select() { return this; },
    sort() { return this; },
    skip() { return this; },
    limit() { return this; },
    then(resolve, reject) { return Promise.resolve([]).then(resolve, reject); }
  };
  t.mock.method(Transfer, 'find', (filter) => { receivedFilter = filter; return query; });
  t.mock.method(Transfer, 'countDocuments', async () => 0);
  let response;
  const controller = transferController({});

  await controller.listMyReceipts({
    user: { _id: 'customer-id' },
    query: { q: '  TRF-123  ', page: '2', limit: '10' }
  }, {
    json: (body) => { response = body; }
  }, (error) => { throw error; });

  assert.deepEqual(receivedFilter, {
    sender: 'customer-id',
    status: { $nin: ['PENDING_APPROVAL', 'REJECTED'] },
    $or: [
      { reference: { $regex: 'TRF-123', $options: 'i' } },
      { senderName: { $regex: 'TRF-123', $options: 'i' } },
      { recipientName: { $regex: 'TRF-123', $options: 'i' } },
      { recipientPhone: { $regex: 'TRF-123', $options: 'i' } }
    ]
  });
  assert.deepEqual(response.pagination, { page: 2, limit: 10, total: 0 });
});
