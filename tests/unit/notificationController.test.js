const test = require('node:test');
const assert = require('node:assert/strict');
const Notification = require('../../src/models/Notification');
const notificationController = require('../../src/controllers/notificationController');

test('notification history is paginated and reports the full unread count', async t => {
  const calls = [];
  const query = {
    sort(value) { calls.push(['sort', value]); return this; },
    skip(value) { calls.push(['skip', value]); return this; },
    limit(value) { calls.push(['limit', value]); return this; },
    then(resolve, reject) { return Promise.resolve([{ _id: 'notification-3' }]).then(resolve, reject); }
  };
  t.mock.method(Notification, 'find', filter => {
    calls.push(['find', filter]);
    return query;
  });
  t.mock.method(Notification, 'countDocuments', async filter => {
    calls.push(['count', filter]);
    return filter.readAt ? 7 : 31;
  });
  const controller = notificationController({});
  let response;

  await controller.listNotifications({
    user: { id: 'user-id' },
    query: { page: '3', limit: '10' }
  }, {
    json: body => { response = body; }
  }, error => { throw error; });

  assert.deepEqual(response, {
    success: true,
    data: [{ _id: 'notification-3' }],
    pagination: { page: 3, limit: 10, total: 31 },
    unreadCount: 7
  });
  assert.ok(calls.some(([kind, filter]) => kind === 'count' && filter.user === 'user-id' && filter.readAt?.$exists === false));
  assert.ok(calls.some(([kind, value]) => kind === 'skip' && value === 20));
});
