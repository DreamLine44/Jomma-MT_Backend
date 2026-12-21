const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true, immutable: true },
  title: { type: String, required: true, trim: true, maxlength: 120, immutable: true },
  message: { type: String, required: true, trim: true, maxlength: 1000, immutable: true },
  type: { type: String, default: 'INFO', maxlength: 40, immutable: true },
  readAt: Date
}, { timestamps: true, strict: 'throw' });
schema.index({ user: 1, createdAt: -1 });
schema.index({ user: 1, readAt: 1 });
module.exports = mongoose.model('Notification', schema);
