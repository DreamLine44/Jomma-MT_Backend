'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const User = require('../../src/models/User');
const AuthSession = require('../../src/models/AuthSession');
const AuditLog = require('../../src/models/AuditLog');
const authController = require('../../src/controllers/authController');
const errorHandler = require('../../src/middleware/errorHandler');

function mockTransaction(t) {
  const previousReadyState = mongoose.connection.readyState;
  const previousDb = Object.getOwnPropertyDescriptor(mongoose.connection, 'db');
  mongoose.connection.readyState = 1;
  Object.defineProperty(mongoose.connection, 'db', { configurable: true, value: {} });
  t.after(() => {
    mongoose.connection.readyState = previousReadyState;
    if (previousDb) Object.defineProperty(mongoose.connection, 'db', previousDb);
    else delete mongoose.connection.db;
  });
  t.mock.method(mongoose, 'startSession', async () => ({
    withTransaction: async work => work(),
    endSession: async () => {}
  }));
}

test('refreshing one session increments only that session version', async t => {
  mockTransaction(t);
  const userId = '507f1f77bcf86cd799439011';
  const refreshToken = 'a'.repeat(96);
  const digest = crypto.createHmac('sha256', 'refresh-secret-at-least-32-characters').update(refreshToken).digest('hex');
  const user = {
    id: userId,
    _id: userId,
    status: 'ACTIVE',
    refreshTokenVersion: 7,
    refreshTokenHash: 'legacy-hash',
    refreshTokenExpiresAt: new Date(Date.now() + 60000)
  };
  const authSession = {
    id: '507f191e810c19729de860ea',
    refreshTokenHash: digest,
    refreshTokenVersion: 2,
    userVersion: 7,
    revokedAt: undefined,
    expiresAt: new Date(Date.now() + 60000),
    save: async () => {}
  };
  t.mock.method(User, 'findById', () => ({
    select: () => ({ session: async () => user })
  }));
  t.mock.method(AuthSession, 'findOne', () => ({
    session: async () => authSession
  }));
  t.mock.method(AuditLog, 'create', async () => []);

  const app = express();
  app.use(express.json());
  app.post('/refresh', authController({
    refreshSecret: 'refresh-secret-at-least-32-characters',
    accessSecret: 'access-secret-at-least-32-characters',
    refreshDays: 30,
    accessMinutes: 15,
    bcryptRounds: 4
  }).refreshSession);
  app.use(errorHandler);

  const response = await request(app).post('/refresh').send({ userId, refreshToken });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(user.refreshTokenVersion, 7);
  assert.equal(authSession.refreshTokenVersion, 3);
  const payload = jwt.verify(response.body.data.accessToken, 'access-secret-at-least-32-characters');
  assert.equal(payload.ver, 3);
  assert.equal(payload.gen, 7);
  assert.equal(payload.sid, authSession.id);
});

test('session inventory excludes sessions from older user versions', async t => {
  const userId = '507f1f77bcf86cd799439011';
  let filter;
  const currentSession = {
    id: '507f191e810c19729de860ea',
    createdAt: new Date(),
    lastUsedAt: new Date(),
    expiresAt: new Date(Date.now() + 60000)
  };
  t.mock.method(AuthSession, 'find', query => {
    filter = query;
    return {
      sort: () => ({
        select: async () => [currentSession]
      })
    };
  });

  const app = express();
  app.get('/sessions', (req, _res, next) => {
    req.user = { _id: userId, refreshTokenVersion: 8 };
    req.jwtPayload = { sid: currentSession.id };
    next();
  }, authController({}).listSessions);
  app.use(errorHandler);

  const response = await request(app).get('/sessions');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(filter.user, userId);
  assert.equal(filter.userVersion, 8);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].current, true);
});
