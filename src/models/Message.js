'use strict';

const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', required: true, immutable: true, index: true },
  sender: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  type: { type: String, enum: ['TEXT', 'VOICE'], default: 'TEXT' },
  body: { type: String, trim: true, maxlength: 4000, default: '' },
  voice: {
    url: { type: String, maxlength: 2048 },
    publicId: { type: String, maxlength: 512 },
    durationSeconds: { type: Number, min: 0, max: 3600 },
    format: { type: String, maxlength: 20 }
  },
  readBy: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }]
}, { timestamps: true, strict: 'throw' });

schema.index({ conversation: 1, createdAt: -1, _id: -1 });
schema.pre('validate', function () {
  if (this.type === 'TEXT' && !this.body) this.invalidate('body', 'Text messages must contain a message.');
  if (this.type === 'VOICE' && !this.voice?.url) this.invalidate('voice.url', 'Voice messages require an uploaded audio URL.');
});

module.exports = mongoose.model('Message', schema);
