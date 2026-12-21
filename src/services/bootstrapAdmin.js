const bcrypt = require('bcryptjs');
const User = require('../models/User');
const { isValidEmail, isValidPassword } = require('../validators/commonValidators');

async function ensureEnvironmentSuperAdmin(config) {
  const email = String(process.env.ADMI_EMAIL || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMI_PASSWORD || process.env.ADMIN_PASSWORD || '';
  const configuredName = String(process.env.ADMI_NAME || '').trim();
  if (!email && !password) return null;
  const existing = await User.findOne({ role: 'SUPER_ADMIN' }).select('+passwordHash');
  if (existing) {
    console.warn('A Super Admin already exists; environment bootstrap credentials were not reapplied. Remove the bootstrap variables.');
    return existing;
  }
  if (!email || !password) throw new Error('ADMI_EMAIL and ADMI_PASSWORD must both be configured.');
  if (!isValidEmail(email) || email.length > 254) throw new Error('ADMI_EMAIL is invalid.');
  if (configuredName.length > 100) throw new Error('ADMI_NAME must be no more than 100 characters.');
  if (!isValidPassword(password)) {
    throw new Error('ADMI_PASSWORD must contain at least 12 characters and no more than 72 UTF-8 bytes.');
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
