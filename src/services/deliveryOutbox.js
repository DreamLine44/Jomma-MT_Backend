'use strict';

const crypto = require('crypto');
const DeliveryOutbox = require('../models/DeliveryOutbox');

function deriveKey(secret) {
  return crypto.createHash('sha256').update(`jomma-delivery-outbox\0${secret}`).digest();
}

function keyId(secret) {
  return crypto.createHash('sha256').update(secret).digest('hex').slice(0, 32);
}

function encryptPayload(payload, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(secret), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return JSON.stringify({
    keyId: keyId(secret),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: ciphertext.toString('base64')
  });
}

function decryptPayload(ciphertext, secrets) {
  const envelope = JSON.parse(ciphertext);
  const keys = [...new Set((Array.isArray(secrets) ? secrets : [secrets]).filter(secret => typeof secret === 'string' && secret))];
  const matchingKeys = envelope.keyId
    ? keys.filter(secret => keyId(secret) === envelope.keyId)
    : keys;
  if (!matchingKeys.length) throw new Error('No configured delivery encryption key can decrypt this payload.');

  let lastError;
  for (const secret of matchingKeys) {
    try {
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        deriveKey(secret),
        Buffer.from(envelope.iv, 'base64')
      );
      decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
      return JSON.parse(Buffer.concat([
        decipher.update(Buffer.from(envelope.data, 'base64')),
        decipher.final()
      ]).toString('utf8'));
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function enqueuePasswordReset({ config, recipient, payload }) {
  const provider = config.passwordResetWebhookUrl ? 'WEBHOOK' : 'RESEND';
  return DeliveryOutbox.create({
    type: 'PASSWORD_RESET',
    provider,
    recipient,
    payloadCiphertext: encryptPayload(payload, config.deliveryEncryptionSecret || config.refreshSecret),
    status: 'PENDING',
    attempts: 0,
    nextAttemptAt: new Date()
  });
}

async function enqueueNotification({ secret, payload, session }) {
  return DeliveryOutbox.create({
    type: 'NOTIFICATION',
    provider: 'WEBHOOK',
    payloadCiphertext: encryptPayload(payload, secret),
    status: 'PENDING',
    attempts: 0,
    nextAttemptAt: new Date()
  }, session ? { session } : {});
}

async function processDeliveryOutbox(config, limit = 20) {
  const candidates = await DeliveryOutbox.find({
    status: 'PENDING',
    nextAttemptAt: { $lte: new Date() }
  }).select('+recipient +payloadCiphertext').sort({ nextAttemptAt: 1 }).limit(limit);

  let delivered = 0;
  let failed = 0;
  let processed = 0;
  for (const candidate of candidates) {
    const claimToken = crypto.randomUUID();
    const claimedAt = new Date();
    const staleClaimCutoff = new Date(claimedAt.getTime() - 5 * 60 * 1000);
    const row = await DeliveryOutbox.findOneAndUpdate({
      _id: candidate._id,
      status: 'PENDING',
      nextAttemptAt: { $lte: claimedAt },
      $or: [
        { claimedAt: { $exists: false } },
        { claimedAt: null },
        { claimedAt: { $lte: staleClaimCutoff } }
      ]
    }, {
      $set: { claimedAt, claimToken }
    }, { new: true }).select('+recipient +payloadCiphertext');
    if (!row) continue;
    processed += 1;
    try {
      const encryptionKeys = config.deliveryEncryptionKeys || [
        config.deliveryEncryptionSecret,
        config.refreshSecret
      ].filter(Boolean);
      const payload = decryptPayload(row.payloadCiphertext, encryptionKeys);
      let response;
      if (row.provider === 'WEBHOOK') {
        const targetUrl = row.type === 'NOTIFICATION'
          ? config.notificationWebhookUrl
          : config.passwordResetWebhookUrl;
        if (!targetUrl) throw new Error('Webhook delivery URL is not configured.');
        response = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'idempotency-key': String(row._id),
            'x-delivery-id': String(row._id)
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(5000)
        });
      } else {
        response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${config.resendApiKey}`,
            'content-type': 'application/json',
            'idempotency-key': String(row._id)
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(8000)
        });
      }
      if (!response.ok) throw new Error(`Delivery provider returned HTTP ${response.status}.`);
      row.status = 'DELIVERED';
      row.deliveredAt = new Date();
      row.lastError = undefined;
      row.claimedAt = undefined;
      row.claimToken = undefined;
      await row.save();
      delivered += 1;
    } catch (error) {
      row.attempts += 1;
      row.status = row.attempts >= 5 ? 'FAILED' : 'PENDING';
      row.lastError = String(error.message || 'Delivery failed').slice(0, 300);
      row.nextAttemptAt = new Date(Date.now() + Math.min(60 * 60 * 1000, 5 * 60 * 1000 * (2 ** (row.attempts - 1))));
      row.claimedAt = undefined;
      row.claimToken = undefined;
      await row.save();
      failed += 1;
    }
  }
  return { processed, delivered, failed };
}

module.exports = { encryptPayload, decryptPayload, enqueuePasswordReset, enqueueNotification, processDeliveryOutbox };
