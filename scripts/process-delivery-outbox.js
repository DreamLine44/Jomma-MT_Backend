require('../src/config/loadEnvironment').loadEnvironmentFiles();
const mongoose = require('mongoose');
const { loadEnv } = require('../src/config/env');
const { connectDatabase } = require('../src/config/database');
const { processDeliveryOutbox } = require('../src/services/deliveryOutbox');

async function main() {
  const config = loadEnv();
  await connectDatabase(config.mongoUri);
  const result = await processDeliveryOutbox(config);
  console.log(JSON.stringify(result));
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error.message);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
