const test = require('node:test');
const assert = require('node:assert/strict');

function assertDisposableUri(uri) {
  const parsed = new URL(uri);
  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\/+/, '').split('/')[0]);
  if (!/(test|development)/i.test(databaseName)) {
    throw new Error('TEST_MONGODB_URI must point to a disposable database whose name contains test or development.');
  }
}

async function connectWithRetry(uri) {
  const mongoose = require('mongoose');
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await mongoose.connect(uri, {
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 5000
      });
      return mongoose;
    } catch (error) {
      lastError = error;
      await mongoose.disconnect().catch(() => {});
      if (attempt < 3) await new Promise(resolve => setTimeout(resolve, attempt * 1500));
    }
  }
  throw lastError;
}

test('MongoDB replica set supports atomic transactions and rollback', {
  skip: !process.env.TEST_MONGODB_URI
}, async () => {
  assertDisposableUri(process.env.TEST_MONGODB_URI);
  const mongoose = await connectWithRetry(process.env.TEST_MONGODB_URI);
  const collectionName = `jomma_transaction_test_${Date.now()}`;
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
  assertDisposableUri(process.env.TEST_MONGODB_URI);
  const mongoose = await connectWithRetry(process.env.TEST_MONGODB_URI);
  const collectionName = `jomma_wallet_test_${Date.now()}`;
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
