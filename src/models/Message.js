'use strict';

const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', required: true, immutable: true, index: true },
  sender: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  body: { type: String, required: true, trim: true, maxlength: 4000 },
  readBy: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }]
}, { timestamps: true, strict: 'throw' });

schema.index({ conversation: 1, createdAt: -1, _id: -1 });

module.exports = mongoose.model('Message', schema);
