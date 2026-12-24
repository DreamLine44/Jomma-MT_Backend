const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { Readable, Writable } = require('node:stream');
const Transfer = require('../../src/models/Transfer');
const TransferArchive = require('../../src/models/TransferArchive');
const AuditLog = require('../../src/models/AuditLog');
const BusinessSettings = require('../../src/models/BusinessSettings');
const transferController = require('../../src/controllers/transferController');

function mockTransaction(t) {
  const previousReadyState = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  t.after(() => { mongoose.connection.readyState = previousReadyState; });
  t.mock.method(mongoose, 'startSession', () => ({
    withTransaction: async work => work({}),
    endSession: async () => {}
  }));
}

test('transfer summary returns role-scoped status counts without transfer details', async (t) => {
  let pipeline;
  t.mock.method(Transfer, 'aggregate', async value => {
    pipeline = value;
    return [{
      total: [{ count: 5 }],
      byStatus: [{ _id: 'PENDING_APPROVAL', count: 3 }, { _id: 'PAID', count: 2 }]
    }];
  });
  let response;
  const controller = transferController({});

  await controller.getTransferSummary({
    user: { role: 'CUSTOMER', _id: 'customer-id' }
  }, {
    json: (body) => { response = body; }
  }, (error) => { throw error; });

  assert.equal(pipeline[0].$match.sender, 'customer-id');
  assert.deepEqual(pipeline[3].$match, { 'archiveState.archivedAt': null });
  assert.deepEqual(pipeline[4].$facet, {
    total: [{ $count: 'count' }],
    byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }]
  });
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
  let pipeline;
  t.mock.method(Transfer, 'aggregate', async value => {
    pipeline = value;
    return [{
      total: [{ count: 6 }],
      byStatus: [{ _id: 'PROCESSING', count: 6 }],
      assignedByStatus: [{ _id: 'ASSIGNED', count: 2 }, { _id: 'PROCESSING', count: 2 }]
    }];
  });
  let response;
  const controller = transferController({});

  await controller.getTransferSummary({
    user: { role: 'AGENT', _id: 'agent-id' }
  }, {
    json: (body) => { response = body; }
  }, (error) => { throw error; });

  assert.deepEqual(pipeline[0].$match, { $or: [{ assignedAgent: 'agent-id' }, { sourceAgent: 'agent-id' }] });
  assert.deepEqual(pipeline[4].$facet.assignedByStatus, [
    { $match: { assignedAgent: 'agent-id', status: { $in: ['ASSIGNED', 'PROCESSING'] } } },
    { $group: { _id: '$status', count: { $sum: 1 } } }
  ]);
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
  const aggregate = t.mock.method(Transfer, 'aggregate', async () => []);
  const controller = transferController({});

  await assert.rejects(controller.getTransferSummary({
    user: { role: 'ADMIN', _id: 'admin-id', permissions: [] }
  }, { json: () => assert.fail('Must not return transfer summary data.') }, (error) => { throw error; }));

  assert.equal(aggregate.mock.calls.length, 0);
});

test('archive listing is scoped to the current user and the selected view', async t => {
  let pipeline;
  t.mock.method(Transfer, 'aggregate', async value => {
    pipeline = value;
    return [{ data: [], total: [{ count: 4 }] }];
  });
  t.mock.method(Transfer, 'populate', async rows => rows);
  let response;
  const controller = transferController({});

  await controller.listTransferArchive({
    user: { role: 'CUSTOMER', _id: 'customer-id' },
    query: { view: 'important', page: '2', limit: '2', q: 'TRF-1' }
  }, {
    json: body => { response = body; }
  }, error => { throw error; });

  assert.equal(pipeline[0].$match.sender, 'customer-id');
  assert.equal(pipeline[1].$lookup.from, TransferArchive.collection.name);
  assert.equal(pipeline[1].$lookup.pipeline[0].$match.$expr.$and[1].$eq[1], 'customer-id');
  assert.deepEqual(pipeline[2].$set.archiveState.$ifNull[1], null);
  assert.deepEqual(pipeline[3].$match, { 'archiveState.importantAt': { $ne: null } });
  assert.deepEqual(response.pagination, { page: 2, limit: 2, total: 4 });
});

