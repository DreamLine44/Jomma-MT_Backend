require('../src/config/loadEnvironment').loadEnvironmentFiles();
const mongoose = require('mongoose');
mongoose.set('autoIndex', false);
const { loadEnv } = require('../src/config/env');
const { ensureRateLimitIndex } = require('../src/config/database');
const { APPLICATION_MODELS, initializeApplicationIndexes } = require('../src/services/indexSetup');

async function main() {
  const config = loadEnv();
  await mongoose.connect(config.mongoUri);
  await initializeApplicationIndexes({ models: APPLICATION_MODELS, log: message => console.log(message) });
  await ensureRateLimitIndex();
  console.log('Indexes ready: rate_limit_buckets');
}

main().catch((error) => {
  console.error('Index initialization failed:', error.message);
  process.exitCode = 1;
}).finally(async () => {
  await mongoose.disconnect().catch(() => {});
});
