require('../src/config/loadEnvironment').loadEnvironmentFiles();
const mongoose = require('mongoose');
const { loadEnv } = require('../src/config/env');
const { connectDatabase } = require('../src/config/database');

async function main() {
  const config = loadEnv();
  const days = Number(process.env.AUDIT_LOG_RETENTION_DAYS || 365);
  if (!Number.isSafeInteger(days) || days < 30 || days > 3650) {
    throw new Error('AUDIT_LOG_RETENTION_DAYS must be an integer from 30 to 3650.');
  }
  await connectDatabase(config.mongoUri);
  const cutoff = new Date(Date.now() - days * 86400000);
  const result = await mongoose.connection.collection('auditlogs').deleteMany({ createdAt: { $lt: cutoff } });
  console.log(JSON.stringify({ deleted: result.deletedCount, cutoff: cutoff.toISOString() }));
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error.message);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
