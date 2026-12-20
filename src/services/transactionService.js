'use strict';

const mongoose = require('mongoose');

/**
 * Run a group of MongoDB writes atomically.
 * No non-transactional fallback is permitted for financial operations.
 */
async function withTransaction(work) {
  if (mongoose.connection.readyState !== 1) {
    throw new Error('MongoDB must be connected before starting a transaction.');
  }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(
      async () => {
        result = await work(session);
      },
      {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
        readPreference: 'primary'
      }
    );
    return result;
  } finally {
    await session.endSession();
  }
}

module.exports = { withTransaction };
