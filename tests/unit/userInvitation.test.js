const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const User = require('../../src/models/User');
const Wallet = require('../../src/models/Wallet');
const AuditLog = require('../../src/models/AuditLog');
const userController = require('../../src/controllers/userController');
const authController = require('../../src/controllers/authController');

function mockTransaction(t) {
  const originalReadyState = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  t.after(() => {
    mongoose.connection.readyState = originalReadyState;
  });
  t.mock.method(mongoose, 'startSession', async () => ({
    withTransaction: async work => work(),
    endSession: async () => {}
  }));
}

function response() {
  return {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

function invoke(handler, req, res) {
  return handler(req, res, error => {
    if (error) throw error;
  });
}

test('creating a team agent persists a pending account and its wallets, returning only a hashed-token-backed invitation', async t => {
  mockTransaction(t);
  let inserted;
  let wallets;
  let auditRecord;
  t.mock.method(User, 'create', async documents => {
    inserted = documents[0];
    return [{ ...inserted, _id: '507f1f77bcf86cd799439011', id: '507f1f77bcf86cd799439011', createdAt: new Date() }];
  });
  t.mock.method(Wallet, 'create', async documents => {
    wallets = documents;
    return documents;
  });
  t.mock.method(AuditLog, 'create', async ([record]) => {
    auditRecord = record;
    return [];
  });

  const res = response();
  await invoke(userController({ bcryptRounds: 4 }).createUser, {
    body: { name: ' New Agent ', email: 'AGENT@example.com', role: 'AGENT' },
    user: { id: '507f191e810c19729de860ea', role: 'SUPER_ADMIN' },
    ip: '127.0.0.1'
  }, res);

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.data.status, 'PENDING');
  assert.equal(inserted.name, 'New Agent');
  assert.equal(inserted.email, 'agent@example.com');
  assert.equal(inserted.invitationAccepted, false);
  assert.match(inserted.passwordHash, /^\$2[aby]\$/);
  assert.equal(wallets.length, 3);
  assert.ok(wallets.every(wallet => String(wallet.agent) === res.body.data.id));
  assert.match(res.body.data.invitationToken, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(inserted.invitationTokenHash, crypto.createHash('sha256').update(res.body.data.invitationToken).digest('hex'));
  assert.equal(auditRecord.action, 'USER_INVITED');
  assert.equal(JSON.stringify(auditRecord).includes(res.body.data.invitationToken), false);
});

test('accepting a team invitation activates the account and consumes its token', async t => {
  mockTransaction(t);
  const token = crypto.randomBytes(32).toString('base64url');
  let filter;
  let update;
  let auditRecord;
  t.mock.method(User, 'findOneAndUpdate', async (query, changes) => {
    filter = query;
    update = changes;
    return { id: '507f1f77bcf86cd799439011', name: 'New Agent', email: 'agent@example.com', role: 'AGENT' };
  });
  t.mock.method(AuditLog, 'create', async ([record]) => {
    auditRecord = record;
    return [];
  });

  const res = response();
  await invoke(authController({ bcryptRounds: 4 }).acceptInvitation, {
    body: { token, newPassword: 'a-strong-member-password' },
    ip: '127.0.0.1'
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.email, 'agent@example.com');
  assert.equal(filter.status, 'PENDING');
  assert.equal(filter.invitationAccepted, false);
  assert.equal(filter.invitationTokenHash, crypto.createHash('sha256').update(token).digest('hex'));
  assert.ok(filter.invitationExpiresAt.$gt instanceof Date);
  assert.equal(update.$set.status, 'ACTIVE');
  assert.equal(update.$set.invitationAccepted, true);
  assert.equal(await bcrypt.compare('a-strong-member-password', update.$set.passwordHash), true);
  assert.equal(update.$unset.invitationTokenHash, 1);
  assert.equal(update.$unset.invitationExpiresAt, 1);
  assert.equal(auditRecord.action, 'USER_INVITATION_ACCEPTED');
});

test('manual activation cannot bypass acceptance of a pending invitation', async t => {
  mockTransaction(t);
  const user = {
    id: '507f1f77bcf86cd799439011',
    _id: '507f1f77bcf86cd799439011',
    role: 'AGENT',
    status: 'PENDING',
    invitationAccepted: false,
    save: async () => assert.fail('A pending account must not be saved as active')
  };
  t.mock.method(User, 'findById', () => ({
    select: () => ({ session: async () => user })
  }));

  await assert.rejects(
    invoke(userController({}).updateUserStatus, {
      params: { id: user.id },
      body: { status: 'ACTIVE', reason: 'Enable pending member' },
      user: { id: '507f191e810c19729de860ea', role: 'SUPER_ADMIN' }
    }, response()),
    error => error.code === 'INVITATION_ACCEPTANCE_REQUIRED'
  );
});
