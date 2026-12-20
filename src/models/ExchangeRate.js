'use strict';
const mongoose = require('mongoose');
const { CURRENCIES } = require('../constants/domain');
const schema = new mongoose.Schema({
  baseCurrency: { type: String, enum: CURRENCIES, required: true, immutable: true },
  quoteCurrency: { type: String, enum: CURRENCIES, required: true, immutable: true },
  rate: { type: Number, required: true, min: 0.000001, max: 1000000, immutable: true, validate: { validator: value => Number.isFinite(value) && /^\d+(?:\.\d{1,8})?$/.test(String(value)), message: 'Rate must have at most 8 decimal places.' } },
  status: { type: String, enum: ['ACTIVE', 'INACTIVE'], default: 'ACTIVE' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  note: { type: String, maxlength: 300, immutable: true },
  effectiveAt: { type: Date, default: Date.now, immutable: true }
}, { timestamps: true, strict: 'throw' });
schema.index({ baseCurrency: 1, quoteCurrency: 1, status: 1, effectiveAt: -1 });
schema.index({ effectiveAt: -1, createdAt: -1, _id: -1 });
schema.pre('validate', function () {
  if (this.baseCurrency === this.quoteCurrency) throw new Error('Exchange-rate currency pair must contain different currencies.');
});
module.exports = mongoose.model('ExchangeRate', schema);
