const { CURRENCIES } = require('../constants/domain');
const { isValidObjectId, pagination } = require('../validators/commonValidators');
const ExchangeRate = require('../models/ExchangeRate');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/auditService');
const { withTransaction } = require('../services/transactionService');

module.exports = (config) => ({
  getCurrentRates: asyncHandler(async (req, res) => {
    const { from, to } = req.query;
    if (!CURRENCIES.includes(from) || !CURRENCIES.includes(to)) throw new AppError('Supported currencies are EUR, GBP and GMD.');
    if (from === to) return res.json({ success: true, data: { baseCurrency: from, quoteCurrency: to, rate: 1 } });
    const row = await ExchangeRate.findOne({ baseCurrency: from, quoteCurrency: to, status: 'ACTIVE', effectiveAt: { $lte: new Date() } }).sort({ effectiveAt: -1, createdAt: -1 });
    if (!row) throw new AppError('No active exchange rate is configured for this currency pair.', 404);
    res.json({ success: true, data: row });
  }),
  listRates: asyncHandler(async (req, res) => {
    const filter = {};
    if (req.query.baseCurrency) {
      if (!CURRENCIES.includes(req.query.baseCurrency)) throw new AppError('Unsupported base currency.');
      filter.baseCurrency = req.query.baseCurrency;
    }
    if (req.query.quoteCurrency) {
      if (!CURRENCIES.includes(req.query.quoteCurrency)) throw new AppError('Unsupported quote currency.');
      filter.quoteCurrency = req.query.quoteCurrency;
    }
    const paging = pagination(req.query, 50, 100);
    const [rows, total] = await Promise.all([ExchangeRate.find(filter).sort({ effectiveAt: -1, createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit), ExchangeRate.countDocuments(filter)]);
    res.json({ success: true, data: rows, pagination: { page: paging.page, limit: paging.limit, total } });
  }),
  createRate: asyncHandler(async (req, res) => {
    const { baseCurrency, quoteCurrency, rate, note } = req.body;
    if (typeof rate !== 'number' && typeof rate !== 'string') throw new AppError('Rate must be a number.');
    const numericRate = Number(rate);
    if (!CURRENCIES.includes(baseCurrency) || !CURRENCIES.includes(quoteCurrency) || baseCurrency === quoteCurrency || !Number.isFinite(numericRate) || numericRate <= 0 || numericRate > 1000000) {
      throw new AppError('Provide a supported, different currency pair and a positive rate no greater than 1,000,000.');
    }
    const row = await withTransaction(async (session) => {
      const created = (await ExchangeRate.create([{
        baseCurrency, quoteCurrency, rate: numericRate, note: String(note || '').slice(0, 300), createdBy: req.user._id
      }], { session }))[0];
      await audit(req, 'EXCHANGE_RATE_CREATED', 'ExchangeRate', created.id, null, { baseCurrency, quoteCurrency, rate: created.rate }, null, session);
      return created;
    });
    res.status(201).json({ success: true, data: row });
  }),
  updateRateStatus: asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) throw new AppError('Invalid exchange-rate ID.');
    const { status } = req.body;
    const reason = String(req.body.reason || '').trim();
    if (!['ACTIVE', 'INACTIVE'].includes(status) || reason.length < 5 || reason.length > 500) throw new AppError('Provide ACTIVE or INACTIVE and a reason of 5–500 characters.');
    const row = await withTransaction(async (session) => {
      const record = await ExchangeRate.findById(req.params.id).session(session);
      if (!record) throw new AppError('Exchange rate not found.', 404);
      const before = { status: record.status };
      record.status = status;
      await record.save({ session });
      await audit(req, 'EXCHANGE_RATE_STATUS_CHANGED', 'ExchangeRate', record.id, before, { status }, reason, session);
      return record;
    });
    res.json({ success: true, data: row });
  })
});
