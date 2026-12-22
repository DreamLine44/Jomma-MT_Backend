'use strict';

const mongoose = require('mongoose');
const User = require('../models/User');
const AuthSession = require('../models/AuthSession');
const { REQUIRED_UNIQUE_INDEXES, initializeApplicationIndexes } = require('../services/indexSetup');

async function ensureRateLimitIndex(collection = mongoose.connection.collection('rate_limit_buckets')) {
  let indexes = [];
  try {
    indexes = await collection.indexes();
  } catch (error) {
    if (error.code !== 26 && error.codeName !== 'NamespaceNotFound') throw error;
  }

  if (indexes.some(index => index.key.expiresAt === 1 && index.expireAfterSeconds === 0)) return;
  await collection.createIndex(
    { expiresAt: 1 },
    { expireAfterSeconds: 0, name: 'rate_limit_expiry_ttl' }
  );
}

async function ensureAuthSessionTTLIndex(collection = AuthSession.collection) {
  let indexes = [];
  try {
    indexes = await collection.indexes();
  } catch (error) {
    if (error.code !== 26 && error.codeName !== 'NamespaceNotFound') throw error;
  }
  if (indexes.some(index => index.key.expiresAt === 1 && index.expireAfterSeconds === 0)) return;
  await collection.createIndex(
    { expiresAt: 1 },
    { expireAfterSeconds: 0, name: 'auth_session_expiry_ttl' }
  );
}

function sameKeyPattern(actual, expected) {
  const actualEntries = Object.entries(actual || {});
  const expectedEntries = Object.entries(expected);
  return actualEntries.length === expectedEntries.length &&
    expectedEntries.every(([key, value], index) => actualEntries[index]?.[0] === key && actualEntries[index]?.[1] === value);
}

async function verifyCriticalIndexes() {
  for (const [Model, keyPattern] of REQUIRED_UNIQUE_INDEXES) {
    let indexes;
    try {
      indexes = await Model.collection.indexes();
    } catch (error) {
      throw new Error(`Cannot verify indexes for ${Model.collection.collectionName} after automatic setup. ${error.message}`);
    }
    const found = indexes.find(index => index.unique === true && sameKeyPattern(index.key, keyPattern));
    if (!found) {
      throw new Error(
        `Required unique database index is missing for ${Model.collection.collectionName} ${JSON.stringify(keyPattern)} after automatic setup.`
      );
    }

    if (Model === User && keyPattern.role && found.partialFilterExpression?.role !== 'SUPER_ADMIN') {
      throw new Error('The Super Admin uniqueness index is outdated after automatic setup.');
    }

    if (keyPattern.idempotencyKey || keyPattern.payoutIdempotencyKey) {
      const field = keyPattern.idempotencyKey ? 'idempotencyKey' : 'payoutIdempotencyKey';
      if (found.partialFilterExpression?.[field]?.$type !== 'string') {
        throw new Error(`The ${Model.collection.collectionName} ${field} index is outdated after automatic setup.`);
      }
    }

    if (keyPattern.passwordResetHash && found.partialFilterExpression?.passwordResetHash?.$type !== 'string') {
      throw new Error('The password reset token index is outdated after automatic setup.');
    }

    if (keyPattern.invitationTokenHash && found.partialFilterExpression?.invitationTokenHash?.$type !== 'string') {
      throw new Error('The invitation token index is outdated after automatic setup.');
    }
  }

  const rateLimitCollection = mongoose.connection.collection('rate_limit_buckets');
  let rateLimitIndexes;
  try {
    rateLimitIndexes = await rateLimitCollection.indexes();
  } catch (error) {
    throw new Error(`Cannot verify rate-limit indexes after automatic setup. ${error.message}`);
  }
  if (!rateLimitIndexes.some(index => index.key.expiresAt === 1 && index.expireAfterSeconds === 0)) {
    throw new Error('The MongoDB rate-limit TTL index is missing after automatic setup.');
  }
}

async function connectDatabase(uri) {
  await mongoose.connect(uri, {
    autoIndex: false,
    serverSelectionTimeoutMS: 10000,
    connectTimeoutMS: 10000,
    socketTimeoutMS: 45000,
    heartbeatFrequencyMS: 10000,
    retryWrites: true,
    retryReads: true,
    maxPoolSize: 20,
    minPoolSize: 2
  });

  if (mongoose.connection.readyState !== 1) {
    throw new Error('MongoDB connection was not established.');
  }

  // Jomma-MT performs wallet, ledger, transfer and audit writes atomically.
  // A standalone MongoDB server cannot provide the transactions those flows require.
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  if (!hello.setName && !hello.msg?.includes('isdbgrid')) {
    await mongoose.disconnect();
    throw new Error('MongoDB must run as a replica set (or supported sharded cluster); standalone mode is unsafe for Jomma-MT financial operations.');
  }

  await ensureRateLimitIndex();
  await ensureAuthSessionTTLIndex();
  await initializeApplicationIndexes({ log: message => console.log(message) });
  await verifyCriticalIndexes();
  console.log(`MongoDB connected and critical indexes verified: ${mongoose.connection.host}/${mongoose.connection.name}`);
}

module.exports = { connectDatabase, ensureRateLimitIndex, ensureAuthSessionTTLIndex, verifyCriticalIndexes };
