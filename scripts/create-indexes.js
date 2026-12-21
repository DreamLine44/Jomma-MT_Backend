require('../src/config/loadEnvironment').loadEnvironmentFiles();
const mongoose = require('mongoose');
mongoose.set('autoIndex', false);
const { loadEnv } = require('../src/config/env');

const models = [
  require('../src/models/User'),
  require('../src/models/Wallet'),
  require('../src/models/WalletFunding'),
  require('../src/models/WalletAdjustment'),
  require('../src/models/Transfer'),
  require('../src/models/LedgerEntry'),
  require('../src/models/ExchangeRate'),
  require('../src/models/Notification'),
  require('../src/models/AuditLog'),
  require('../src/models/BusinessSettings')
];

async function main() {
  const config = loadEnv();
  await mongoose.connect(config.mongoUri);
  const transferModel = models.find((Model) => Model.modelName === 'Transfer');
  let existingIndexes = [];
  try { existingIndexes = await transferModel.collection.indexes(); }
  catch (error) { if (error.code !== 26 && error.codeName !== 'NamespaceNotFound') throw error; }
  const legacySparseIdempotency = existingIndexes.find((index) => index.sparse === true && index.unique === true && index.key.createdBy === 1 && index.key.idempotencyKey === 1 && !index.partialFilterExpression);
  if (legacySparseIdempotency) {
    await transferModel.collection.dropIndex(legacySparseIdempotency.name);
    console.log(`Removed unsafe legacy index: ${legacySparseIdempotency.name}`);
  }
  const legacyGlobalPayoutKey = existingIndexes.find((index) => index.unique === true && index.sparse === true && Object.keys(index.key).length === 1 && index.key.payoutIdempotencyKey === 1);
  if (legacyGlobalPayoutKey) {
    await transferModel.collection.dropIndex(legacyGlobalPayoutKey.name);
    console.log(`Removed legacy global payout idempotency index: ${legacyGlobalPayoutKey.name}`);
  }

  const ledgerModel = models.find((Model) => Model.modelName === 'LedgerEntry');
  let ledgerIndexes = [];
  try { ledgerIndexes = await ledgerModel.collection.indexes(); }
  catch (error) { if (error.code !== 26 && error.codeName !== 'NamespaceNotFound') throw error; }
  const legacyLedgerIndex = ledgerIndexes.find((index) =>
    index.key.transactionId === 1 && index.key.account === 1 && index.key.currency === 1 && index.unique !== true
  );
  if (legacyLedgerIndex) {
    const duplicates = await ledgerModel.aggregate([
      { $group: { _id: { transactionId: '$transactionId', account: '$account', currency: '$currency' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 10 }
    ]);
    if (duplicates.length) {
      throw new Error(`Cannot upgrade the ledger unique index: duplicate transaction/account/currency lines exist. Reconcile these records manually before retrying. Examples: ${JSON.stringify(duplicates)}`);
    }
    await ledgerModel.collection.dropIndex(legacyLedgerIndex.name);
    console.log(`Removed legacy non-unique ledger index: ${legacyLedgerIndex.name}`);
  }

  for (const Model of models) {
    await Model.createIndexes();
    console.log(`Indexes ready: ${Model.collection.collectionName}`);
  }
  await mongoose.connection.collection('rate_limit_buckets').createIndex(
    { expiresAt: 1 },
    { expireAfterSeconds: 0, name: 'rate_limit_expiry_ttl' }
  );
  console.log('Indexes ready: rate_limit_buckets');
}

main().catch((error) => {
  console.error('Index initialization failed:', error.message);
  process.exitCode = 1;
}).finally(async () => {
  await mongoose.disconnect().catch(() => {});
});
