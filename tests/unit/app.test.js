const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const rateLimit = require('express-rate-limit');
const { createApp } = require('../../src/app');

async function withConnection(db, callback) {
  const originalReadyState = mongoose.connection.readyState;
  const originalDb = Object.getOwnPropertyDescriptor(mongoose.connection, 'db');
  Object.defineProperty(mongoose.connection, 'db', { configurable: true, value: db });
  mongoose.connection.readyState = 1;

  try {
    return await callback();
  } finally {
    mongoose.connection.readyState = originalReadyState;
    if (originalDb) Object.defineProperty(mongoose.connection, 'db', originalDb);
    else delete mongoose.connection.db;
  }
}

test('creates an Express app with liveness and request-id responses', async () => {
  const app = createApp({
    nodeEnv: 'test',
    corsOrigins: [],
    loginRateLimit: 10
  });

  const response = await request(app).get('/health/live');

  assert.equal(response.status, 200);
  assert.equal(response.body.status, 'alive');
  assert.match(response.headers['x-request-id'], /^[A-Za-z0-9._-]{1,128}$/);
});

test('enforces the configured general API request limit', async () => {
  const app = createApp({
    nodeEnv: 'test',
    corsOrigins: [],
    loginRateLimit: 10,
    apiRateLimit: 2,
    rateLimitStoreFactory: () => new rateLimit.MemoryStore()
  });
  const responses = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    responses.push(await request(app).get('/api/not-found'));
  }

  assert.deepEqual(responses.map(response => response.status), [404, 404, 429]);
});

test('uses the configured production proxy-hop count', () => {
  const app = createApp({
    nodeEnv: 'production',
    trustProxyHops: 2,
    corsOrigins: ['https://app.example.com'],
    loginRateLimit: 10
  });

  assert.equal(app.get('trust proxy'), 2);
});

test('disables public customer registration in production', async () => {
  const app = createApp({
    nodeEnv: 'production',
    corsOrigins: ['https://app.example.com'],
    loginRateLimit: 10,
    rateLimitStoreFactory: () => new rateLimit.MemoryStore()
  });

  test('allows the deployed frontend origin in production', async () => {
    const app = createApp({
      nodeEnv: 'production',
      corsOrigins: ['https://jmma-mt-frontend.vercel.app'],
      loginRateLimit: 10,
      rateLimitStoreFactory: () => new rateLimit.MemoryStore()
    });
    const response = await request(app)
      .get('/health/live')
      .set('Origin', 'https://jmma-mt-frontend.vercel.app');

    assert.equal(response.status, 200);
    assert.equal(response.headers['access-control-allow-origin'], 'https://jmma-mt-frontend.vercel.app');
  });

  const response = await request(app)
    .post('/api/v1/auth/register')
    .send({ name: 'Customer', email: 'customer@example.com', password: 'a-secure-password' });

  assert.equal(response.status, 404);
  assert.equal(response.body.error.code, 'NOT_FOUND');
});

test('reports the API as not ready while MongoDB is disconnected', async () => {
  const app = createApp({
    nodeEnv: 'test',
    corsOrigins: [],
    loginRateLimit: 10
  });
  const originalReadyState = mongoose.connection.readyState;
  mongoose.connection.readyState = 0;

  try {
    const response = await request(app).get('/health');

    assert.equal(response.status, 503);
    assert.equal(response.body.status, 'not_ready');
    assert.equal(response.body.database, 'disconnected');
  } finally {
    mongoose.connection.readyState = originalReadyState;
  }
});

test('limits password-reset requests independently of the general API limit', async () => {
  const app = createApp({
    nodeEnv: 'test',
    corsOrigins: [],
    loginRateLimit: 10
  });

  test('limits two-factor verification independently of the general API limit', async () => {
    const app = createApp({
      nodeEnv: 'test',
      corsOrigins: [],
      loginRateLimit: 10
    });
    const statuses = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      const response = await request(app)
        .post('/api/v1/auth/two-factor/verify')
        .send({ challenge: 'invalid', code: '000000' });
      statuses.push(response.status);
    }
    assert.deepEqual(statuses, [...Array(10).fill(401), 429]);
  });
  const statuses = [];

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const response = await request(app)
      .post('/api/v1/auth/password-reset/request')
      .send({ email: '' });
    statuses.push(response.status);
  }

  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
});

test('reports readiness only after MongoDB responds to a ping', async () => {
  const app = createApp({
    nodeEnv: 'test',
    corsOrigins: [],
    loginRateLimit: 10
  });

  await withConnection({
    admin: () => ({ command: async command => {
      assert.deepEqual(command, { ping: 1 });
      return { ok: 1 };
    } })
  }, async () => {
    const response = await request(app).get('/health');

    assert.equal(response.status, 200);
    assert.equal(response.body.status, 'ready');
    assert.equal(response.body.database, 'connected');
  });
});

test('bounds readiness checks when a MongoDB ping does not respond', async () => {
  const app = createApp({
    nodeEnv: 'test',
    corsOrigins: [],
    loginRateLimit: 10
  });

  await withConnection({
    admin: () => ({ command: async (_command, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Database ping aborted.')), { once: true });
    }) })
  }, async () => {
    const response = await request(app).get('/health').timeout({ response: 3500 });

    assert.equal(response.status, 503);
    assert.equal(response.body.status, 'not_ready');
    assert.equal(response.body.database, 'unavailable');
  });
});
