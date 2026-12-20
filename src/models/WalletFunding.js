const mongoose = require('mongoose');
const { CURRENCIES, FUNDING_STATUSES } = require('../constants/domain');
const schema = new mongoose.Schema({
  reference: { type: String, unique: true, required: true, immutable: true },
  agent: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  currency: { type: String, enum: CURRENCIES, required: true, immutable: true },
  amountMinor: { type: Number, required: true, min: 1, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger, immutable: true },
  status: { type: String, enum: FUNDING_STATUSES, default: 'PENDING_CONFIRMATION' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  confirmedAt: Date,
  confirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  disputeReason: { type: String, maxlength: 500 },
  cancelReason: { type: String, maxlength: 500 },
  note: { type: String, maxlength: 500 },
  idempotencyKey: { type: String, maxlength: 120, immutable: true },
  idempotencyPayloadHash: { type: String, immutable: true }
}, { timestamps: true, strict: 'throw' });
schema.index({ agent: 1, status: 1 });
schema.index({ createdAt: -1, _id: -1 });
schema.index({ agent: 1, createdAt: -1, _id: -1 });
schema.index({ status: 1, createdAt: -1, _id: -1 });
schema.index({ createdBy: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } });
module.exports = mongoose.model('WalletFunding', schema);
