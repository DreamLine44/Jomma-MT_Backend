'use strict';

const LedgerEntry = require('../models/LedgerEntry');
const Wallet = require('../models/Wallet');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const { pagination, isValidObjectId } = require('../validators/commonValidators');
const { withTransaction } = require('../services/transactionService');

function validateLedgerFilters(query) {
  const filter = {};
  for (const field of ['currency', 'entryType', 'reference', 'transactionId']) {
    if (query[field] === undefined) continue;
    if (typeof query[field] !== 'string' || query[field].length > 120) {
      throw new AppError(`Invalid ${field} filter.`);
    }
    filter[field] = query[field];
  }
  if (filter.currency && !['EUR', 'GBP', 'GMD'].includes(filter.currency)) {
    throw new AppError('Unsupported ledger currency filter.');
  }
  return filter;
}

module.exports = () => ({
  listMyLedgerEntries: asyncHandler(async (req, res) => {
    const filter = {
      owner: req.user._id,
      account: { $in: ['AGENT_WALLET_AVAILABLE', 'AGENT_WALLET_RESERVED', 'AGENT_WALLET_PAID_OUT'] }
    };
    if (req.query.currency !== undefined) {
      if (typeof req.query.currency !== 'string' || !['EUR', 'GBP', 'GMD'].includes(req.query.currency)) {
        throw new AppError('Unsupported ledger currency filter.');
      }
      filter.currency = req.query.currency;
    }
    if (req.query.entryType !== undefined) {
      if (typeof req.query.entryType !== 'string' || req.query.entryType.length > 80) {
        throw new AppError('Invalid ledger entry type filter.');
      }
      filter.entryType = req.query.entryType;
    }

    const paging = pagination(req.query, 50, 100);
    const [rows, total] = await Promise.all([
      LedgerEntry.find(filter).populate('createdBy', 'name role')
        .sort({ createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit),
      LedgerEntry.countDocuments(filter)
    ]);
    res.json({ success: true, data: rows, pagination: { page: paging.page, limit: paging.limit, total } });
  }),

  listLedgerEntries: asyncHandler(async (req, res) => {
    const filter = validateLedgerFilters(req.query);
    const paging = pagination(req.query, 50, 200);
    const [rows, total] = await Promise.all([
      LedgerEntry.find(filter).populate('owner', 'name email').populate('createdBy', 'name')
        .sort({ createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit),
      LedgerEntry.countDocuments(filter)
    ]);
    res.json({ success: true, data: rows, pagination: { page: paging.page, limit: paging.limit, total } });
  }),

  reconcileLedger: asyncHandler(async (req, res) => {
    const discrepancies = await LedgerEntry.aggregate([
      {
        $group: {
          _id: { transactionId: '$transactionId', currency: '$currency' },
          debits: { $sum: '$debitMinor' },
          credits: { $sum: '$creditMinor' },
          lineCount: { $sum: 1 }
        }
      },
      { $match: { $expr: { $or: [{ $ne: ['$debits', '$credits'] }, { $lt: ['$lineCount', 2] }] } } },
      { $limit: 500 }
    ]);
    res.json({ success: true, data: { balanced: discrepancies.length === 0, discrepancies } });
  }),

  reconcileAgentWallet: asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.agentId)) throw new AppError('Invalid agent ID.');

    const result = await withTransaction(async (session) => {
      const wallets = await Wallet.find({ agent: req.params.agentId }).session(session);
      if (!wallets.length) throw new AppError('Agent wallets not found.', 404);

      const data = [];
      for (const wallet of wallets) {
        const entries = await LedgerEntry.aggregate([
          {
            $match: {
              owner: wallet.agent,
              currency: wallet.currency,
              account: { $in: ['AGENT_WALLET_AVAILABLE', 'AGENT_WALLET_RESERVED', 'AGENT_WALLET_PAID_OUT'] }
            }
          },
          { $group: { _id: '$account', debits: { $sum: '$debitMinor' }, credits: { $sum: '$creditMinor' } } }
        ]).session(session);

        const net = (account) => {
          const row = entries.find((entry) => entry._id === account);
          return (row?.credits || 0) - (row?.debits || 0);
        };
        const ledger = {
          availableMinor: net('AGENT_WALLET_AVAILABLE'),
          reservedMinor: net('AGENT_WALLET_RESERVED'),
          paidOutMinor: net('AGENT_WALLET_PAID_OUT')
        };
        const snapshot = {
          availableMinor: wallet.availableMinor,
          reservedMinor: wallet.reservedMinor,
          paidOutMinor: wallet.paidOutMinor
        };
        data.push({ currency: wallet.currency, wallet: snapshot, ledger,
          balanced: snapshot.availableMinor === ledger.availableMinor &&
            snapshot.reservedMinor === ledger.reservedMinor &&
            snapshot.paidOutMinor === ledger.paidOutMinor
        });
      }
      return { agentId: req.params.agentId, balanced: data.every((item) => item.balanced), wallets: data };
    });

    res.json({ success: true, data: result });
  })
});
