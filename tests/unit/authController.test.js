const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const User = require('../../src/models/User');
const AuditLog = require('../../src/models/AuditLog');
const errorHandler = require('../../src/middleware/errorHandler');
const authController = require('../../src/controllers/authController');

test('password-reset requests return the same response when delivery fails for an active account', async (t) => {
  const activeUser = {
    id: '507f1f77bcf86cd799439011',
    email: 'active@example.com',
    status: 'ACTIVE',
    save: async () => {}
  };
  let deliveredPayload;
  t.mock.method(User, 'findOne', (filter) => ({
    select: async () => filter.email === activeUser.email ? activeUser : null
  }));
  t.mock.method(AuditLog, 'create', async () => []);
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    deliveredPayload = JSON.parse(options.body);
    return { ok: false };
  });
  t.mock.method(console, 'warn', () => {});

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.requestId = 'reset-test';
    next();
  });
  app.post('/password-reset/request', authController({
    nodeEnv: 'production',
    passwordResetWebhookUrl: 'https://reset.example.test'
  }).requestPasswordReset);
  app.use(errorHandler);

  const [active, unknown] = await Promise.all([
    request(app).post('/password-reset/request').set('Accept-Language', 'es').send({ email: activeUser.email }),
    request(app).post('/password-reset/request').send({ email: 'unknown@example.com' })
  ]);

  assert.equal(active.status, 200);
  assert.equal(unknown.status, 200);
  assert.deepEqual(active.body, unknown.body);
  assert.equal(active.body.data, undefined);
  assert.equal(deliveredPayload.language, 'es');
});

test('password-reset requests deliver localized email through Resend without exposing the token in the response', async (t) => {
  const activeUser = {
    id: '507f1f77bcf86cd799439011',
    email: 'active@example.com',
    status: 'ACTIVE',
    save: async () => {}
  };
  let deliveredRequest;
  t.mock.method(User, 'findOne', (filter) => ({
    select: async () => filter.email === activeUser.email ? activeUser : null
  }));
  t.mock.method(AuditLog, 'create', async () => []);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    deliveredRequest = { url, options, payload: JSON.parse(options.body) };
    return { ok: true };
  });

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.requestId = 'reset-resend-test';
    next();
  });
  app.post('/password-reset/request', authController({
    nodeEnv: 'production',
    resendApiKey: 're_test_key',
    passwordResetFromEmail: 'security@example.com'
  }).requestPasswordReset);
  app.use(errorHandler);

  const [active, unknown] = await Promise.all([
    request(app).post('/password-reset/request').set('Accept-Language', 'es').send({ email: activeUser.email }),
    request(app).post('/password-reset/request').send({ email: 'unknown@example.com' })
  ]);

  assert.equal(active.status, 200);
  assert.equal(unknown.status, 200);
  assert.deepEqual(active.body, unknown.body);
  assert.equal(active.body.data, undefined);
  assert.equal(deliveredRequest.url, 'https://api.resend.com/emails');
  assert.equal(deliveredRequest.options.headers.authorization, 'Bearer re_test_key');
  assert.deepEqual(deliveredRequest.payload.to, [activeUser.email]);
  assert.equal(deliveredRequest.payload.from, 'security@example.com');
  assert.match(deliveredRequest.payload.subject, /restablece tu contraseña/i);
  assert.match(deliveredRequest.payload.text, /código de restablecimiento/i);
  assert.match(deliveredRequest.payload.text, /[a-f0-9]{64}/);
});

test('pending accounts can request password recovery without being activated', async (t) => {
  const pendingUser = {
    id: '507f1f77bcf86cd799439012',
    email: 'pending@example.com',
    status: 'PENDING',
    save: async () => {}
  };
  let deliveredPayload;
  t.mock.method(User, 'findOne', (filter) => ({
    select: async () => filter.email === pendingUser.email ? pendingUser : null
  }));
  t.mock.method(AuditLog, 'create', async () => []);
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    deliveredPayload = JSON.parse(options.body);
    return { ok: true };
  });

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.requestId = 'pending-reset-test'; next(); });
  app.post('/password-reset/request', authController({
    nodeEnv: 'production',
    passwordResetWebhookUrl: 'https://reset.example.test'
  }).requestPasswordReset);
  app.use(errorHandler);

  const response = await request(app).post('/password-reset/request').send({ email: pendingUser.email });
  assert.equal(response.status, 200);
  assert.equal(deliveredPayload.email, pendingUser.email);
  assert.equal(deliveredPayload.token.length, 64);
  assert.equal(pendingUser.status, 'PENDING');
});

test('password-reset requests return an explicit service-unavailable response when production delivery is not configured', async (t) => {
  t.mock.method(console, 'error', () => {});
  const app = express();
  app.use(express.json());
  app.post('/password-reset/request', authController({ nodeEnv: 'production' }).requestPasswordReset);
  app.use(errorHandler);

  const [active, unknown] = await Promise.all([
    request(app).post('/password-reset/request').send({ email: 'active@example.com' }),
    request(app).post('/password-reset/request').send({ email: 'unknown@example.com' })
  ]);

  assert.equal(active.status, 503);
  assert.equal(unknown.status, 503);
  assert.deepEqual(active.body, unknown.body);
  assert.match(active.body.error.message, /temporarily unavailable/i);
});
