const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { ROLES, USER_STATUSES, ADMIN_PERMISSIONS } = require('../constants/domain');
const schema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 100 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254, match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ },
  phone: { type: String, trim: true, maxlength: 30, match: /^[+0-9() .-]*$/ },
  passwordHash: { type: String, required: true, select: false },
  bootstrapCredentialHash: { type: String, select: false },
  role: { type: String, enum: ROLES, required: true },
  permissions: [{ type: String, enum: ADMIN_PERMISSIONS }],
  chatTextEnabled: { type: Boolean, default: true },
  status: { type: String, enum: USER_STATUSES, default: 'ACTIVE' },
  invitationTokenHash: { type: String, select: false },
  invitationExpiresAt: { type: Date, select: false },
  invitationAccepted: { type: Boolean, select: false },
  refreshTokenHash: { type: String, select: false },
  refreshTokenVersion: { type: Number, default: 0 },
  financialActivityVersion: { type: Number, default: 0 },
  refreshTokenExpiresAt: { type: Date, select: false },
  passwordResetHash: { type: String, select: false },
  passwordResetExpiresAt: { type: Date, select: false },
  twoFactorSecret: { type: String, select: false },
  twoFactorPendingSecret: { type: String, select: false },
  twoFactorChallengeHash: { type: String, select: false },
  twoFactorChallengeExpiresAt: { type: Date, select: false },
  twoFactorEnabled: { type: Boolean, default: false, select: false },
  twoFactorRecoveryHashes: [{ type: String, select: false }],
  lastLoginAt: Date
}, { timestamps: true, strict: 'throw' });
schema.methods.verifyPassword = function (password) { return bcrypt.compare(password, this.passwordHash); };
schema.index({ role: 1, status: 1 });
schema.index({ role: 1 }, { unique: true, partialFilterExpression: { role: 'SUPER_ADMIN' } });
schema.index({ createdAt: -1, _id: -1 });
schema.index({ role: 1, status: 1, createdAt: -1, _id: -1 });
schema.index({ role: 1, name: 1, _id: 1 });
schema.index(
  { passwordResetHash: 1, passwordResetExpiresAt: 1 },
  { unique: true, partialFilterExpression: { passwordResetHash: { $type: 'string' } } }
);
schema.index(
  { invitationTokenHash: 1 },
  { unique: true, partialFilterExpression: { invitationTokenHash: { $type: 'string' } } }
);
module.exports = mongoose.model('User', schema);
