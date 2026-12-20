'use strict';

const { LEDGER_ACCOUNTS } = require('../constants/domain');
const CURRENCIES = ['EUR', 'GBP', 'GMD'];

function validateLedgerLines(lines) {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new Error('A ledger transaction must contain at least two lines.');
  }

  const currencies = new Set();
  let debits = 0n;
  let credits = 0n;

  for (const line of lines) {
    if (!line || !LEDGER_ACCOUNTS.includes(line.account)) {
      throw new Error('Ledger transaction contains an unsupported account.');
    }
    if (!CURRENCIES.includes(line.currency)) {
      throw new Error('Ledger transaction contains an unsupported currency.');
    }
    currencies.add(line.currency);
    const debit = line.debitMinor ?? 0;
    const credit = line.creditMinor ?? 0;
    if (!Number.isSafeInteger(debit) || !Number.isSafeInteger(credit) ||
        (debit > 0) === (credit > 0) || debit < 0 || credit < 0) {
      throw new Error('Each ledger line must contain exactly one positive safe-integer debit or credit.');
    }
    if (line.account.startsWith('AGENT_WALLET_') && !line.owner) {
      throw new Error('Agent wallet ledger lines must identify their owner.');
    }
    debits += BigInt(debit);
    credits += BigInt(credit);
  }

  if (currencies.size !== 1) {
    throw new Error('Each ledger transaction must balance within one currency.');
  }
  if (debits !== credits) {
    throw new Error('Ledger transaction is not balanced; debit and credit totals must match.');
  }
  return true;
}

module.exports = { validateLedgerLines };
