const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const User = require('../../src/models/User');
const AuditLog = require('../../src/models/AuditLog');
const authController = require('../../src/controllers/authController');
const userController = require('../../src/controllers/userController');
const errorHandler = require('../../src/middleware/errorHandler');
const { requireApprovedAccount } = require('../../src/middleware/auth');

function mockTransaction(t) {
  const previousReadyState = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  t.after(() => { mongoose.connection.readyState = previousReadyState; });
  t.mock.method(mongoose, 'startSession', () => ({
    withTransaction: async work => work(),
    endSession: async () => {}
  }));
}

function createApp(handler, path, actor) {
  const app = express();
  app.use(express.json());
  if (actor) app.use((req, _res, next) => { req.user = actor; next(); });
  app.post(path, handler);
  app.use(errorHandler);
  return app;
}

test('creating a member requires an admin-provided initial password', async t => {
  const actor = { id: '507f1f77bcf86cd799439011', _id: '507f1f77bcf86cd799439011', role: 'SUPER_ADMIN' };
  t.mock.method(User, 'create', async () => assert.fail('Invalid member creation must not reach persistence'));

  const response = await request(createApp(
    userController({ bcryptRounds: 4 }).createUser,
    '/users',
    actor
  )).post('/users').send({
    name: 'New Agent',
    email: 'Agent@Example.com',
    role: 'AGENT'
  });

  assert.equal(response.status, 400);
  assert.match(response.body.error.message, /password/i);

  const shortUnicodePassword = await request(createApp(
    userController({ bcryptRounds: 4 }).createUser,
    '/users',
    actor
  )).post('/users').send({
    name: 'New Agent',
    email: 'Agent@Example.com',
    role: 'AGENT',
    password: '😀'.repeat(6)
  });
  assert.equal(shortUnicodePassword.status, 400);
});

test('member creation reports duplicate email and invalid phone precisely', async t => {
  mockTransaction(t);
  const actor = { id: '507f1f77bcf86cd799439011', _id: '507f1f77bcf86cd799439011', role: 'SUPER_ADMIN' };
  t.mock.method(User, 'create', async () => {
    const duplicate = new Error('duplicate key');
    duplicate.code = 11000;
    throw duplicate;
  });

  const duplicateResponse = await request(createApp(
    userController({ bcryptRounds: 4 }).createUser,
    '/users',
    actor
  )).post('/users').send({
    name: 'Existing Member',
    email: 'existing@example.com',
    role: 'CUSTOMER',
    password: 'temp123456789'
  });
  assert.equal(duplicateResponse.status, 409);
  assert.equal(duplicateResponse.body.error.code, 'DUPLICATE_EMAIL');

  const phoneResponse = await request(createApp(
    userController({ bcryptRounds: 4 }).createUser,
    '/users',
    actor
  )).post('/users').send({
    name: 'Phone Member',
    email: 'phone@example.com',
    phone: '+220 CALL ME',
    role: 'AGENT',
    password: 'temp123456789'
  });
  assert.equal(phoneResponse.status, 400);
});

test('accepting an invitation sets the password but awaits administrator approval', async t => {
  mockTransaction(t);
  const token = 'a'.repeat(43);
  const acceptedUser = { id: '507f191e810c19729de860ea', name: 'New Agent', email: 'agent@example.com', role: 'AGENT' };
  let query;
  let update;
  t.mock.method(User, 'findOneAndUpdate', async (filter, changes) => {
    query = filter;
    update = changes;
    return acceptedUser;
  });
  t.mock.method(AuditLog, 'create', async () => []);

  const response = await request(createApp(
    authController({ bcryptRounds: 4 }).acceptInvitation,
    '/auth/invitations/accept'
  )).post('/auth/invitations/accept').send({ token, newPassword: 'a-secure-password-123' });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.email, acceptedUser.email);
  assert.equal(query.status, 'PENDING');
  assert.equal(query.invitationAccepted, false);
  assert.equal(query.invitationTokenHash, crypto.createHash('sha256').update(token).digest('hex'));
  assert.equal(update.$set.status, undefined);
  assert.equal(update.$set.invitationAccepted, true);
  assert.equal(update.$unset.invitationTokenHash, 1);
});

