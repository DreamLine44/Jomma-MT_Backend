'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const AuditLog = require('../../src/models/AuditLog');
const User = require('../../src/models/User');
const userController = require('../../src/controllers/userController');
const errorHandler = require('../../src/middleware/errorHandler');

const actor = {
  id: '507f1f77bcf86cd799439011',
  _id: '507f1f77bcf86cd799439011',
  role: 'SUPER_ADMIN'
};

function mockTransaction(t) {
  const previousReadyState = mongoose.connection.readyState;
  mongoose.connection.readyState = 1;
  t.after(() => { mongoose.connection.readyState = previousReadyState; });
  t.mock.method(mongoose, 'startSession', async () => ({
    withTransaction: async work => work(),
    endSession: async () => {}
  }));
}

function appFor(method, path, handler) {
  const app = express();
  app.use(express.json());
  app[method](path, (req, _res, next) => {
    req.user = actor;
    next();
  }, handler);
  app.use(errorHandler);
  return app;
}

test('pending member list is independently filterable and paginated', async t => {
  let filter;
  let skip;
  let limit;
  t.mock.method(User, 'find', query => {
    filter = query;
    return {
      select() {
        return {
          sort() {
            return {
              skip(value) {
                skip = value;
                return {
                  limit(value) {
                    limit = value;
                    return Promise.resolve([{ _id: 'pending-1', status: 'PENDING' }]);
                  }
                };
              }
            };
          }
        };
      }
    };
  });
  t.mock.method(User, 'countDocuments', async query => {
    assert.deepEqual(query, filter);
    return 31;
  });

  const response = await request(appFor(
    'get',
    '/users',
    userController({}).listUsers
  )).get('/users?status=PENDING&page=2&limit=10');

  assert.equal(response.status, 200);
  assert.deepEqual(filter, { status: 'PENDING' });
  assert.equal(skip, 10);
  assert.equal(limit, 10);
  assert.deepEqual(response.body.pagination, { page: 2, limit: 10, total: 31 });
});

test('editing a pending member updates only contact details, revokes sessions and records the change', async t => {
  mockTransaction(t);
  let audited;
  let saved = false;
  const member = {
    _id: '507f191e810c19729de860ea',
    id: '507f191e810c19729de860ea',
    name: 'Old Name',
    email: 'old@example.com',
    phone: '+220 1234567',
    role: 'AGENT',
    status: 'PENDING',
    invitationAccepted: false,
    invitationTokenHash: 'old-invitation-hash',
    invitationExpiresAt: new Date(),
    refreshTokenVersion: 3,
    refreshTokenHash: 'old-refresh-hash',
    refreshTokenExpiresAt: new Date(),
    save: async () => { saved = true; }
  };
  t.mock.method(User, 'findById', () => ({
    select: () => ({ session: async () => member })
  }));
  t.mock.method(AuditLog, 'create', async ([entry]) => { audited = entry; return []; });

  const response = await request(appFor(
    'patch',
    '/users/:id',
    userController({}).updatePendingUser
  )).patch('/users/507f191e810c19729de860ea').send({
    name: '  Updated Name ',
    email: ' UPDATED@EXAMPLE.COM ',
    phone: '',
    reason: 'Corrected member details'
  });

  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(saved, true);
  assert.equal(member.name, 'Updated Name');
  assert.equal(member.email, 'updated@example.com');
  assert.equal(member.phone, undefined);
  assert.equal(member.role, 'AGENT');
  assert.equal(member.status, 'PENDING');
  assert.equal(member.refreshTokenVersion, 4);
  assert.equal(member.refreshTokenHash, undefined);
  assert.equal(member.refreshTokenExpiresAt, undefined);
  assert.equal(member.invitationTokenHash, undefined);
  assert.equal(member.invitationExpiresAt, undefined);
  assert.equal(audited.action, 'USER_PENDING_DETAILS_UPDATED');
  assert.equal(audited.reason, 'Corrected member details');
  assert.equal(response.body.data.invitationNeedsResend, true);
  assert.equal(response.body.data.status, 'PENDING');
});

test('pending member edit reports a duplicate email precisely', async t => {
  mockTransaction(t);
  const member = {
    _id: '507f191e810c19729de860ea',
    id: '507f191e810c19729de860ea',
    name: 'Old Name',
    email: 'old@example.com',
    role: 'AGENT',
    status: 'PENDING',
    invitationAccepted: false,
    refreshTokenVersion: 1,
    save: async () => {
      const duplicate = new Error('duplicate key');
      duplicate.code = 11000;
      throw duplicate;
    }
  };
  t.mock.method(User, 'findById', () => ({
    select: () => ({ session: async () => member })
  }));

  const response = await request(appFor(
    'patch',
    '/users/:id',
    userController({}).updatePendingUser
  )).patch('/users/507f191e810c19729de860ea').send({
    name: 'Updated Name',
    email: 'existing@example.com',
    phone: '',
    reason: 'Corrected member email'
  });

  assert.equal(response.status, 409);
  assert.equal(response.body.error.code, 'DUPLICATE_EMAIL');
});

test('pending member edit rejects attempts to change password or role', async t => {
  t.mock.method(User, 'findById', () => assert.fail('Invalid fields must be rejected before database access'));
  const response = await request(appFor(
    'patch',
    '/users/:id',
    userController({}).updatePendingUser
  )).patch('/users/507f191e810c19729de860ea').send({
    name: 'Updated Name',
    email: 'updated@example.com',
    password: 'some-password',
    reason: 'Corrected member details'
  });

  assert.equal(response.status, 400);
});

test('active accounts cannot be changed through the pending member editor', async t => {
  mockTransaction(t);
  let saved = false;
  const member = {
    _id: '507f191e810c19729de860ea',
    id: '507f191e810c19729de860ea',
    name: 'Active Member',
    email: 'active@example.com',
    role: 'CUSTOMER',
    status: 'ACTIVE',
    save: async () => { saved = true; }
  };
  t.mock.method(User, 'findById', () => ({
    select: () => ({ session: async () => member })
  }));

  const response = await request(appFor(
    'patch',
    '/users/:id',
    userController({}).updatePendingUser
  )).patch('/users/507f191e810c19729de860ea').send({
    name: 'Updated Member',
    email: 'updated@example.com',
    reason: 'Corrected member details'
  });

  assert.equal(response.status, 409);
  assert.equal(response.body.error.code, 'MEMBER_NOT_PENDING');
  assert.equal(saved, false);
});

test('an accepted pending member can be cancelled without deleting their account record', async t => {
  mockTransaction(t);
  let saved = false;
  const member = {
    _id: '507f191e810c19729de860ea',
    id: '507f191e810c19729de860ea',
    role: 'CUSTOMER',
    status: 'PENDING',
    invitationAccepted: true,
    refreshTokenVersion: 2,
    refreshTokenHash: 'pending-refresh-hash',
    save: async () => { saved = true; }
  };
  t.mock.method(User, 'findById', () => ({
    select: () => ({ session: async () => member })
  }));
  t.mock.method(AuditLog, 'create', async () => []);

  const response = await request(appFor(
    'patch',
    '/users/:id/status',
    userController({}).updateUserStatus
  )).patch('/users/507f191e810c19729de860ea/status').send({
    status: 'DISABLED',
    reason: 'Member request cancelled'
  });

  assert.equal(response.status, 200);
  assert.equal(saved, true);
  assert.equal(response.body.data.status, 'DISABLED');
  assert.equal(member.status, 'DISABLED');
  assert.equal(member.refreshTokenVersion, 3);
  assert.equal(member.refreshTokenHash, undefined);
});
