const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Notification = require('../../src/models/Notification');
const DeliveryOutbox = require('../../src/models/DeliveryOutbox');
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

  test('bulk notification creation enqueues webhook delivery', async t => {
    const previousWebhook = process.env.NOTIFICATION_WEBHOOK_URL;
    const previousSecret = process.env.JWT_REFRESH_SECRET;
    process.env.NOTIFICATION_WEBHOOK_URL = 'https://notifications.example.test';
    process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-at-least-32-characters';
    t.after(() => {
      if (previousWebhook === undefined) delete process.env.NOTIFICATION_WEBHOOK_URL;
      else process.env.NOTIFICATION_WEBHOOK_URL = previousWebhook;
      if (previousSecret === undefined) delete process.env.JWT_REFRESH_SECRET;
      else process.env.JWT_REFRESH_SECRET = previousSecret;
    });

    t.mock.method(Notification.collection, 'insertOne', async doc => ({
      acknowledged: true,
      insertedId: doc._id
    }));
    let outboxDocument;
    t.mock.method(DeliveryOutbox, 'create', async doc => {
      outboxDocument = doc;
      return doc;
    });

    await Notification.create([{
      user: new mongoose.Types.ObjectId(),
      title: 'Transfer assigned',
      message: 'A transfer is ready.',
      type: 'TRANSFER'
    }]);

    assert.equal(outboxDocument.type, 'NOTIFICATION');
    assert.equal(outboxDocument.provider, 'WEBHOOK');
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
