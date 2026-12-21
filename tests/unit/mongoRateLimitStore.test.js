const test = require('node:test');
const assert = require('node:assert/strict');
const MongoRateLimitStore = require('../../src/services/mongoRateLimitStore');

test('Mongo rate-limit store atomically increments namespaced keys in its fixed window', async () => {
  const calls = [];
  const resetTime = new Date(Date.now() + 60_000);
  const collection = {
    findOneAndUpdate: async (filter, update, options) => {
      calls.push({ type: 'findOneAndUpdate', filter, update, options });
      return { value: { totalHits: 1, resetTime } };
    }
  };
  const store = new MongoRateLimitStore({ prefix: 'login', collection });
  store.init({ windowMs: 60_000 });

  const result = await store.increment('client-key');

  assert.equal(calls[0].filter._id, 'login:client-key');
  assert.equal(calls[0].options.upsert, true);
  assert.equal(typeof calls[0].update[0].$set.totalHits.$cond[0].$gt, 'object');
  assert.deepEqual(result, { totalHits: 1, resetTime });
  assert.equal(store.localKeys, false);
});

test('Mongo rate-limit store propagates storage failures instead of falling back to local limits', async () => {
  const failure = new Error('Mongo rate-limit storage unavailable.');
  const store = new MongoRateLimitStore({
    prefix: 'api',
    collection: { findOneAndUpdate: async () => { throw failure; } }
  });
  store.init({ windowMs: 60_000 });

  await assert.rejects(store.increment('client-key'), failure);
});

test('Mongo rate-limit store recovers a concurrent first-bucket upsert', async () => {
  const resetTime = new Date(Date.now() + 60_000);
  const calls = [];
  const store = new MongoRateLimitStore({
    prefix: 'login',
    collection: {
      async findOneAndUpdate(filter, update, options) {
        calls.push({ filter, update, options });
        if (calls.length === 1) {
          const duplicate = new Error('Duplicate bucket upsert.');
          duplicate.code = 11000;
          throw duplicate;
        }
        return { value: { totalHits: 2, resetTime } };
      }
    }
  });
  store.init({ windowMs: 60_000 });

  const result = await store.increment('client-key');

  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.upsert, true);
  assert.equal(calls[1].options.upsert, undefined);
  assert.deepEqual(result, { totalHits: 2, resetTime });
});

test('Mongo rate-limit store supports decrement, lookup and reset operations', async () => {
  const calls = [];
  const resetTime = new Date(Date.now() + 60_000);
  const store = new MongoRateLimitStore({
    prefix: 'api',
    collection: {
      async updateOne(...args) { calls.push(['updateOne', ...args]); },
      async findOne(filter) {
        calls.push(['findOne', filter]);
        return { totalHits: 3, resetTime };
      },
      async deleteOne(filter) { calls.push(['deleteOne', filter]); },
      async deleteMany(filter) { calls.push(['deleteMany', filter]); }
    }
  });
  store.init({ windowMs: 60_000 });

  await store.decrement('client-key');
  assert.deepEqual(await store.get('client-key'), { totalHits: 3, resetTime });
  await store.resetKey('client-key');
  await store.resetAll();

  assert.equal(calls[0][1]._id, 'api:client-key');
  assert.deepEqual(calls[1], ['findOne', { _id: 'api:client-key' }]);
  assert.deepEqual(calls[2], ['deleteOne', { _id: 'api:client-key' }]);
  assert.equal(calls[3][1]._id.$regex, '^api:');
});
