const mongoose = require('mongoose');
const { CURRENCIES } = require('../constants/domain');
const schema = new mongoose.Schema({
  reference: { type: String, required: true, unique: true, immutable: true },
  agent: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  currency: { type: String, enum: CURRENCIES, required: true, immutable: true },
  amountMinor: { type: Number, required: true, min: 1, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger, immutable: true },
  direction: { type: String, enum: ['CREDIT', 'DEBIT'], required: true, immutable: true },
  reason: { type: String, required: true, minlength: 5, maxlength: 500, immutable: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  idempotencyKey: { type: String, maxlength: 120, immutable: true },
  idempotencyPayloadHash: { type: String, immutable: true }
}, { timestamps: true, strict: 'throw' });

schema.index({ agent: 1, createdAt: -1 });
schema.index({ agent: 1, currency: 1, createdAt: -1, _id: -1 });
schema.index({ createdBy: 1, idempotencyKey: 1 }, {
  unique: true,
  partialFilterExpression: { idempotencyKey: { $type: 'string' } }
});
schema.pre('save', function () {
  if (!this.isNew) throw new Error('Wallet adjustment records are immutable.');
});
for (const method of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
  schema.pre(method, function () { throw new Error('Wallet adjustment records are immutable.'); });
}

module.exports = mongoose.model('WalletAdjustment', schema);
