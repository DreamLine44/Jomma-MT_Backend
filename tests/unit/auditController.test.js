const test = require('node:test');
const assert = require('node:assert/strict');
const AuditLog = require('../../src/models/AuditLog');
const auditController = require('../../src/controllers/auditController');

test('history filters audit records by resource ID', async t => {
  let capturedFilter;
  t.mock.method(AuditLog, 'find', filter => {
    capturedFilter = filter;
    return {
      populate() { return this; },
      sort() { return this; },
      skip() { return this; },
      limit() { return Promise.resolve([{ _id: 'audit-1', resourceId: 'transfer-1' }]); }
    };
  });
  t.mock.method(AuditLog, 'countDocuments', async () => 1);

  let response;
  await auditController().listAuditLogs({
    query: { resourceType: 'Transfer', resourceId: 'transfer-1' },
    user: { role: 'SUPER_ADMIN' }
  }, {
    json(body) { response = body; }
  }, error => { throw error; });

  assert.deepEqual(capturedFilter, { resourceType: 'Transfer', resourceId: 'transfer-1' });
  assert.equal(response.data[0].resourceId, 'transfer-1');
});
