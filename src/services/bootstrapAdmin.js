const bcrypt = require('bcryptjs');
const User = require('../models/User');
const { isValidEmail } = require('../validators/commonValidators');

async function ensureEnvironmentSuperAdmin(config) {
  const email = String(process.env.ADMI_EMAIL || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMI_PASSWORD || process.env.ADMIN_PASSWORD || '';
  const configuredName = String(process.env.ADMI_NAME || '').trim();
  if (!email && !password) return null;
  if (!email || !password) throw new Error('ADMI_EMAIL and ADMI_PASSWORD must both be configured.');
  if (!isValidEmail(email) || email.length > 254) throw new Error('ADMI_EMAIL is invalid.');
  if (configuredName.length > 100) throw new Error('ADMI_NAME must be no more than 100 characters.');
  if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
    throw new Error('ADMI_PASSWORD must contain at least 12 characters and no more than 72 UTF-8 bytes.');
  }

  const existing = await User.findOne({ role: 'SUPER_ADMIN' }).select('+passwordHash');
  if (existing) {
    if (existing.email !== email) {
      throw new Error('The environment ADMI_EMAIL does not match the existing SUPER_ADMIN email.');
    }
    const passwordChanged = !(await existing.verifyPassword(password));
    const nameChanged = Boolean(configuredName) && existing.name !== configuredName;
    if (passwordChanged || nameChanged) {
      if (passwordChanged) existing.passwordHash = await bcrypt.hash(password, config.bcryptRounds);
      if (nameChanged) existing.name = configuredName;
      if (passwordChanged) {
        existing.refreshTokenVersion = (existing.refreshTokenVersion || 0) + 1;
        existing.refreshTokenHash = undefined;
        existing.refreshTokenExpiresAt = undefined;
      }
      await existing.save();
      console.log(`Super Admin ${[passwordChanged && 'password', nameChanged && 'display name'].filter(Boolean).join(' and ')} synchronized from environment configuration.`);
    }
    return existing;
  }

  const name = configuredName || 'System Administrator';
  const user = await User.create({
    name,
    email,
    passwordHash: await bcrypt.hash(password, config.bcryptRounds),
    role: 'SUPER_ADMIN',
    status: 'ACTIVE'
  });
  console.log(`Super Admin bootstrapped for ${user.email}.`);
  return user;
}

module.exports = { ensureEnvironmentSuperAdmin };
