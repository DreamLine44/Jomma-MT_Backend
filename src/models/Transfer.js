const mongoose = require('mongoose');
const { CURRENCIES, TRANSFER_STATUSES } = require('../constants/domain');
const schema = new mongoose.Schema({
  reference: { type: String, unique: true, required: true, immutable: true }, sender: { type: mongoose.Schema.Types.ObjectId, ref: 'User', immutable: true }, senderName: { type: String, required: true, trim: true, maxlength: 100, immutable: true }, senderPhone: { type: String, trim: true, maxlength: 30, match: /^[+0-9() .-]*$/, immutable: true },
  recipientName: { type: String, required: true, trim: true, maxlength: 100, immutable: true }, recipientPhone: { type: String, required: true, trim: true, minlength: 5, maxlength: 30, match: /^[+0-9() .-]+$/, immutable: true },
  payoutCurrency: { type: String, enum: CURRENCIES, required: true, immutable: true }, payoutAmountMinor: { type: Number, required: true, min: 1, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger, immutable: true }, sourceCurrency: { type: String, enum: CURRENCIES, required: true, immutable: true }, sourceAmountMinor: { type: Number, required: true, min: 1, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger, immutable: true },
  exchangeRate: { type: Number, required: true, min: 0.000001, max: 1000000, validate: { validator: value => Number.isFinite(value) && /^\d+(?:\.\d{1,8})?$/.test(String(value)), message: 'Exchange rate must have at most 8 decimal places.' }, immutable: true }, rateSource: { type: String, default: 'MANUAL', enum: ['MANUAL','SYSTEM'] }, pricingOverrideReason: { type: String, maxlength: 500, immutable: true },
  status: { type: String, enum: TRANSFER_STATUSES, default: 'PENDING_APPROVAL' }, sourceAgent: { type: mongoose.Schema.Types.ObjectId, ref: 'User', immutable: true }, assignedAgent: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true }, approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, approvedAt: Date, assignedAt: Date, acceptedAt: Date, fundsCommittedAt: Date, paidAt: Date,
  recipientConfirmed: { type: Boolean, default: false }, payoutNote: { type: String, maxlength: 500 }, idempotencyKey: { type: String, maxlength: 120, immutable: true }, idempotencyPayloadHash: { type: String, immutable: true }, payoutIdempotencyKey: { type: String, maxlength: 120 }, statusBeforeHold: { type: String, enum: ['APPROVED', 'ASSIGNED', 'PROCESSING'] }, holdReason: { type: String, maxlength: 500 }, rejectedReason: { type: String, maxlength: 500 }, cancelledReason: { type: String, maxlength: 500 }
}, { timestamps: true, strict: 'throw' });
schema.index({ assignedAgent: 1, status: 1 });
schema.index({ assignedAgent: 1, createdAt: -1, _id: -1 });
schema.index({ sourceAgent: 1, createdAt: -1, _id: -1 });
schema.index({ sender: 1, createdAt: -1, _id: -1 });
schema.index({ recipientPhone: 1 });
schema.index({ senderPhone: 1 });
schema.index({ createdAt: -1, _id: -1 });
schema.index({ status: 1, createdAt: -1, _id: -1 });
schema.index({ status: 1, paidAt: -1, _id: -1 });
schema.index({ assignedAgent: 1, status: 1, paidAt: -1, _id: -1 });
schema.pre('validate', function () {
  if (this.sourceCurrency === this.payoutCurrency && (this.exchangeRate !== 1 || this.sourceAmountMinor !== this.payoutAmountMinor)) {
    throw new Error('Same-currency transfers must use rate 1 and equal amounts.');
  }
});
schema.pre('save', function () {
  if (!this.isNew && this.isModified('rateSource')) {
    throw new Error('Exchange-rate source is immutable after transfer creation.');
  }
});
schema.index({ createdBy: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } });
schema.index({ assignedAgent: 1, payoutIdempotencyKey: 1 }, { unique: true, partialFilterExpression: { payoutIdempotencyKey: { $type: 'string' } } });
module.exports = mongoose.model('Transfer', schema);
