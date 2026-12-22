'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const User = require('../../src/models/User');
const AuditLog = require('../../src/models/AuditLog');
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

test('a two-factor challenge is consumed after successful verification', async t => {
  mockTransaction(t);
  const userId = '507f1f77bcf86cd799439011';
  const challengeId = '2ec2d49b-83c4-4b4d-8123-e3bdf26c4d3d';
  const recoveryCode = 'A1B2C3D4E5';
  const user = {
    id: userId,
    _id: userId,
    status: 'ACTIVE',
    refreshTokenVersion: 0,
    twoFactorEnabled: true,
    twoFactorChallengeHash: crypto.createHash('sha256').update(challengeId).digest('hex'),
    twoFactorChallengeExpiresAt: new Date(Date.now() + 60000),
    twoFactorRecoveryHashes: [crypto.createHash('sha256').update(recoveryCode).digest('hex')],
    save: async () => {}
  };
  t.mock.method(User, 'findById', () => ({
    select: () => ({ session: async () => user })
  }));
  t.mock.method(AuditLog, 'create', async () => []);

  const accessSecret = 'test-access-secret-at-least-32-characters';
  const challenge = jwt.sign({
    sub: userId,
    ver: 0,
    purpose: 'two-factor',
    jti: challengeId
  }, accessSecret, { algorithm: 'HS256', expiresIn: '5m' });
  const app = express();
  app.use(express.json());
  app.post('/two-factor/verify', authController({
    accessSecret,
    refreshSecret: 'test-refresh-secret-at-least-32-characters',
    accessMinutes: 15,
    refreshDays: 30,
    bcryptRounds: 4
  }).verifyTwoFactor);
  app.use(errorHandler);

  const first = await request(app).post('/two-factor/verify').send({ challenge, code: recoveryCode });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(user.twoFactorChallengeHash, undefined);
  assert.equal(user.twoFactorChallengeExpiresAt, undefined);

  const replay = await request(app).post('/two-factor/verify').send({ challenge, code: recoveryCode });
  assert.equal(replay.status, 401);
  assert.equal(replay.body.error.code, 'INVALID_TWO_FACTOR_CODE');
});
