'use strict';

const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  participants: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }],
  pairKey: { type: String, required: true, unique: true, immutable: true },
  lastMessage: { type: String, maxlength: 4000, default: '' },
  lastMessageAt: Date,
  lastSender: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
}, { timestamps: true, strict: 'throw' });

schema.index({ participants: 1, updatedAt: -1 });

module.exports = mongoose.model('Conversation', schema);
