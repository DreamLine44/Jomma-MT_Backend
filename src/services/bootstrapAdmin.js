'use strict';

const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { isValidEmail, isValidPassword } = require('../validators/commonValidators');
const { withTransaction } = require('./transactionService');

function configuredCredentials() {
  const email = String(process.env.ADMI_EMAIL || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMI_PASSWORD || process.env.ADMIN_PASSWORD || '';
  if (!email && !password) return null;
  if (!email || !password) throw new Error('ADMI_EMAIL and ADMI_PASSWORD must both be configured.');
  if (!isValidEmail(email) || email.length > 254) throw new Error('ADMI_EMAIL is invalid.');
  if (!isValidPassword(password)) {
    throw new Error('ADMI_PASSWORD must contain at least 12 characters and no more than 72 UTF-8 bytes.');
  }
  return { email, password };
}

async function credentialFingerprint(credentials, rounds) {
  const digest = crypto.createHash('sha256')
    .update(`${credentials.email}\0${credentials.password}`)
    .digest('hex');
  return bcrypt.hash(digest, rounds);
}

function credentialDigest(credentials) {
  return crypto.createHash('sha256')
    .update(`${credentials.email}\0${credentials.password}`)
    .digest('hex');
}

function expectedFingerprintFilter(user) {
  return user.bootstrapCredentialHash
    ? { bootstrapCredentialHash: user.bootstrapCredentialHash }
    : { bootstrapCredentialHash: { $exists: false } };
}

async function ensureEnvironmentSuperAdmin(config) {
  const credentials = configuredCredentials();
  if (!credentials) return null;

  const fingerprint = await credentialFingerprint(credentials, config.bcryptRounds);
  let existing = await User.findOne({ role: 'SUPER_ADMIN' }).select('+bootstrapCredentialHash');
  if (!existing) {
    try {
      const user = await User.create({
        name: 'System Administrator',
        email: credentials.email,
        passwordHash: await bcrypt.hash(credentials.password, config.bcryptRounds),
        bootstrapCredentialHash: fingerprint,
        role: 'SUPER_ADMIN',
        status: 'ACTIVE'
      });
      console.log(`Super Admin bootstrapped for ${user.email}.`);
      return user;
    } catch (error) {
      if (error.code !== 11000) throw error;
      existing = await User.findOne({ role: 'SUPER_ADMIN' }).select('+bootstrapCredentialHash');
      if (!existing) throw error;
    }
  }

  const digest = credentialDigest(credentials);
  if (!existing.bootstrapCredentialHash) {
    const pinned = await User.updateOne(
      { _id: existing._id, role: 'SUPER_ADMIN', ...expectedFingerprintFilter(existing) },
      { $set: { bootstrapCredentialHash: fingerprint } }
    );
    if (pinned.modifiedCount === 1) {
      console.info('Emergency Super Admin credential rotation is now armed; current account credentials were left unchanged.');
      return existing;
    }

    existing = await User.findOne({ role: 'SUPER_ADMIN' }).select('+bootstrapCredentialHash');
    if (!existing) throw new Error('The Super Admin account disappeared during credential setup.');
  }

  if (existing.bootstrapCredentialHash && await bcrypt.compare(digest, existing.bootstrapCredentialHash)) {
    return existing;
  }

  const passwordHash = await bcrypt.hash(credentials.password, config.bcryptRounds);
  const result = await withTransaction(async session => {
    const updated = await User.findOneAndUpdate(
      { _id: existing._id, role: 'SUPER_ADMIN', ...expectedFingerprintFilter(existing) },
      {
        $set: {
          email: credentials.email,
          passwordHash,
          bootstrapCredentialHash: fingerprint
        },
        $inc: { refreshTokenVersion: 1 },
        $unset: {
          refreshTokenHash: 1,
          refreshTokenExpiresAt: 1,
          passwordResetHash: 1,
          passwordResetExpiresAt: 1
        }
      },
      { new: true, runValidators: true, session }
    );
    if (!updated) return null;

    await AuditLog.create([{
      actorRole: 'SYSTEM',
      action: 'SUPER_ADMIN_CREDENTIALS_ROTATED',
      resourceType: 'User',
      resourceId: String(updated._id),
      before: { email: existing.email },
      after: { email: updated.email, allSessionsRevoked: true },
      reason: 'Emergency credentials changed through deployment configuration.'
    }], { session });
    return updated;
  });

  if (result) {
    console.warn('Super Admin credentials rotated from deployment configuration; prior sessions and password-reset tokens were revoked.');
    return result;
  }

  const current = await User.findOne({ role: 'SUPER_ADMIN' }).select('+bootstrapCredentialHash');
  if (current?.bootstrapCredentialHash && await bcrypt.compare(digest, current.bootstrapCredentialHash)) return current;
  throw new Error('Super Admin credentials changed concurrently; restart the service to apply the configured credentials safely.');
}

module.exports = { ensureEnvironmentSuperAdmin };
