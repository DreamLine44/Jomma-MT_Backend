'use strict';

const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  _id: { type: String, default: 'business-profile' },
  businessName: { type: String, required: true, trim: true, minlength: 1, maxlength: 120 },
  businessAddress: { type: String, trim: true, maxlength: 300, default: '' },
  businessPhone: { type: String, trim: true, maxlength: 30, default: '' },
  chatEnabled: { type: Boolean, default: true },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
}, { timestamps: true, strict: 'throw' });

module.exports = mongoose.model('BusinessSettings', schema);
