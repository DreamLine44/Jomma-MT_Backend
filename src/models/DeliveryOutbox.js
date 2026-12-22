const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  type: { type: String, enum: ['PASSWORD_RESET', 'NOTIFICATION'], required: true, immutable: true },
  provider: { type: String, enum: ['RESEND', 'WEBHOOK'], required: true, immutable: true },
  recipient: { type: String, maxlength: 254, immutable: true, select: false },
  payloadCiphertext: { type: String, required: true, select: false },
  status: { type: String, enum: ['PENDING', 'DELIVERED', 'FAILED'], default: 'PENDING' },
  attempts: { type: Number, default: 0 },
  nextAttemptAt: { type: Date, default: Date.now },
  claimedAt: Date,
  claimToken: { type: String, select: false },
  lastError: { type: String, maxlength: 300 },
  deliveredAt: Date
}, { timestamps: true, strict: 'throw' });

schema.index({ status: 1, nextAttemptAt: 1 });
schema.index({ status: 1, nextAttemptAt: 1, claimedAt: 1 });
schema.index({ type: 1, createdAt: -1 });

module.exports = mongoose.model('DeliveryOutbox', schema);
