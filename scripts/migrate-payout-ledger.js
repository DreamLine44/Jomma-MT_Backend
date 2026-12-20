require('../src/config/loadEnvironment').loadEnvironmentFiles();
const mongoose = require('mongoose');
const { loadEnv } = require('../src/config/env');

async function main() {
  const config = loadEnv();
  await mongoose.connect(config.mongoUri);
  const ledger = mongoose.connection.collection('ledgerentries');
  const legacy = await ledger.find({ account: 'PAYOUT_CLEARING', entryType: 'CUSTOMER_PAYOUT' }).toArray();
  const updates = [];

  for (const credit of legacy) {
    const debit = await ledger.findOne({
      transactionId: credit.transactionId,
      currency: credit.currency,
      account: 'AGENT_WALLET_RESERVED',
      debitMinor: { $gt: 0 }
    });
    if (!debit || !debit.owner || debit.debitMinor !== credit.creditMinor) {
      throw new Error(`Cannot safely migrate payout ledger transaction ${credit.transactionId}. No matching reserved-wallet debit was found.`);
    }
    updates.push({ _id: credit._id, owner: debit.owner });
  }

  for (const item of updates) {
    await ledger.updateOne(
      { _id: item._id, account: 'PAYOUT_CLEARING' },
      { $set: { account: 'AGENT_WALLET_PAID_OUT', owner: item.owner } }
    );
  }

  const remaining = await ledger.countDocuments({ account: 'PAYOUT_CLEARING', entryType: 'CUSTOMER_PAYOUT' });
  if (remaining) throw new Error(`Migration incomplete: ${remaining} legacy payout ledger rows remain.`);
  console.log(`Payout ledger migration complete. Updated ${updates.length} row(s).`);
}

main().catch((error) => {
  console.error('Payout ledger migration failed:', error.message);
  process.exitCode = 1;
}).finally(async () => {
  await mongoose.disconnect().catch(() => {});
});
