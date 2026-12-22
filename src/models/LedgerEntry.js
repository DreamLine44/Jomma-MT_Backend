const mongoose = require('mongoose');
const { LEDGER_ACCOUNTS } = require('../constants/domain');
const schema = new mongoose.Schema({
  transactionId: { type: String, required: true }, account: { type: String, enum: LEDGER_ACCOUNTS, required: true }, owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, currency: { type: String, enum: ['EUR','GBP','GMD'], required: true },
  debitMinor: { type: Number, default: 0, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger }, creditMinor: { type: Number, default: 0, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger }, entryType: { type: String, required: true, enum: ['WALLET_FUNDING', 'CUSTOMER_PAYOUT', 'WALLET_ADJUSTMENT', 'RESERVATION_RELEASE', 'TRANSFER_RESERVATION', 'TRANSFER_ACCEPTANCE'] }, reference: { type: String, required: true }, createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }, note: { type: String, maxlength: 500 }
}, { timestamps: true, strict: 'throw' });
schema.index({ transactionId: 1, account: 1, currency: 1 }, { unique: true });
schema.index({ reference: 1, createdAt: -1 });
schema.index({ createdAt: -1, _id: -1 });
schema.index({ owner: 1, account: 1, currency: 1, createdAt: -1, _id: -1 });
schema.pre('validate', function() { if ((this.debitMinor > 0) === (this.creditMinor > 0)) throw new Error('Each ledger line must contain either a debit or a credit, never both or neither.'); });
schema.pre('save', function() { if (!this.isNew) throw new Error('Ledger entries are immutable; create a reversal instead.'); });
for (const method of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
  schema.pre(method, function() { throw new Error('Ledger entries are immutable; create a reversal instead.'); });
}
module.exports = mongoose.model('LedgerEntry', schema);
