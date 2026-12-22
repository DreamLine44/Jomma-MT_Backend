const test = require('node:test');
const assert = require('node:assert/strict');

test('MongoDB replica set supports atomic transactions and rollback', {
  skip: !process.env.TEST_MONGODB_URI
}, async () => {
  const mongoose = require('mongoose');
  const collectionName = `jomma_transaction_test_${Date.now()}`;
  await mongoose.connect(process.env.TEST_MONGODB_URI);
  const collection = mongoose.connection.collection(collectionName);
  const session = await mongoose.startSession();

  try {
    await session.withTransaction(async () => {
      await collection.insertOne({ marker: 'must-rollback' }, { session });
      throw new Error('intentional rollback');
    }).catch((error) => {
      assert.match(error.message, /intentional rollback/);
    });

    assert.equal(await collection.countDocuments({ marker: 'must-rollback' }), 0);
  } finally {
    await session.endSession();
    await collection.drop().catch(() => {});
    await mongoose.disconnect();
  }
});

test('MongoDB replica set serializes concurrent balance increments', {
  skip: !process.env.TEST_MONGODB_URI
}, async () => {
  const mongoose = require('mongoose');
  const collectionName = `jomma_wallet_test_${Date.now()}`;
  await mongoose.connect(process.env.TEST_MONGODB_URI);
  const collection = mongoose.connection.collection(collectionName);
  await collection.insertOne({ availableMinor: 1000 });

  try {
    await Promise.all([100, 200].map(async (amount) => {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          await collection.updateOne({}, { $inc: { availableMinor: amount } }, { session });
        });
      } finally {
        await session.endSession();
      }
    }));
    assert.equal((await collection.findOne({}))?.availableMinor, 1300);
  } finally {
    await collection.drop().catch(() => {});
    await mongoose.disconnect();
  }
});
