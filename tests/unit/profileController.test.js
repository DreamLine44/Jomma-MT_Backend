'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const AuditLog = require('../../src/models/AuditLog');
const User = require('../../src/models/User');
const authController = require('../../src/controllers/authController');
const errorHandler = require('../../src/middleware/errorHandler');

function mockTransaction(t) {
  const previousReadyState = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  t.after(() => { mongoose.connection.readyState = previousReadyState; });
  t.mock.method(mongoose, 'startSession', async () => ({
    withTransaction: async work => work(),
    endSession: async () => {}
  }));
}

function createProfileApp(user) {
  const app = express();
  app.use(express.json());
  app.patch('/profile', (req, _res, next) => {
    req.user = user;
    next();
  }, authController({}).updateProfile);
  app.post('/activate', (req, _res, next) => {
    req.user = user;
    next();
  }, authController({}).activateAccount);
  app.use(errorHandler);
  return app;
}

test('authenticated user can edit their own display name and the change is audited', async t => {
  mockTransaction(t);
  let audit;
  let saved = false;
  const user = {
    _id: '507f191e810c19729de860ea',
    id: '507f191e810c19729de860ea',
    name: 'Old Name',
    email: 'member@example.com',
    phone: '+220 1234567',
    role: 'CUSTOMER',
    status: 'ACTIVE',
    permissions: [],
    save: async () => { saved = true; }
  };
  t.mock.method(User, 'findById', () => ({ session: async () => user }));
  t.mock.method(AuditLog, 'create', async ([entry]) => { audit = entry; return []; });

  const response = await request(createProfileApp(user)).patch('/profile').send({ name: '  New Name  ', phone: '  +220 7654321  ' });

  assert.equal(response.status, 200);
  assert.equal(saved, true);
  assert.equal(user.name, 'New Name');
  assert.equal(response.body.data.name, 'New Name');
  assert.equal(response.body.data.email, 'member@example.com');
  assert.equal(response.body.data.phone, '+220 7654321');
  assert.equal(user.phone, '+220 7654321');
  assert.equal(audit.action, 'USER_PROFILE_UPDATED');
  assert.deepEqual(audit.before, { name: 'Old Name', phone: '+220 1234567' });
  assert.deepEqual(audit.after, { name: 'New Name', phone: '+220 7654321' });
});

test('pending member can activate the account without changing password', async t => {
  mockTransaction(t);
  let audited;
  const user = {
    _id: '507f191e810c19729de860ea',
    id: '507f191e810c19729de860ea',
    name: 'Pending Member',
    email: 'pending@example.com',
    role: 'AGENT',
    permissions: [],
    status: 'PENDING',
    invitationAccepted: true,
    save: async () => {}
  };
  t.mock.method(User, 'findById', () => ({ select: () => ({ session: async () => user }) }));
  t.mock.method(AuditLog, 'create', async ([entry]) => { audited = entry; return []; });

  const response = await request(createProfileApp(user)).post('/activate');

  assert.equal(response.status, 200);
  assert.equal(user.status, 'ACTIVE');
  assert.equal(response.body.data.status, 'ACTIVE');
  assert.equal(audited.action, 'USER_ACCOUNT_ACTIVATED');
});

test('profile update rejects fields other than display name and phone', async t => {
  t.mock.method(User, 'findById', () => assert.fail('Unexpected fields must be rejected before persistence'));

  const response = await request(createProfileApp({
    _id: '507f191e810c19729de860ea',
    id: '507f191e810c19729de860ea'
  })).patch('/profile').send({ name: 'Member', role: 'SUPER_ADMIN' });

  assert.equal(response.status, 400);
});
