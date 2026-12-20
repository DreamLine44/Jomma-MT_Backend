const mongoose = require('mongoose');
const { CURRENCIES } = require('../constants/domain');
const schema = new mongoose.Schema({
  agent: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true }, currency: { type: String, enum: CURRENCIES, required: true, immutable: true },
  availableMinor: { type: Number, default: 0, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger }, reservedMinor: { type: Number, default: 0, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger }, paidOutMinor: { type: Number, default: 0, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger }, version: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger }
}, { timestamps: true, strict: 'throw' });
schema.pre('validate', function() { if (!Number.isSafeInteger(this.availableMinor + this.reservedMinor)) throw new Error('Total available and reserved wallet balance must remain a safe integer.'); });
schema.index({ agent: 1, currency: 1 }, { unique: true });
module.exports = mongoose.model('Wallet', schema);