test('reissuing a pending invitation replaces the prior token', async t => {
  mockTransaction(t);
  const invitedUser = { id: '507f191e810c19729de860ea', name: 'New Agent', email: 'agent@example.com', role: 'AGENT', status: 'PENDING' };
  let filter;
  let changes;
  t.mock.method(User, 'findOneAndUpdate', async (query, update) => {
    filter = query;
    changes = update;
    return invitedUser;
  });
  t.mock.method(AuditLog, 'create', async () => []);

  const response = await request(createApp(
    userController({}).resendInvitation,
    '/users/:id/invitation',
    { id: '507f1f77bcf86cd799439011', _id: '507f1f77bcf86cd799439011', role: 'ADMIN' }
  )).post('/users/507f191e810c19729de860ea/invitation');

  assert.equal(response.status, 200);
  assert.equal(filter.status.$in.includes('PENDING'), true);
  assert.equal(filter.status.$in.includes('DISABLED'), true);
  assert.equal(filter.invitationAccepted, false);
  assert.equal(changes.$set.status, 'PENDING');
  assert.match(response.body.data.invitationToken, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(changes.$set.invitationTokenHash, crypto.createHash('sha256').update(response.body.data.invitationToken).digest('hex'));
});

test('expired or already-used invitation tokens are rejected', async t => {
  mockTransaction(t);
  t.mock.method(User, 'findOneAndUpdate', async () => null);

  const response = await request(createApp(
    authController({ bcryptRounds: 4 }).acceptInvitation,
    '/auth/invitations/accept'
  )).post('/auth/invitations/accept').send({ token: 'b'.repeat(43), newPassword: 'a-secure-password-123' });

  assert.equal(response.status, 400);
  assert.match(response.body.error.message, /invalid, expired or already used/i);
});

test('pending invitation accounts cannot sign in', async t => {
  let passwordChecked = false;
  const candidate = {
    status: 'PENDING',
    invitationAccepted: false,
    verifyPassword: async () => { passwordChecked = true; return true; }
  };
  t.mock.method(User, 'findOne', () => ({ select: async () => candidate }));

  const response = await request(createApp(
    authController({}).login,
    '/auth/login'
  )).post('/auth/login').send({ email: 'agent@example.com', password: 'a-secure-password-123' });

  assert.equal(response.status, 401);
  assert.equal(passwordChecked, false);
});

test('accepted pending members can sign in but remain pending administrator approval', async t => {
  mockTransaction(t);
  const member = {
    _id: '507f191e810c19729de860ea',
    id: '507f191e810c19729de860ea',
    name: 'New Agent',
    email: 'agent@example.com',
    role: 'AGENT',
    status: 'PENDING',
    invitationAccepted: true,
    permissions: [],
    refreshTokenVersion: 0,
    verifyPassword: async () => true,
    save: async () => {}
  };
  t.mock.method(User, 'findOne', filter => filter.email
    ? { select: async () => member }
    : { select: () => ({ session: async () => member }) });
  t.mock.method(AuditLog, 'create', async () => []);

  const response = await request(createApp(
    authController({
      accessSecret: 'a'.repeat(32),
      refreshSecret: 'b'.repeat(32),
      accessMinutes: 15,
      refreshDays: 30,
      bcryptRounds: 4
    }).login,
    '/auth/login'
  )).post('/auth/login').send({ email: member.email, password: 'a-secure-password-123' });

  assert.equal(response.status, 200);
  assert.equal(response.body.data.user.status, 'PENDING');
  assert.ok(response.body.data.accessToken);
});

test('pending accounts cannot access business APIs until approved', async () => {
  const pendingResponse = await request(createApp(
    (req, res, next) => requireApprovedAccount(req, res, next),
    '/business',
    { status: 'PENDING' }
  )).post('/business');

  assert.equal(pendingResponse.status, 403);
  assert.equal(pendingResponse.body.error.code, 'ACCOUNT_PENDING_APPROVAL');
});

test('administrator approval cannot bypass invitation acceptance', async t => {
  mockTransaction(t);
  const member = {
    _id: '507f191e810c19729de860ea',
    id: '507f191e810c19729de860ea',
    role: 'AGENT',
    status: 'PENDING',
    invitationAccepted: false,
    save: async () => assert.fail('An unaccepted invitation must not be activated')
  };
  t.mock.method(User, 'findById', () => ({
    select: () => ({ session: async () => member })
  }));

  const response = await request(createApp(
    userController({}).updateUserStatus,
    '/users/:id/status',
    { id: '507f1f77bcf86cd799439011', role: 'SUPER_ADMIN' }
  )).post('/users/507f191e810c19729de860ea/status')
    .send({ status: 'ACTIVE', reason: 'Approve new member' });

  assert.equal(response.status, 409);
  assert.equal(response.body.error.code, 'INVITATION_ACCEPTANCE_REQUIRED');
});

test('administrator cannot activate a disabled invitation that has not been accepted', async t => {
  mockTransaction(t);
  const member = {
    _id: '507f191e810c19729de860ea',
    id: '507f191e810c19729de860ea',
    role: 'CUSTOMER',
    status: 'DISABLED',
    invitationAccepted: false,
    save: async () => assert.fail('An unaccepted invitation must not be activated')
  };
  t.mock.method(User, 'findById', () => ({
    select: () => ({ session: async () => member })
  }));

  const app = createApp(
    userController({}).updateUserStatus,
    '/users/:id/status',
    { id: '507f1f77bcf86cd799439011', role: 'SUPER_ADMIN' }
  );
  for (const status of ['ACTIVE', 'SUSPENDED']) {
    const response = await request(app).post('/users/507f191e810c19729de860ea/status')
      .send({ status, reason: 'Reactivate member' });
    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, 'INVITATION_ACCEPTANCE_REQUIRED');
  }
});

