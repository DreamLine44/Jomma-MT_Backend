'use strict';

const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  participants: {
    type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }],
    validate: {
      validator(value) {
        return Array.isArray(value) && value.length === 2 && String(value[0]) !== String(value[1]);
      },
      message: 'A conversation must contain exactly two different participants.'
    }
  },
  pairKey: { type: String, required: true, unique: true, immutable: true },
  lastMessage: { type: String, maxlength: 4000, default: '' },
  lastMessageAt: Date,
  lastSender: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
}, { timestamps: true, strict: 'throw' });

schema.index({ participants: 1, updatedAt: -1 });
schema.pre('validate', function () {
  if (Array.isArray(this.participants) && this.participants.length === 2) {
    const expected = [String(this.participants[0]), String(this.participants[1])].sort().join(':');
    if (this.pairKey !== expected) this.invalidate('pairKey', 'Pair key must match the two sorted participant IDs.');
  }
});

module.exports = mongoose.model('Conversation', schema);
