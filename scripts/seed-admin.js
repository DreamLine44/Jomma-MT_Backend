require('../src/config/loadEnvironment').loadEnvironmentFiles();
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const User = require('../src/models/User');
const { loadEnv } = require('../src/config/env');
(async () => {
  const config = loadEnv();
  const [argumentName, argumentEmail, argumentPassword] = process.argv.slice(2);
  const name = argumentName || process.env.ADMI_NAME || 'System Administrator';
  const email = (argumentEmail || process.env.ADMI_EMAIL || process.env.ADMIN_EMAIL || '').trim();
  const password = argumentPassword || process.env.ADMI_PASSWORD || process.env.ADMIN_PASSWORD || '';
  if (!name || !email || !password || password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) throw new Error('Usage: npm run seed:admin -- "Uncle Name" admin@example.com "StrongPassword12!" (minimum 12 characters, maximum 72 UTF-8 bytes)');
  await mongoose.connect(config.mongoUri);
  await User.collection.createIndex({ role: 1 }, { unique: true, partialFilterExpression: { role: 'SUPER_ADMIN' } });
  if (await User.exists({ role: 'SUPER_ADMIN' })) throw new Error('A SUPER_ADMIN already exists.');
  const user = await User.create({ name, email, passwordHash: await bcrypt.hash(password, config.bcryptRounds), role: 'SUPER_ADMIN' });
  console.log(`Super Admin created: ${user.email}`); await mongoose.disconnect();
})().catch(async (err) => { console.error(err.message); await mongoose.disconnect().catch(() => {}); process.exit(1); });
