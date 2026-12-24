'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const AuditLog = require('../../src/models/AuditLog');
const AuthSession = require('../../src/models/AuthSession');
const User = require('../../src/models/User');
const Wallet = require('../../src/models/Wallet');
const authController = require('../../src/controllers/authController');
const userController = require('../../src/controllers/userController');
const errorHandler = require('../../src/middleware/errorHandler');
const { requireApprovedAccount } = require('../../src/middleware/auth');

function mockTransaction(t) {
  const previousReadyState = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  t.after(() => { mongoose.connection.readyState = previousReadyState; });
  t.mock.method(mongoose, 'startSession', async () => ({
    withTransaction: async work => work(),
    endSession: async () => {}
  }));
}

test('admin-created members can sign in and change their password while awaiting approval', async t => {
  mockTransaction(t);
  const password = 'short1!12345';
  const changedPassword = 'a-different-member-password';
  let walletCreateOptions;
  let revokedSessionFilter;
  let revokedSessionOptions;
  const user = {
    _id: '507f1f77bcf86cd799439011',
    id: '507f1f77bcf86cd799439011',
    name: 'New Agent',
    email: 'agent@example.com',
    role: 'AGENT',
    permissions: [],
    status: 'PENDING',
    invitationAccepted: true,
    refreshTokenVersion: 0,
    verifyPassword: async value => bcrypt.compare(value, user.passwordHash),
    save: async () => {}
  };
  let created;
  t.mock.method(User, 'create', async ([document]) => {
    Object.assign(user, document, { createdAt: new Date() });
    created = user;
    return [user];
  });
  t.mock.method(User, 'findOne', filter => filter.email
    ? { select: async () => user }
    : { select: () => ({ session: async () => user }) });
  t.mock.method(User, 'findById', () => ({
    select: () => ({ session: async () => user })
  }));
  t.mock.method(User, 'findOneAndUpdate', async (_filter, update) => {
    Object.assign(user, update.$set);
    for (const key of Object.keys(update.$unset || {})) delete user[key];
    return user;
  });
  t.mock.method(Wallet, 'create', async (_documents, options) => {
    walletCreateOptions = options;
    return [];
  });
  t.mock.method(AuditLog, 'create', async () => []);
  t.mock.method(AuthSession, 'updateMany', async (filter, _update, options) => {
    revokedSessionFilter = filter;
    revokedSessionOptions = options;
    return { modifiedCount: 1 };
  });

  const config = {
    accessSecret: 'test-access-secret-at-least-32-characters',
    refreshSecret: 'test-refresh-secret-at-least-32-characters',
    accessMinutes: 15,
    refreshDays: 30,
    bcryptRounds: 4
  };
  const app = express();
  app.use(express.json());
  app.post('/users', (req, res, next) => {
    req.user = { id: '507f191e810c19729de860ea', role: 'SUPER_ADMIN' };
    return userController({ bcryptRounds: 4 }).createUser(req, res, next);
  });
  app.post('/change-password', (req, res, next) => {
    req.user = { _id: user._id, id: user.id };
    return authController(config).changePassword(req, res, next);
  });
  app.post('/accept-invitation', authController(config).acceptInvitation);
  app.post('/login', authController(config).login);
  app.use(errorHandler);

  const createdResponse = await request(app).post('/users').send({
    name: user.name,
    email: user.email,
    role: user.role,
    password
  });
  assert.equal(createdResponse.status, 201, JSON.stringify(createdResponse.body));
  assert.equal(walletCreateOptions?.session !== undefined, true);
  assert.equal(walletCreateOptions?.ordered, true);
  assert.equal(createdResponse.body.data.status, 'PENDING');
  assert.equal(createdResponse.body.data.invitationToken, undefined);
  assert.equal(created.invitationAccepted, true);
  assert.equal(user.invitationAccepted, true);
  assert.equal(user.status, 'PENDING');
  assert.equal(await bcrypt.compare(password, user.passwordHash), true);

  const loginResponse = await request(app).post('/login').send({ email: user.email, password });
  assert.equal(loginResponse.status, 200);
  assert.equal(loginResponse.body.data.user.status, 'PENDING');
  assert.equal(typeof loginResponse.body.data.accessToken, 'string');

  const unchangedResponse = await request(app).post('/change-password').send({
    currentPassword: password,
    newPassword: password
  });
  assert.equal(unchangedResponse.status, 400);
  assert.equal(unchangedResponse.body.error.code, 'PASSWORD_UNCHANGED');

  const changeResponse = await request(app).post('/change-password').send({
    currentPassword: password,
    newPassword: changedPassword
  });
  assert.equal(changeResponse.status, 200);
  assert.equal(changeResponse.body.data.accountActivated, true);
  assert.equal(changeResponse.body.data.status, 'ACTIVE');
  assert.equal(user.status, 'ACTIVE');
  assert.equal(await bcrypt.compare(changedPassword, user.passwordHash), true);
  assert.deepEqual(revokedSessionFilter, {
    user: user._id,
    revokedAt: { $exists: false }
  });
  assert.equal(revokedSessionOptions?.session !== undefined, true);

  const shortUnicodeChange = await request(app).post('/change-password').send({
    currentPassword: changedPassword,
    newPassword: '😀'.repeat(6)
  });
  assert.equal(shortUnicodeChange.status, 400);
});

test('pending accounts are blocked from transaction routes until administrator approval', async () => {
  const app = express();
  app.post('/transaction', (req, _res, next) => {
    req.user = { status: req.get('x-account-status') };
    return next();
  }, requireApprovedAccount, (_req, res) => res.sendStatus(204));
  app.use(errorHandler);

  const pending = await request(app).post('/transaction').set('x-account-status', 'PENDING');
  assert.equal(pending.status, 403);
  assert.equal(pending.body.error.code, 'ACCOUNT_PENDING_APPROVAL');

  const approved = await request(app).post('/transaction').set('x-account-status', 'ACTIVE');
  assert.equal(approved.status, 204);
});
