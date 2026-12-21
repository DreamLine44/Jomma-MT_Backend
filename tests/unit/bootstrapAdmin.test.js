'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const mongoose = require('mongoose');
const User = require('../../src/models/User');
const AuditLog = require('../../src/models/AuditLog');
const { ensureEnvironmentSuperAdmin } = require('../../src/services/bootstrapAdmin');

const config = { bcryptRounds: 4 };
const envKeys = ['ADMI_EMAIL', 'ADMI_PASSWORD', 'ADMI_NAME', 'ADMIN_EMAIL', 'ADMIN_PASSWORD'];

function setCredentials(t, email, password) {
  const previous = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  t.after(() => {
    for (const key of envKeys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  for (const key of envKeys) delete process.env[key];
  process.env.ADMI_EMAIL = email;
  process.env.ADMI_PASSWORD = password;
}

function mockTransaction(t) {
  const previousReadyState = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  t.after(() => { mongoose.connection.readyState = previousReadyState; });
  t.mock.method(mongoose, 'startSession', async () => ({
    withTransaction: async work => work(),
    endSession: async () => {}
  }));
}

test('creates the first Super Admin with environment credentials but ignores environment name', async t => {
  setCredentials(t, 'admin@example.com', 'secure-initial-password-123');
  process.env.ADMI_NAME = 'Name must not be supplied from environment';
  let created;
  t.mock.method(User, 'findOne', () => ({ select: async () => null }));
  t.mock.method(User, 'create', async document => {
    created = document;
    return document;
  });

  const user = await ensureEnvironmentSuperAdmin(config);

  assert.equal(user.name, 'System Administrator');
  assert.equal(created.name, 'System Administrator');
  assert.equal(created.email, 'admin@example.com');
  assert.equal(await bcrypt.compare('secure-initial-password-123', created.passwordHash), true);
  assert.equal(typeof created.bootstrapCredentialHash, 'string');
});

test('pins existing account credentials without overwriting them on first upgrade', async t => {
  setCredentials(t, 'bootstrap@example.com', 'old-environment-password');
  const existing = { _id: 'admin-id', email: 'manually-updated@example.com' };
  let update;
  t.mock.method(User, 'findOne', () => ({ select: async () => existing }));
  t.mock.method(User, 'updateOne', async (filter, changes) => {
    update = { filter, changes };
    return { modifiedCount: 1 };
  });

  const result = await ensureEnvironmentSuperAdmin(config);

  assert.equal(result, existing);
  assert.deepEqual(update.filter, {
    _id: existing._id,
    role: 'SUPER_ADMIN',
    bootstrapCredentialHash: { $exists: false }
  });
  assert.equal(typeof update.changes.$set.bootstrapCredentialHash, 'string');
  assert.equal(update.changes.$set.email, undefined);
  assert.equal(update.changes.$set.passwordHash, undefined);
});

test('does not reapply unchanged deployment credentials after an administrator changes their password', async t => {
  setCredentials(t, 'admin@example.com', 'secure-initial-password-123');
  const fingerprint = await bcrypt.hash(
    crypto.createHash('sha256').update('admin@example.com\0secure-initial-password-123').digest('hex'),
    config.bcryptRounds
  );
  const existing = { _id: 'admin-id', email: 'admin@example.com', bootstrapCredentialHash: fingerprint };
  t.mock.method(User, 'findOne', () => ({ select: async () => existing }));
  t.mock.method(User, 'findOneAndUpdate', async () => assert.fail('Unchanged env credentials must not reset app-managed credentials'));

  const result = await ensureEnvironmentSuperAdmin(config);

  assert.equal(result, existing);
});

test('rotates Super Admin email and password, revokes sessions and records a secret-free audit event', async t => {
  mockTransaction(t);
  setCredentials(t, 'new-admin@example.com', 'secure-rotated-password-456');
  const previousFingerprint = await bcrypt.hash(
    crypto.createHash('sha256').update('old-admin@example.com\0old-password-123456').digest('hex'),
    config.bcryptRounds
  );
  const existing = { _id: '507f1f77bcf86cd799439011', email: 'old-admin@example.com', bootstrapCredentialHash: previousFingerprint };
  let updateFilter;
  let updateChanges;
  let audit;
  const updated = { ...existing, email: 'new-admin@example.com' };
  t.mock.method(User, 'findOne', () => ({ select: async () => existing }));
  t.mock.method(User, 'findOneAndUpdate', async (filter, changes) => {
    updateFilter = filter;
    updateChanges = changes;
    return updated;
  });
  t.mock.method(AuditLog, 'create', async ([entry]) => { audit = entry; return []; });
  const originalWarn = console.warn;
  console.warn = () => {};
  t.after(() => { console.warn = originalWarn; });

  const result = await ensureEnvironmentSuperAdmin(config);

  assert.equal(result, updated);
  assert.equal(updateFilter.email, undefined);
  assert.equal(updateChanges.$set.email, 'new-admin@example.com');
  assert.equal(await bcrypt.compare('secure-rotated-password-456', updateChanges.$set.passwordHash), true);
  assert.equal(await bcrypt.compare(
    crypto.createHash('sha256').update('new-admin@example.com\0secure-rotated-password-456').digest('hex'),
    updateChanges.$set.bootstrapCredentialHash
  ), true);
  assert.equal(updateChanges.$inc.refreshTokenVersion, 1);
  assert.deepEqual(Object.keys(updateChanges.$unset).sort(), [
    'passwordResetExpiresAt',
    'passwordResetHash',
    'refreshTokenExpiresAt',
    'refreshTokenHash'
  ]);
  assert.equal(audit.action, 'SUPER_ADMIN_CREDENTIALS_ROTATED');
  assert.equal(JSON.stringify(audit).includes('secure-rotated-password-456'), false);
});

test('rejects partial or weak emergency credential configuration', async t => {
  setCredentials(t, 'admin@example.com', 'short');
  t.mock.method(User, 'findOne', () => assert.fail('Invalid configuration must fail before database reads'));

  await assert.rejects(ensureEnvironmentSuperAdmin(config), /at least 12 characters/);
});

test('requires both emergency credentials when only the email is configured', async t => {
  setCredentials(t, 'admin@example.com', 'secure-initial-password-123');
  delete process.env.ADMI_PASSWORD;
  t.mock.method(User, 'findOne', () => assert.fail('Incomplete configuration must fail before database reads'));

  await assert.rejects(ensureEnvironmentSuperAdmin(config), /must both be configured/);
});