test('regular transfer listings leave archived transfers in the personal archive', async t => {
  let pipeline;
  let population;
  t.mock.method(Transfer, 'aggregate', async value => {
    pipeline = value;
    return [{ data: [], total: [] }];
  });

  t.mock.method(Transfer, 'populate', async (rows, paths) => {
    population = paths;
    return rows;
  });
  const controller = transferController({});

  await controller.listTransfers({
    user: { role: 'CUSTOMER', _id: 'customer-id' },
    query: { status: 'ACTIVE' }
  }, {
    json: body => { assert.equal(body.pagination.total, 0); }
  }, error => { throw error; });

  assert.deepEqual(pipeline[3].$match, { 'archiveState.archivedAt': null });
  assert.deepEqual(population.map(path => path.path), ['assignedAgent', 'sourceAgent', 'createdBy']);
});

test('priority transfer sorting puts actionable statuses before newer terminal records', async t => {
  let pipeline;
  t.mock.method(Transfer, 'aggregate', async value => {
    pipeline = value;
    return [{ data: [], total: [] }];
  });
  t.mock.method(Transfer, 'populate', async rows => rows);
  const controller = transferController({});

  await controller.listTransfers({
    user: { role: 'SUPER_ADMIN', _id: 'admin-id' },
    query: { sortBy: 'priority', sortOrder: 'asc' }
  }, {
    json: () => {}
  }, error => { throw error; });

  const priorityStage = pipeline.find(stage => stage.$addFields?._priority);
  const sortStage = pipeline.find(stage => stage.$sort?._priority);
  assert.equal(priorityStage.$addFields._priority.$switch.branches[0].case.$eq[1], 'PENDING_APPROVAL');
  assert.deepEqual(sortStage.$sort, { _priority: 1, createdAt: -1, _id: -1 });
});

test('transfer view categories map to clear status groups', async t => {
  const captured = [];
  t.mock.method(Transfer, 'aggregate', async pipeline => {
    captured.push(pipeline[0].$match.status);
    return [{ data: [], total: [] }];
  });
  t.mock.method(Transfer, 'populate', async rows => rows);
  const controller = transferController({});

  for (const status of ['AWAITING_APPROVAL', 'CONFIRMED', 'COMPLETED', 'CLOSED', 'ALL']) {
    await controller.listTransfers({
      user: { role: 'SUPER_ADMIN', _id: 'admin-id' },
      query: { status }
    }, {
      json: () => {}
    }, error => { throw error; });
  }

  assert.deepEqual(captured, [
    'PENDING_APPROVAL',
    { $in: ['APPROVED', 'ASSIGNED', 'PROCESSING', 'ON_HOLD'] },
    'PAID',
    { $in: ['REJECTED', 'CANCELLED'] },
    undefined
  ]);
});

test('only terminal transfers can be archived', async t => {
  let visibilityFilter;
  t.mock.method(Transfer, 'findOne', async filter => {
    visibilityFilter = filter;
    return { _id: 'transfer-id', status: 'PROCESSING' };
  });
  const archiveUpdate = t.mock.method(TransferArchive, 'findOneAndUpdate', () => {
    assert.fail('An active transfer must not be archived.');
  });
  const controller = transferController({});

  await assert.rejects(controller.updateTransferArchive({
    user: { role: 'AGENT', _id: 'agent-id' },
    params: { id: 'transfer-id' },
    body: { archived: true }
  }, { json: () => assert.fail('Must not archive an active transfer.') }, error => { throw error; }), {
    code: 'TRANSFER_NOT_ARCHIVABLE'
  });

  assert.deepEqual(visibilityFilter, {
    _id: 'transfer-id',
    $or: [{ assignedAgent: 'agent-id' }, { sourceAgent: 'agent-id' }]
  });
  assert.equal(archiveUpdate.mock.calls.length, 0);
});