test('legacy disabled accounts without an invitation flag can be reactivated', async t => {
  mockTransaction(t);
  const member = {
    _id: '507f191e810c19729de860ea',
    id: '507f191e810c19729de860ea',
    role: 'CUSTOMER',
    status: 'DISABLED',
    save: async () => {}
  };
  t.mock.method(User, 'findById', () => ({
    select: () => ({ session: async () => member })
  }));
  t.mock.method(AuditLog, 'create', async () => []);

  const response = await request(createApp(
    userController({}).updateUserStatus,
    '/users/:id/status',
    { id: '507f1f77bcf86cd799439011', role: 'SUPER_ADMIN' }
  )).post('/users/507f191e810c19729de860ea/status')
    .send({ status: 'ACTIVE', reason: 'Reactivate legacy account' });

  assert.equal(response.status, 200);
  assert.equal(member.status, 'ACTIVE');
});

test('administrator cannot approve a pending member after invitation acceptance', async t => {
  mockTransaction(t);
  const member = {
    _id: '507f191e810c19729de860ea',
    id: '507f191e810c19729de860ea',
    role: 'CUSTOMER',
    status: 'PENDING',
    invitationAccepted: true,
    save: async () => {}
  };
  t.mock.method(User, 'findById', () => ({
    select: () => ({ session: async () => member })
  }));
  t.mock.method(AuditLog, 'create', async () => []);

  const response = await request(createApp(
    userController({}).updateUserStatus,
    '/users/:id/status',
    { id: '507f1f77bcf86cd799439011', role: 'SUPER_ADMIN' }
  )).post('/users/507f191e810c19729de860ea/status')
    .send({ status: 'ACTIVE', reason: 'Approve accepted member' });

  assert.equal(response.status, 409);
  assert.equal(response.body.error.code, 'MEMBER_SELF_ACTIVATION_REQUIRED');
  assert.equal(member.status, 'PENDING');
});
