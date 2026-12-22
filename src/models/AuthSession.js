const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true, index: true },
  refreshTokenHash: { type: String, required: true, select: false },
  refreshTokenVersion: { type: Number, required: true },
  userVersion: { type: Number, required: true },
  expiresAt: { type: Date, required: true },
  lastUsedAt: { type: Date, default: Date.now },
  revokedAt: Date,
  ip: { type: String, maxlength: 128 },
  userAgent: { type: String, maxlength: 300 }
}, { timestamps: true, strict: 'throw' });

schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
schema.index({ user: 1, revokedAt: 1, lastUsedAt: -1 });
schema.index({ user: 1, refreshTokenHash: 1 }, { unique: true });

module.exports = mongoose.model('AuthSession', schema);