test('important state is personal, persisted and audited', async t => {
  mockTransaction(t);
  const transfer = { _id: 'transfer-id', status: 'PROCESSING' };
  t.mock.method(Transfer, 'findOne', async filter => {
    assert.deepEqual(filter, { _id: 'transfer-id', sender: 'customer-id' });
    return transfer;
  });
  let archiveFindCalls = 0;
  t.mock.method(TransferArchive, 'findOne', filter => {
    assert.deepEqual(filter, { user: 'customer-id', transfer: 'transfer-id' });
    archiveFindCalls += 1;
    return {
      session() { return this; },
      select() { return this; },
      lean: async () => archiveFindCalls === 1 ? null : { archivedAt: null, importantAt: new Date('2026-02-01T00:00:00.000Z') }
    };
  });
  let update;
  t.mock.method(TransferArchive, 'findOneAndUpdate', (filter, updateValue, options) => {
    update = { filter, updateValue, options };
    return { lean: async () => ({ archivedAt: null, importantAt: new Date('2026-02-01T00:00:00.000Z') }) };
  });
  const auditWrite = t.mock.method(AuditLog, 'create', async () => []);
  let response;
  const controller = transferController({});

  await controller.updateTransferImportance({
    user: { role: 'CUSTOMER', _id: 'customer-id' },
    params: { id: 'transfer-id' },
    body: { important: true }
  }, {
    json: body => { response = body; }
  }, error => { throw error; });

  assert.deepEqual(update.filter, { user: 'customer-id', transfer: 'transfer-id' });
  assert.ok(update.updateValue.$set.importantAt instanceof Date);
  assert.equal(update.options.upsert, true);
  assert.ok(update.options.session);
  assert.equal(auditWrite.mock.calls[0].arguments[0][0].action, 'TRANSFER_MARKED_IMPORTANT');
  assert.equal(auditWrite.mock.calls[0].arguments[0][0].resourceType, 'Transfer');
  assert.equal(auditWrite.mock.calls[0].arguments[1].session, update.options.session);
  assert.equal(response.data.importantAt.toISOString(), '2026-02-01T00:00:00.000Z');
});

test('receipt search is applied before pagination', async (t) => {
  let receivedFilter;
  const query = {
    select() { return this; },
    populate() { return this; },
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
    user: { role: 'CUSTOMER', _id: 'customer-id' },
    query: { q: '  TRF-123  ', page: '2', limit: '10' }
  }, {
    json: (body) => { response = body; }
  }, (error) => { throw error; });

  assert.deepEqual(receivedFilter, {
    sender: 'customer-id',
    $or: [
      { status: { $in: ['APPROVED', 'ASSIGNED', 'PROCESSING', 'ON_HOLD', 'PAID'] } },
      { status: 'CANCELLED', approvedAt: { $exists: true, $ne: null } }
    ],
    $and: [
      {
        $or: [
          { recipientName: { $regex: 'TRF-123', $options: 'i' } },
          { recipientPhone: { $regex: 'TRF-123', $options: 'i' } },
          { senderName: { $regex: 'TRF-123', $options: 'i' } },
          { senderPhone: { $regex: 'TRF-123', $options: 'i' } },
          { reference: { $regex: 'TRF-123', $options: 'i' } }
        ]
      }
    ]
  });
  assert.deepEqual(response.pagination, { page: 2, limit: 10, total: 0 });
});

