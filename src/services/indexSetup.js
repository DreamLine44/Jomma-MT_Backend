'use strict';

const APPLICATION_MODELS = [
  require('../models/User'),
  require('../models/Wallet'),
  require('../models/WalletFunding'),
  require('../models/WalletAdjustment'),
  require('../models/Transfer'),
  require('../models/TransferArchive'),
  require('../models/LedgerEntry'),
  require('../models/ExchangeRate'),
  require('../models/Notification'),
  require('../models/AuditLog'),
  require('../models/AuthSession'),
  require('../models/DeliveryOutbox'),
  require('../models/BusinessSettings'),
  require('../models/Conversation'),
  require('../models/Message')
];

const REQUIRED_UNIQUE_INDEXES = [
  [APPLICATION_MODELS[0], { email: 1 }],
  [APPLICATION_MODELS[0], { role: 1 }, { role: 'SUPER_ADMIN' }],
  [APPLICATION_MODELS[0], { passwordResetHash: 1, passwordResetExpiresAt: 1 }, { passwordResetHash: { $type: 'string' } }],
  [APPLICATION_MODELS[0], { invitationTokenHash: 1 }, { invitationTokenHash: { $type: 'string' } }],
  [APPLICATION_MODELS[1], { agent: 1, currency: 1 }],
  [APPLICATION_MODELS[2], { reference: 1 }],
  [APPLICATION_MODELS[2], { createdBy: 1, idempotencyKey: 1 }, { idempotencyKey: { $type: 'string' } }],
  [APPLICATION_MODELS[3], { reference: 1 }],
  [APPLICATION_MODELS[3], { createdBy: 1, idempotencyKey: 1 }, { idempotencyKey: { $type: 'string' } }],
  [APPLICATION_MODELS[4], { reference: 1 }],
  [APPLICATION_MODELS[4], { createdBy: 1, idempotencyKey: 1 }, { idempotencyKey: { $type: 'string' } }],
  [APPLICATION_MODELS[4], { assignedAgent: 1, payoutIdempotencyKey: 1 }, { payoutIdempotencyKey: { $type: 'string' } }],
  [APPLICATION_MODELS[5], { user: 1, transfer: 1 }],
  [APPLICATION_MODELS[10], { user: 1, refreshTokenHash: 1 }],
  [APPLICATION_MODELS[6], { transactionId: 1, account: 1, currency: 1 }]
];

function sameKeyPattern(actual, expected) {
  const actualEntries = Object.entries(actual || {});
  const expectedEntries = Object.entries(expected);
  return actualEntries.length === expectedEntries.length &&
    expectedEntries.every(([key, value], index) => actualEntries[index]?.[0] === key && actualEntries[index]?.[1] === value);
}

function samePartialFilter(actual, expected) {
  return JSON.stringify(actual || null) === JSON.stringify(expected || null);
}

async function repairOutdatedUniqueIndexes(requiredIndexes, log) {
  for (const [Model, keyPattern, expectedPartialFilter] of requiredIndexes) {
    let indexes;
    try {
      indexes = await Model.collection.indexes();
    } catch (error) {
      if (error.code !== 26 && error.codeName !== 'NamespaceNotFound') throw error;
      indexes = [];
    }
    const matching = indexes.find(index => sameKeyPattern(index.key, keyPattern));
    if (!matching || (matching.unique === true && samePartialFilter(matching.partialFilterExpression, expectedPartialFilter))) continue;
    await Model.collection.dropIndex(matching.name);
    log(`Repaired outdated unique index: ${Model.collection.collectionName} ${JSON.stringify(keyPattern)}`);
  }
}

async function removeLegacyIndexes(models, log) {
  const transferModel = models.find(Model => Model.modelName === 'Transfer');
  let existingIndexes = [];
  try {
    existingIndexes = await transferModel.collection.indexes();
  } catch (error) {
    if (error.code !== 26 && error.codeName !== 'NamespaceNotFound') throw error;
  }

  const legacySparseIdempotency = existingIndexes.find(index =>
    index.sparse === true &&
    index.unique === true &&
    index.key.createdBy === 1 &&
    index.key.idempotencyKey === 1 &&
    !index.partialFilterExpression
  );
  if (legacySparseIdempotency) {
    await transferModel.collection.dropIndex(legacySparseIdempotency.name);
    log(`Removed unsafe legacy index: ${legacySparseIdempotency.name}`);
  }

  const legacyGlobalPayoutKey = existingIndexes.find(index =>
    index.unique === true &&
    index.sparse === true &&
    Object.keys(index.key).length === 1 &&
    index.key.payoutIdempotencyKey === 1
  );
  if (legacyGlobalPayoutKey) {
    await transferModel.collection.dropIndex(legacyGlobalPayoutKey.name);
    log(`Removed legacy global payout idempotency index: ${legacyGlobalPayoutKey.name}`);
  }

  const ledgerModel = models.find(Model => Model.modelName === 'LedgerEntry');
  let ledgerIndexes = [];
  try {
    ledgerIndexes = await ledgerModel.collection.indexes();
  } catch (error) {
    if (error.code !== 26 && error.codeName !== 'NamespaceNotFound') throw error;
  }
  const legacyLedgerIndex = ledgerIndexes.find(index =>
    index.key.transactionId === 1 &&
    index.key.account === 1 &&
    index.key.currency === 1 &&
    index.unique !== true
  );
  if (!legacyLedgerIndex) return;

  const duplicates = await ledgerModel.aggregate([
    { $group: { _id: { transactionId: '$transactionId', account: '$account', currency: '$currency' }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $limit: 10 }
  ]);
  if (duplicates.length) {
    throw new Error(`Cannot upgrade the ledger unique index: duplicate transaction/account/currency lines exist. Reconcile these records manually before retrying. Examples: ${JSON.stringify(duplicates)}`);
  }
  await ledgerModel.collection.dropIndex(legacyLedgerIndex.name);
  log(`Removed legacy non-unique ledger index: ${legacyLedgerIndex.name}`);
}

async function initializeApplicationIndexes({
  models = APPLICATION_MODELS,
  requiredUniqueIndexes = REQUIRED_UNIQUE_INDEXES,
  log = () => {}
} = {}) {
  await removeLegacyIndexes(models, log);
  await repairOutdatedUniqueIndexes(requiredUniqueIndexes, log);
  for (const Model of models) {
    await Model.createIndexes();
    log(`Indexes ready: ${Model.collection.collectionName}`);
  }
}

module.exports = { APPLICATION_MODELS, REQUIRED_UNIQUE_INDEXES, initializeApplicationIndexes };
