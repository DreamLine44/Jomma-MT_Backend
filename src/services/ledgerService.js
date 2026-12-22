'use strict';

const LedgerEntry = require('../models/LedgerEntry');
const { validateLedgerLines } = require('../utils/ledger');

/** Post one balanced, single-currency ledger transaction atomically. */
async function postLedgerTransaction({ lines, session }) {
  if (!session) throw new Error('A MongoDB transaction session is required to post ledger entries.');
  validateLedgerLines(lines);
  return LedgerEntry.create(lines, { session, ordered: true });
}

module.exports = { postLedgerTransaction };