test('CSV export uses scoped, filtered, sorted records and protects spreadsheet cells', async t => {
  const record = {
    reference: 'TRF-TEST-1',
    status: 'PAID',
    createdAt: new Date('2026-01-15T12:00:00.000Z'),
    approvedAt: new Date('2026-01-15T12:05:00.000Z'),
    assignedAt: new Date('2026-01-15T12:10:00.000Z'),
    acceptedAt: new Date('2026-01-15T12:15:00.000Z'),
    paidAt: new Date('2026-01-15T12:30:00.000Z'),
    senderName: 'Customer Example',
    senderPhone: '+220 1234567',
    recipientName: '=1+1',
    recipientPhone: '+220 7654321',
    sourceAmountMinor: 1234,
    sourceCurrency: 'EUR',
    payoutAmountMinor: 5678,
    payoutCurrency: 'GMD',
    exchangeRate: 4.6,
    createdBy: { name: 'Admin Example', role: 'ADMIN' },
    sourceAgent: { name: 'Sender Agent' },
    assignedAgent: { name: 'Recipient Agent' }
  };
  let pipeline;
  t.mock.method(Transfer, 'aggregate', value => {
    pipeline = value;
    return { cursor: () => Readable.from([record]) };
  });
  let output = '';
  const response = new Writable({
    write(chunk, encoding, callback) {
      output += chunk.toString();
      callback();
    }
  });
  const headers = {};
  response.setHeader = (name, value) => { headers[name.toLowerCase()] = value; };
  const controller = transferController({});

  await controller.exportTransfersCsv({
    user: { role: 'CUSTOMER', _id: 'customer-id' },
    query: { scope: 'receipts', status: 'PAID', fromDate: '2026-01-01', toDate: '2026-01-31', sortBy: 'sourceAmountMinor', sortOrder: 'asc' }
  }, response, error => { throw error; });

  const filter = pipeline[0].$match;
  const sort = pipeline.find(stage => stage.$sort)?.$sort;
  const projection = pipeline.find(stage => stage.$project)?.$project;
  assert.equal(filter.sender, 'customer-id');
  assert.equal(filter.status, 'PAID');
  assert.equal(filter.createdAt.$gte.toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(filter.createdAt.$lt.toISOString(), '2026-02-01T00:00:00.000Z');
  assert.deepEqual(sort, { sourceAmountMinor: 1, _id: 1 });
  assert.equal(pipeline[1].$lookup.from, TransferArchive.collection.name);
  assert.deepEqual(pipeline.find(stage => stage.$match && stage.$match['archiveState.archivedAt'] === null)?.$match, { 'archiveState.archivedAt': null });
  assert.match(headers['content-type'], /^text\/csv/);
  assert.equal(headers['content-disposition'], 'attachment; filename=JT-Transfer-receipts.csv');
  assert.ok(projection.assignedAt && projection.acceptedAt && projection.paidAt);
  assert.match(output, /TRF-TEST-1/);
  assert.match(output, /"Admin Example","ADMIN"/);
  assert.match(output, /2026-01-15T12:10:00\.000Z","2026-01-15T12:15:00\.000Z"/);
  assert.match(output, /"'=1\+1"/);
  assert.match(output, /"12\.34","EUR","56\.78","GMD"/);
  assert.match(output, /"SUMMARY","Total matching records","1"/);
  assert.match(output, /"SUMMARY","Total sent \(EUR\)".*"12\.34","EUR"/);
  assert.match(output, /"SUMMARY","Total payout \(GMD\)".*"56\.78","GMD"/);
});

test('receipt-only transaction exports are unavailable to non-customer roles', async t => {
  const aggregate = t.mock.method(Transfer, 'aggregate', () => assert.fail('No private receipt data may be queried.'));
  const controller = transferController({});

  await assert.rejects(controller.exportTransfersCsv({
    user: { role: 'AGENT', _id: 'agent-id' },
    query: { scope: 'receipts' }
  }, {}, error => { throw error; }), /receipt-only exports are available to customer accounts/i);

  assert.equal(aggregate.mock.calls.length, 0);
});

test('CSV exports require administrators to have transfer-read permission', async t => {
  const aggregate = t.mock.method(Transfer, 'aggregate', () => assert.fail('No transfer data may be queried.'));
  const controller = transferController({});

  await assert.rejects(controller.exportTransfersCsv({
    user: { role: 'ADMIN', _id: 'admin-id', permissions: [] },
    query: {}
  }, {}, error => { throw error; }), /transfer-reading permission/i);

  assert.equal(aggregate.mock.calls.length, 0);
});

test('payout CSV exports are paid-only and scoped to the assigned agent', async t => {
  let pipeline;
  t.mock.method(Transfer, 'aggregate', value => {
    pipeline = value;
    return { cursor: () => Readable.from([]) };
  });
  const response = new Writable({ write(chunk, encoding, callback) { callback(); } });
  const headers = {};
  response.setHeader = (name, value) => { headers[name.toLowerCase()] = value; };
  const controller = transferController({});

  await controller.exportTransfersCsv({
    user: { role: 'AGENT', _id: 'agent-id' },
    query: { scope: 'payouts', sortBy: 'createdAt', sortOrder: 'desc' }
  }, response, error => { throw error; });

  assert.deepEqual(pipeline[0].$match, { assignedAgent: 'agent-id', status: 'PAID' });
  assert.equal(headers['content-type'], 'text/csv; charset=utf-8');
  assert.equal(headers['content-disposition'], 'attachment; filename=JT-Transfer-payouts.csv');
  assert.equal(headers['cache-control'], 'private, no-store');
});

test('customers cannot export payout records', async t => {
  const aggregate = t.mock.method(Transfer, 'aggregate', () => assert.fail('Customer payout data must not be queried.'));
  const controller = transferController({});

  await assert.rejects(controller.exportTransfersCsv({
    user: { role: 'CUSTOMER', _id: 'customer-id' },
    query: { scope: 'payouts' }
  }, {}, error => { throw error; }), /payout exports are unavailable to customer accounts/i);

  assert.equal(aggregate.mock.calls.length, 0);
});

test('PDF record exports apply caller filters and return a direct PDF attachment', async t => {
  const record = {
    reference: 'TRF-REPORT-1',
    status: 'PAID',
    createdAt: new Date('2026-01-15T12:00:00.000Z'),
    senderName: 'Customer Example',
    senderPhone: '+34123456789',
    recipientName: 'Recipient Example',
    recipientPhone: '+2207654321',
    sourceAmountMinor: 1234,
    sourceCurrency: 'EUR',
    payoutAmountMinor: 5678,
    payoutCurrency: 'GMD'
  };
  let pipeline;
  t.mock.method(Transfer, 'aggregate', value => {
    pipeline = value;
    return Promise.resolve([record]);
  });
  t.mock.method(BusinessSettings, 'findById', () => ({
    lean: async () => ({ businessName: 'Jomma-MT' })
  }));
  const headers = {};
  let pdf;
  const response = {
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    send(value) { pdf = value; }
  };
  const controller = transferController({});

  await controller.exportTransferReportPdf({
    user: { role: 'ADMIN', _id: 'admin-id', permissions: ['TRANSFERS_READ'] },
    query: { status: 'PAID', sortBy: 'priority', sortOrder: 'asc' },
    get: () => 'en'
  }, response, error => { throw error; });

  const filter = pipeline[0].$match;
  const priorityStage = pipeline.find(stage => stage.$addFields?._priority);
  const sortStage = pipeline.find(stage => stage.$sort?._priority);
  const projection = pipeline.find(stage => stage.$project)?.$project;
  const limit = pipeline.find(stage => stage.$limit)?.$limit;
  assert.equal(filter.status, 'PAID');
  assert.ok(priorityStage);
  assert.deepEqual(sortStage.$sort, { _priority: 1, createdAt: -1, _id: -1 });
  assert.ok(projection.reference && projection.senderPhone && projection.recipientPhone && projection.sourceAmountMinor && projection.payoutCurrency);
  assert.equal(limit, 501);
  assert.equal(pipeline[1].$lookup.from, TransferArchive.collection.name);
  assert.deepEqual(pipeline.find(stage => stage.$match && stage.$match['archiveState.archivedAt'] === null)?.$match, { 'archiveState.archivedAt': null });
  assert.equal(headers['content-type'], 'application/pdf');
  assert.equal(headers['content-disposition'], 'attachment; filename=JT-Transfer-transactions.pdf');
  assert.equal(headers['cache-control'], 'private, no-store');
  assert.equal(headers['content-length'], pdf.length);
  assert.ok(pdf.toString('latin1').startsWith('%PDF-1.4'));
  assert.ok(pdf.toString('latin1').includes('TRF-REPORT-1'));
  assert.ok(pdf.toString('latin1').includes('+34123456789'));
});

test('PDF record exports reject oversized reports before PDF generation', async t => {
  let pipeline;
  t.mock.method(Transfer, 'aggregate', value => {
    pipeline = value;
    return Promise.resolve(Array.from({ length: 501 }, () => ({})));
  });
  const controller = transferController({});

  await assert.rejects(controller.exportTransferReportPdf({
    user: { role: 'ADMIN', _id: 'admin-id', permissions: ['TRANSFERS_READ'] },
    query: {},
    get: () => 'en'
  }, {}, error => { throw error; }), /limited to 500 records.*download the CSV export/i);

  assert.equal(pipeline.find(stage => stage.$limit)?.$limit, 501);
});

test('eligible transfer receipts download as an individual PDF', async t => {
  const row = {
    reference: 'TRF-PDF-1',
    status: 'PAID',
    createdAt: new Date('2026-01-15T12:00:00.000Z'),
    sender: 'customer-id',
    senderName: 'Customer Example',
    senderPhone: '+34123456789',
    recipientName: 'Recipient Example',
    recipientPhone: '+2207654321',
    sourceAmountMinor: 1234,
    sourceCurrency: 'EUR',
    payoutAmountMinor: 5678,
    payoutCurrency: 'GMD',
    exchangeRate: 4.6
  };
  const transferQuery = {
    populate() { return this; },
    then(resolve, reject) { return Promise.resolve(row).then(resolve, reject); }
  };
  t.mock.method(Transfer, 'findById', () => transferQuery);
  t.mock.method(BusinessSettings, 'findById', () => ({
    lean: async () => ({ businessName: 'Jomma-MT' })
  }));
  const headers = {};
  let pdf;
  const response = {
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    send(value) { pdf = value; }
  };
  const controller = transferController({});

  await controller.downloadReceipt({
    params: { id: '507f1f77bcf86cd799439011' },
    user: { role: 'CUSTOMER', id: 'customer-id' },
    get: () => 'en'
  }, response, error => { throw error; });

  assert.equal(headers['content-type'], 'application/pdf');
  assert.equal(headers['content-disposition'], 'attachment; filename=JT-Transfer-TRF-PDF-1.pdf');
  assert.equal(headers['cache-control'], 'private, no-store');
  assert.ok(Buffer.isBuffer(pdf));
  assert.ok(pdf.toString('latin1').startsWith('%PDF-1.4'));
});

test('does not issue receipts for transfers cancelled before approval', async t => {
  const row = { status: 'CANCELLED', sender: 'customer-id' };
  const query = {
    populate() { return this; },
    then(resolve, reject) { return Promise.resolve(row).then(resolve, reject); }
  };
  t.mock.method(Transfer, 'findById', () => query);
  const controller = transferController({});

  await assert.rejects(controller.downloadReceipt({
    params: { id: '507f1f77bcf86cd799439011' },
    user: { role: 'CUSTOMER', id: 'customer-id' }
  }, {
    setHeader: () => assert.fail('An ineligible receipt must not be generated.'),
    send: () => assert.fail('An ineligible receipt must not be generated.')
  }, error => { throw error; }), /receipt is available after assignment or administrator approval/i);
});

test('does not issue receipt by reference for a transfer cancelled before approval', async t => {
  const row = { status: 'CANCELLED', sender: 'customer-id' };
  const query = {
    populate() { return this; },
    then(resolve, reject) { return Promise.resolve(row).then(resolve, reject); }
  };
  t.mock.method(Transfer, 'findOne', () => query);
  const controller = transferController({});

  await assert.rejects(controller.downloadReceiptByReference({
    params: { reference: 'TRF-123' },
    user: { role: 'CUSTOMER', id: 'customer-id' }
  }, {
    setHeader: () => assert.fail('An ineligible receipt must not be generated.'),
    send: () => assert.fail('An ineligible receipt must not be generated.')
  }, error => { throw error; }), /receipt is available after assignment or administrator approval/i);
});

test('prevents a transfer creator from approving their own transfer', async t => {
  mockTransaction(t);
  let filter;
  t.mock.method(Transfer, 'findOne', query => {
    filter = query;
    return { session: async () => null };
  });
  const controller = transferController({});

  await assert.rejects(controller.approveTransfer({
    params: { id: '507f1f77bcf86cd799439011' },
    user: { _id: '507f1f77bcf86cd799439012' }
  }, {
    json: () => assert.fail('Self-approval must not succeed.')
  }, error => { throw error; }), /created by this administrator/i);

  assert.deepEqual(filter.createdBy, { $ne: '507f1f77bcf86cd799439012' });
});

test('prevents a transfer creator from rejecting their own transfer', async t => {
  mockTransaction(t);
  let filter;
  t.mock.method(Transfer, 'findOne', query => {
    filter = query;
    return { session: async () => null };
  });
  const controller = transferController({});

  await assert.rejects(controller.rejectTransfer({
    params: { id: '507f1f77bcf86cd799439011' },
    body: { reason: 'Reviewed by creator' },
    user: { _id: '507f1f77bcf86cd799439012' }
  }, {
    json: () => assert.fail('Self-rejection must not succeed.')
  }, error => { throw error; }), /created by this administrator/i);

  assert.deepEqual(filter.createdBy, { $ne: '507f1f77bcf86cd799439012' });
});
