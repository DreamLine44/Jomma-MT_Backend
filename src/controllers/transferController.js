const { CURRENCIES, TRANSFER_STATUSES } = require('../constants/domain');
const { isValidObjectId, pagination } = require('../validators/commonValidators');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const crypto = require('crypto');
const Transfer = require('../models/Transfer');
const TransferArchive = require('../models/TransferArchive');
const User = require('../models/User');
const Wallet = require('../models/Wallet');
const Notification = require('../models/Notification');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/auditService');
const { postLedgerTransaction } = require('../services/ledgerService');
const { withTransaction } = require('../services/transactionService');
const { toMinorUnits, multiplyMinorByRate } = require('../utils/money');
const { buildReceiptPdf } = require('../utils/receiptPdf');
const { buildTransferReportPdf } = require('../utils/transferReportPdf');
const ExchangeRate = require('../models/ExchangeRate');
const BusinessSettings = require('../models/BusinessSettings');
const realtimeIntegration = require('../services/realtimeIntegration');

const transferStatusActivityKeys = ['transfers', 'transferStats', 'payments', 'receipts', 'notifications', 'audit'];
const transferFinancialActivityKeys = [...transferStatusActivityKeys, 'wallets', 'summary', 'ledger'];
const PDF_EXPORT_MAX_RECORDS = 500;

async function getBusinessBranding(config) {
  const settings = await BusinessSettings.findById('business-profile').lean();
  return {
    businessName: settings?.businessName ?? config.businessName ?? 'JOMMA-MT',
    businessPhone: settings?.businessPhone ?? config.businessPhone ?? '',
    businessAddress: settings?.businessAddress ?? config.businessAddress ?? ''
  };
}

function getReceiptLanguage(req) {
  return /^es(?:-|,|;|$)/i.test(String(req.get('accept-language') || '')) ? 'es' : 'en';
}

function canIssueReceipt(transfer) {
  return ['APPROVED', 'ASSIGNED', 'PROCESSING', 'ON_HOLD', 'PAID'].includes(transfer.status) ||
    (transfer.status === 'CANCELLED' && Boolean(transfer.approvedAt));
}

function requireTransferRead(req) {
  if (req.user.role === 'ADMIN' && !(Array.isArray(req.user.permissions) && req.user.permissions.includes('TRANSFERS_READ'))) {
    throw new AppError('Your account does not have transfer-reading permission.', 403);
  }
}

function transferVisibilityFilter(user) {
  if (user.role === 'AGENT') return { $or: [{ assignedAgent: user._id }, { sourceAgent: user._id }] };
  if (user.role === 'CUSTOMER') return { sender: user._id };
  return {};
}

function transferListStages(filter, userId, archiveView = null, prioritySort = false) {
  const archiveField = archiveView === 'important' ? 'importantAt' : 'archivedAt';
  return [
    { $match: filter },
    {
      $lookup: {
        from: TransferArchive.collection.name,
        let: { transferId: '$_id' },
        pipeline: [
          { $match: { $expr: { $and: [{ $eq: ['$transfer', '$$transferId'] }, { $eq: ['$user', userId] }] } } },
          { $project: { _id: 0, archivedAt: 1, importantAt: 1 } }
        ],
        as: 'archiveState'
      }
    },
    { $set: { archiveState: { $ifNull: [{ $arrayElemAt: ['$archiveState', 0] }, null] } } },
    ...(archiveView
      ? [{ $match: { [`archiveState.${archiveField}`]: { $ne: null } } }]
      : [{ $match: { 'archiveState.archivedAt': null } }]),
    ...(prioritySort ? [{
      $addFields: {
        _priority: {
          $switch: {
            branches: [
              { case: { $eq: ['$status', 'PENDING_APPROVAL'] }, then: 0 },
              { case: { $in: ['$status', ['ASSIGNED', 'PROCESSING', 'ON_HOLD']] }, then: 1 },
              { case: { $eq: ['$status', 'APPROVED'] }, then: 2 }
            ],
            default: 3
          }
        }
      }
    }] : []),
  ];
}

function transferListPipeline(filter, sort, paging, userId, archiveView = null, prioritySort = false) {
  return [
    ...transferListStages(filter, userId, archiveView, prioritySort),
    { $sort: sort },
    { $facet: { data: [{ $skip: paging.skip }, { $limit: paging.limit }], total: [{ $count: 'count' }] } }
  ];
}

async function findAccessibleTransfer(req) {
  requireTransferRead(req);
  const row = await Transfer.findOne({ _id: req.params.id, ...transferVisibilityFilter(req.user) });
  if (!row) throw new AppError('Transfer not found.', 404);
  return row;
}

async function updatePersonalTransferState(req, res, { field, value, action, reason }) {
  if (typeof value !== 'boolean') throw new AppError(`${field === 'archivedAt' ? 'archived' : 'important'} must be true or false.`);
  const transfer = await findAccessibleTransfer(req);
  if (field === 'archivedAt' && value && !['PAID', 'REJECTED', 'CANCELLED'].includes(transfer.status)) {
    throw new AppError('Only completed, rejected or cancelled transfers can be archived.', 409, 'TRANSFER_NOT_ARCHIVABLE');
  }

  const filter = { user: req.user._id, transfer: transfer._id };
  const state = await withTransaction(async session => {
    const current = await TransferArchive.findOne(filter).session(session).lean();
    const wasSet = Boolean(current?.[field]);
    if (wasSet === value) return current;

    const update = { $set: { [field]: value ? new Date() : null } };
    const updated = await TransferArchive.findOneAndUpdate(filter, update, {
      new: true,
      upsert: value,
      setDefaultsOnInsert: true,
      runValidators: true,
      session
    }).lean();
    await audit(req, action, 'Transfer', transfer._id, { [field]: current?.[field] || null }, { [field]: updated?.[field] || null }, reason, session);
    return updated;
  });
  realtimeIntegration.emitActivity({
    event: action.toLowerCase().replaceAll('_', '-'),
    keys: ['transfers', 'audit'],
    userIds: [req.user._id],
    resourceType: 'Transfer',
    resourceId: transfer.id
  });
  res.json({
    success: true,
    data: {
      archivedAt: state?.archivedAt || null,
      importantAt: state?.importantAt || null
    }
  });
}

function parseDateFilter(value, label) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new AppError(`Invalid ${label} date. Use YYYY-MM-DD.`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new AppError(`Invalid ${label} date. Use YYYY-MM-DD.`);
  }
  return parsed;
}

function buildTransferQuery(req, { receiptsOnly = false, payoutsOnly = false } = {}) {
  const filter = {};
  if (req.user.role === 'AGENT') {
    if (payoutsOnly) filter.assignedAgent = req.user._id;
    else filter.$and = [{ $or: [{ assignedAgent: req.user._id }, { sourceAgent: req.user._id }] }];
  }
  if (req.user.role === 'CUSTOMER') filter.sender = req.user._id;

  if (payoutsOnly) filter.status = 'PAID';
  if (receiptsOnly) {
    filter.$or = [
      { status: { $in: ['APPROVED', 'ASSIGNED', 'PROCESSING', 'ON_HOLD', 'PAID'] } },
      { status: 'CANCELLED', approvedAt: { $exists: true, $ne: null } }
    ];
  }
  if (req.query.status !== undefined && payoutsOnly && req.query.status !== 'PAID') {
    throw new AppError('Payout exports only include paid transfers.');
  }
  if (req.query.status !== undefined && !payoutsOnly) {
    if (typeof req.query.status !== 'string') throw new AppError('Invalid transfer status filter.');
    if (req.query.status === 'ACTIVE') {
      filter.status = { $in: ['PENDING_APPROVAL', 'APPROVED', 'ASSIGNED', 'PROCESSING', 'ON_HOLD'] };
    } else if (req.query.status === 'ARCHIVE') {
      filter.status = { $in: ['PAID', 'REJECTED', 'CANCELLED'] };
    } else if (req.query.status === 'AWAITING_APPROVAL') {
      filter.status = 'PENDING_APPROVAL';
    } else if (req.query.status === 'CONFIRMED') {
      filter.status = { $in: ['APPROVED', 'ASSIGNED', 'PROCESSING', 'ON_HOLD'] };
    } else if (req.query.status === 'COMPLETED') {
      filter.status = 'PAID';
    } else if (req.query.status === 'CLOSED') {
      filter.status = { $in: ['REJECTED', 'CANCELLED'] };
    } else if (req.query.status !== 'ALL') {
      if (!TRANSFER_STATUSES.includes(req.query.status)) throw new AppError('Invalid transfer status filter.');
      filter.status = req.query.status;
    }
  }
  if (req.query.reference !== undefined) {
    if (typeof req.query.reference !== 'string' || req.query.reference.length > 40) throw new AppError('Invalid transfer reference filter.');
    filter.reference = req.query.reference;
  }
  if (req.query.agentId !== undefined && ['SUPER_ADMIN', 'ADMIN'].includes(req.user.role)) {
    if (!isValidObjectId(req.query.agentId)) throw new AppError('Invalid agent ID filter.');
    (filter.$and ||= []).push({ $or: [{ assignedAgent: req.query.agentId }, { sourceAgent: req.query.agentId }] });
  }
  if (req.query.q !== undefined) {
    if (typeof req.query.q !== 'string' || req.query.q.length > 80) throw new AppError('Invalid transfer search query.');
    const q = req.query.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (q) (filter.$and ||= []).push({ $or: ['recipientName', 'recipientPhone', 'senderName', 'senderPhone', 'reference'].map(field => ({ [field]: { $regex: q, $options: 'i' } })) });
  }

  const fromDate = parseDateFilter(req.query.fromDate, 'start');
  const toDate = parseDateFilter(req.query.toDate, 'end');
  if (fromDate && toDate && fromDate > toDate) throw new AppError('Start date must be on or before end date.');
  if (fromDate || toDate) {
    filter.createdAt = {};
    if (fromDate) filter.createdAt.$gte = fromDate;
    if (toDate) {
      const endExclusive = new Date(toDate);
      endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
      filter.createdAt.$lt = endExclusive;
    }
  }

  const sortableFields = ['createdAt', 'status', 'reference', 'sourceAmountMinor', 'payoutAmountMinor', 'priority'];
  const sortBy = req.query.sortBy === undefined ? 'createdAt' : req.query.sortBy;
  const sortOrder = req.query.sortOrder === undefined ? 'desc' : req.query.sortOrder;
  if (typeof sortBy !== 'string' || !sortableFields.includes(sortBy) || !['asc', 'desc'].includes(sortOrder)) {
    throw new AppError('Invalid transfer sort option.');
  }
  const direction = sortOrder === 'asc' ? 1 : -1;
  return {
    filter,
    sort: sortBy === 'priority'
      ? { _priority: direction, createdAt: -1, _id: -1 }
      : { [sortBy]: direction, _id: direction },
    prioritySort: sortBy === 'priority'
  };
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function amountForCsv(minorUnits) {
  if (!Number.isSafeInteger(minorUnits)) return '';
  const amount = BigInt(minorUnits);
  return formatMinorUnits(amount);
}

function formatMinorUnits(amount) {
  const whole = amount / 100n;
  const fraction = String(amount % 100n).padStart(2, '0');
  return `${whole}.${fraction}`;
}

function summaryCsvRow(label, { count, sentAmount, sentCurrency, payoutAmount, payoutCurrency } = {}) {
  const cells = Array(22).fill('');
  cells[0] = 'SUMMARY';
  cells[1] = label;
  if (count !== undefined) cells[2] = count;
  if (sentAmount !== undefined) {
    cells[12] = sentAmount;
    cells[13] = sentCurrency;
  }
  if (payoutAmount !== undefined) {
    cells[14] = payoutAmount;
    cells[15] = payoutCurrency;
  }
  return `${cells.map(csvCell).join(',')}\r\n`;
}

async function* transferCsvRows(cursor) {
  const sourceTotals = new Map();
  const payoutTotals = new Map();
  let count = 0;
  yield '\uFEFFRecord type,Reference,Status,Created at,Admin approval,Assigned at,Agent confirmed at,Paid at,Sender,Sender phone,Recipient,Recipient phone,Sent amount,Sent currency,Payout amount,Payout currency,Exchange rate,Sender-side agent,Recipient-side agent,Status reason,Created by,Creator role\r\n';
  for await (const row of cursor) {
    count += 1;
    sourceTotals.set(row.sourceCurrency, (sourceTotals.get(row.sourceCurrency) || 0n) + BigInt(row.sourceAmountMinor));
    payoutTotals.set(row.payoutCurrency, (payoutTotals.get(row.payoutCurrency) || 0n) + BigInt(row.payoutAmountMinor));
    yield [
      'TRANSACTION',
      row.reference,
      row.status,
      row.createdAt ? new Date(row.createdAt).toISOString() : '',
      row.approvedAt ? new Date(row.approvedAt).toISOString() : '',
      row.assignedAt ? new Date(row.assignedAt).toISOString() : '',
      row.acceptedAt ? new Date(row.acceptedAt).toISOString() : '',
      row.paidAt ? new Date(row.paidAt).toISOString() : '',
      row.senderName,
      row.senderPhone,
      row.recipientName,
      row.recipientPhone,
      amountForCsv(row.sourceAmountMinor),
      row.sourceCurrency,
      amountForCsv(row.payoutAmountMinor),
      row.payoutCurrency,
      row.exchangeRate,
      row.sourceAgent?.name,
      row.assignedAgent?.name,
      row.rejectedReason || row.cancelledReason || row.holdReason || '',
      row.createdBy?.name || row.createdBy?.email || '',
      row.createdBy?.role || ''
    ].map(csvCell).join(',') + '\r\n';
  }
  yield '\r\n';
  yield summaryCsvRow('Total matching records', { count });
  for (const currency of CURRENCIES) {
    if (sourceTotals.has(currency)) yield summaryCsvRow(`Total sent (${currency})`, { sentAmount: formatMinorUnits(sourceTotals.get(currency)), sentCurrency: currency });
  }
  for (const currency of CURRENCIES) {
    if (payoutTotals.has(currency)) yield summaryCsvRow(`Total payout (${currency})`, { payoutAmount: formatMinorUnits(payoutTotals.get(currency)), payoutCurrency: currency });
  }
}

module.exports = (config) => ({
  createTransfer: asyncHandler(async(req,res)=>{
  const b=req.body;
  for(const k of [...(req.user.role==='CUSTOMER'?[]:['senderName']),'recipientName','recipientPhone','sourceCurrency','sourceAmount','payoutCurrency']) if(b[k]===undefined||b[k]===null||String(b[k]).trim()==='') throw new AppError(`${k} is required.`);
  for (const field of ['recipientName','recipientPhone']) if (typeof b[field] !== 'string') throw new AppError(`${field} must be text.`);
  if (req.user.role !== 'CUSTOMER' && typeof b.senderName !== 'string') throw new AppError('senderName must be text.');
  if (b.senderPhone !== undefined && typeof b.senderPhone !== 'string') throw new AppError('senderPhone must be text.');
  const senderName=req.user.role==='CUSTOMER'?req.user.name:b.senderName.trim(),recipientName=b.recipientName.trim(),recipientPhone=b.recipientPhone.trim(),senderPhone=req.user.role==='CUSTOMER'?(req.user.phone||''):(b.senderPhone||'').trim();
  if(senderName.length>100||recipientName.length>100||recipientPhone.length>30||senderPhone.length>30) throw new AppError('Sender or recipient details exceed the allowed length.');
  if(!CURRENCIES.includes(b.sourceCurrency)||!CURRENCIES.includes(b.payoutCurrency)) throw new AppError('Unsupported transfer currency.');
  const isAdmin=['SUPER_ADMIN','ADMIN'].includes(req.user.role);
  if (b.sourceAgentId !== undefined && !isAdmin) throw new AppError('Only an administrator can select a sender-side agent.',403,'PERMISSION_DENIED');
  const pricingOverrideRequested = (b.exchangeRate!==undefined && b.exchangeRate!=='') || (b.payoutAmount!==undefined && b.payoutAmount!=='');
  if(pricingOverrideRequested && (!isAdmin || (req.user.role!=='SUPER_ADMIN' && !(Array.isArray(req.user.permissions) && req.user.permissions.includes('TRANSFERS_OVERRIDE_PRICING'))))) throw new AppError('You do not have permission to override configured pricing.',403,'PERMISSION_DENIED');
  if(b.pricingOverrideReason!==undefined&&typeof b.pricingOverrideReason!=='string')throw new AppError('Pricing override reason must be text.');
  const pricingOverrideReason=String(b.pricingOverrideReason||'').trim();
  if(pricingOverrideRequested && (pricingOverrideReason.length<5 || pricingOverrideReason.length>500)) throw new AppError('A pricing override reason of 5–500 characters is required.');
  if(!pricingOverrideRequested && b.pricingOverrideReason!==undefined) throw new AppError('A pricing override reason is only accepted when pricing is overridden.');
  const sourceAmountMinor=toMinorUnits(b.sourceAmount,b.sourceCurrency);
  const idempotencyKey=String(req.get('Idempotency-Key')||'').trim();
  if(!idempotencyKey||idempotencyKey.length>120) throw new AppError('A unique Idempotency-Key (maximum 120 characters) is required.');
  let recipientAgentId=isAdmin?b.recipientAgentId:undefined;
  if(isAdmin&&!isValidObjectId(recipientAgentId))throw new AppError('Select an active payout agent before creating an administrator transfer.');
  if(recipientAgentId)recipientAgentId=String(recipientAgentId).toLowerCase();
  if(!isAdmin&&b.recipientAgentId!==undefined)throw new AppError('Only an administrator can select the payout agent.',403,'PERMISSION_DENIED');
  if(req.user.role==='ADMIN'&&(!Array.isArray(req.user.permissions)||!req.user.permissions.includes('TRANSFERS_ASSIGN')))throw new AppError('Your account does not have permission to assign a payout agent.',403,'PERMISSION_DENIED');
  let sourceAgentId=req.user.role==='AGENT'?req.user._id:undefined;
  if(b.sourceAgentId&&isAdmin){if(!isValidObjectId(b.sourceAgentId))throw new AppError('Invalid sender-side agent ID.');sourceAgentId=String(b.sourceAgentId).toLowerCase();}
  const manualRate=b.exchangeRate!==undefined&&b.exchangeRate!==''?Number(b.exchangeRate):null;
  const manualPayoutMinor=isAdmin&&b.payoutAmount!==undefined&&b.payoutAmount!==''?toMinorUnits(b.payoutAmount,b.payoutCurrency):null;
  const idempotencyPayloadHash=crypto.createHash('sha256').update(JSON.stringify({senderName,senderPhone,recipientName,recipientPhone,sourceCurrency:b.sourceCurrency,sourceAmountMinor,payoutCurrency:b.payoutCurrency,manualRate,manualPayoutMinor,pricingOverrideReason,sourceAgentId:String(sourceAgentId||''),recipientAgentId:String(recipientAgentId||'')})).digest('hex');
  if(idempotencyKey){const prior=await Transfer.findOne({createdBy:req.user._id,idempotencyKey});if(prior){if(prior.idempotencyPayloadHash!==idempotencyPayloadHash)throw new AppError('This Idempotency-Key was already used with a different transfer payload.',409,'IDEMPOTENCY_CONFLICT');return res.status(200).json({success:true,data:prior,replayed:true});}}
  if(b.sourceAgentId&&isAdmin){const sourceAgent=await User.findOne({_id:sourceAgentId,role:'AGENT',status:'ACTIVE'});if(!sourceAgent)throw new AppError('The selected sender-side agent is not active.',404);sourceAgentId=sourceAgent._id;}
  let rate;
  if(b.sourceCurrency===b.payoutCurrency) rate=1;
  else if(isAdmin&&manualRate!==null) rate=manualRate;
  else { const maxRateAgeHours = config.rateMaxAgeHours || 24; const activeRate=await ExchangeRate.findOne({baseCurrency:b.sourceCurrency,quoteCurrency:b.payoutCurrency,status:'ACTIVE',effectiveAt:{$lte:new Date(),$gte:new Date(Date.now()-maxRateAgeHours*60*60*1000)}}).sort({effectiveAt:-1,createdAt:-1}); if(!activeRate) throw new AppError('No current exchange rate is configured for this currency pair. Ask an administrator to publish a fresh rate.',409,'RATE_UNAVAILABLE'); rate=activeRate.rate; }
  if(!Number.isFinite(rate)||rate<0.000001||rate>1000000||(b.sourceCurrency===b.payoutCurrency&&(rate!==1||(manualRate!==null&&manualRate!==1)))) throw new AppError('A valid exchange rate is required; same-currency transfers must use 1.');
  const calculatedPayoutMinor=multiplyMinorByRate(sourceAmountMinor,rate);
  const payoutAmountMinor=manualPayoutMinor!==null?manualPayoutMinor:calculatedPayoutMinor;
  if(!Number.isSafeInteger(payoutAmountMinor)||payoutAmountMinor<1||(b.sourceCurrency===b.payoutCurrency&&payoutAmountMinor!==sourceAmountMinor)) throw new AppError('The payout amount is invalid or outside the supported range.');
  const reference=`TRF-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
  try {
   const transfer=await withTransaction(async session=>{
    if(idempotencyKey){const prior=await Transfer.findOne({createdBy:req.user._id,idempotencyKey}).session(session);if(prior){if(prior.idempotencyPayloadHash!==idempotencyPayloadHash)throw new AppError('This Idempotency-Key was already used with a different transfer payload.',409,'IDEMPOTENCY_CONFLICT');return prior;}}
    if(sourceAgentId){const sourceLock=await User.updateOne({_id:sourceAgentId,role:'AGENT',status:'ACTIVE'},{$inc:{financialActivityVersion:1}},{session});if(sourceLock.modifiedCount!==1)throw new AppError('The selected sender-side agent is no longer active.',409);}
    let payoutAgent;
    if(recipientAgentId){
      payoutAgent=await User.findOne({_id:recipientAgentId,role:'AGENT',status:'ACTIVE'}).session(session);
      if(!payoutAgent)throw new AppError('The selected payout agent is not active.',404,'TRANSFER_AGENT_UNAVAILABLE');
      const payoutAgentLock=await User.updateOne({_id:recipientAgentId,role:'AGENT',status:'ACTIVE'},{$inc:{financialActivityVersion:1}},{session});
      if(payoutAgentLock.modifiedCount!==1)throw new AppError('The selected payout agent is no longer active.',409,'TRANSFER_AGENT_UNAVAILABLE');
      const wallet=await Wallet.findOne({agent:recipientAgentId,currency:b.payoutCurrency}).session(session);
      if(!wallet||wallet.availableMinor<payoutAmountMinor)throw new AppError('The selected payout agent does not have enough available balance for this transfer.',409,'INSUFFICIENT_FUNDS');
      if(wallet.reservedMinor>Number.MAX_SAFE_INTEGER-payoutAmountMinor||wallet.version>=Number.MAX_SAFE_INTEGER)throw new AppError('The payout agent wallet cannot safely reserve this transfer amount.',409,'WALLET_LIMIT_EXCEEDED');
      wallet.availableMinor-=payoutAmountMinor;
      wallet.reservedMinor+=payoutAmountMinor;
      wallet.version++;
      await wallet.save({session});
      const reservationId=`RSV-${reference}-${crypto.randomBytes(4).toString('hex')}`;
      await postLedgerTransaction({lines:[
        {transactionId:reservationId,account:'AGENT_WALLET_AVAILABLE',owner:recipientAgentId,currency:b.payoutCurrency,debitMinor:payoutAmountMinor,entryType:'TRANSFER_RESERVATION',reference,createdBy:req.user._id},
        {transactionId:reservationId,account:'AGENT_WALLET_RESERVED',owner:recipientAgentId,currency:b.payoutCurrency,creditMinor:payoutAmountMinor,entryType:'TRANSFER_RESERVATION',reference,createdBy:req.user._id}
      ],session});
    }
    const assignedAt=payoutAgent?new Date():undefined;
    const created=(await Transfer.create([{reference,sender:req.user.role==='CUSTOMER'?req.user._id:undefined,sourceAgent:sourceAgentId,assignedAgent:payoutAgent?._id,assignedAt,status:'PENDING_APPROVAL',senderName,senderPhone,recipientName,recipientPhone,sourceCurrency:b.sourceCurrency,sourceAmountMinor,payoutCurrency:b.payoutCurrency,payoutAmountMinor,exchangeRate:rate,rateSource:(isAdmin&&((b.exchangeRate!==undefined&&b.exchangeRate!=='')||(b.payoutAmount!==undefined&&b.payoutAmount!=='')))?'MANUAL':'SYSTEM',createdBy:req.user._id,idempotencyKey:idempotencyKey||undefined,idempotencyPayloadHash:idempotencyKey?idempotencyPayloadHash:undefined,pricingOverrideReason:pricingOverrideRequested?pricingOverrideReason:undefined}],{session}))[0];
    await audit(req,'TRANSFER_CREATED','Transfer',created.id,null,{reference:created.reference,status:created.status,assignedAgent:created.assignedAgent,rateSource:created.rateSource,pricingOverrideReason:created.pricingOverrideReason},pricingOverrideReason||null,session);
    if(payoutAgent)await Notification.create([{user:payoutAgent._id,title:'Transfer assigned',message:`Transfer ${created.reference} is assigned to you and awaits administrator approval.`,type:'TRANSFER'}],{session});
    return created;
   });
   realtimeIntegration.emitActivity({
     event: 'transfer-created',
     keys: transferFinancialActivityKeys,
     userIds: [transfer.createdBy, transfer.assignedAgent, transfer.sourceAgent],
     roles: ['ADMIN', 'SUPER_ADMIN'],
     resourceType: 'Transfer',
     resourceId: transfer.id
   });
   res.status(transfer.reference===reference?201:200).json({success:true,data:transfer,replayed:transfer.reference!==reference});
  } catch(error) { if(error.code===11000&&idempotencyKey){const existing=await Transfer.findOne({createdBy:req.user._id,idempotencyKey});if(existing){if(existing.idempotencyPayloadHash!==idempotencyPayloadHash)throw new AppError('This Idempotency-Key was already used with a different transfer payload.',409,'IDEMPOTENCY_CONFLICT');return res.status(200).json({success:true,data:existing,replayed:true});}} throw error; }
 }),
 listTransferAgents: asyncHandler(async(req,res)=>{
   if(!['SUPER_ADMIN','ADMIN'].includes(req.user.role))throw new AppError('Only administrators can view payout-agent options.',403,'PERMISSION_DENIED');
   const permissions=Array.isArray(req.user.permissions)?req.user.permissions:[];
   if(req.user.role==='ADMIN'&&!permissions.some(permission=>['TRANSFERS_CREATE','TRANSFERS_ASSIGN'].includes(permission)))throw new AppError('Your account does not have permission to view payout-agent options.',403,'PERMISSION_DENIED');
   const rows=await User.find({role:'AGENT',status:'ACTIVE'}).select('_id role status name email').sort({name:1,_id:1}).lean();
   res.json({success:true,data:rows});
 }),
  listTransfers: asyncHandler(async (req, res) => {
    requireTransferRead(req);
    const { filter, sort, prioritySort } = buildTransferQuery(req);
    const paging = pagination(req.query, 25, 100);
    const [result = { data: [], total: [] }] = await Transfer.aggregate(
      transferListPipeline(filter, sort, paging, req.user._id, null, prioritySort)
    );
    const rows = await Transfer.populate(result.data, [
      { path: 'assignedAgent', select: 'name phone' },
      { path: 'sourceAgent', select: 'name phone' },
      { path: 'createdBy', select: 'name role' }
    ]);
    const total = result.total[0]?.count || 0;
    res.json({ success: true, data: rows, pagination: { page: paging.page, limit: paging.limit, total } });
  }),
  listTransferArchive: asyncHandler(async (req, res) => {
    requireTransferRead(req);
    const view = req.query.view === undefined ? 'archived' : req.query.view;
    if (typeof view !== 'string' || !['archived', 'important'].includes(view)) {
      throw new AppError('Invalid archive view.');
    }
    const { filter, sort } = buildTransferQuery(req);
    const paging = pagination(req.query, 25, 100);
    const [result = { data: [], total: [] }] = await Transfer.aggregate(
      transferListPipeline(filter, sort, paging, req.user._id, view)
    );
    const rows = await Transfer.populate(result.data, [
      { path: 'assignedAgent', select: 'name phone' },
      { path: 'sourceAgent', select: 'name phone' },
      { path: 'createdBy', select: 'name role' }
    ]);
    const total = result.total[0]?.count || 0;
    res.json({ success: true, data: rows, pagination: { page: paging.page, limit: paging.limit, total } });
  }),
  updateTransferArchive: asyncHandler(async (req, res) => {
    await updatePersonalTransferState(req, res, {
      field: 'archivedAt',
      value: req.body?.archived,
      action: req.body?.archived ? 'TRANSFER_ARCHIVED' : 'TRANSFER_RESTORED',
      reason: req.body?.archived ? 'User archived transfer.' : 'User restored transfer from archive.'
    });
  }),
  updateTransferImportance: asyncHandler(async (req, res) => {
    await updatePersonalTransferState(req, res, {
      field: 'importantAt',
      value: req.body?.important,
      action: req.body?.important ? 'TRANSFER_MARKED_IMPORTANT' : 'TRANSFER_UNMARKED_IMPORTANT',
      reason: req.body?.important ? 'User marked transfer important.' : 'User removed transfer importance.'
    });
  }),
  exportTransfersCsv: asyncHandler(async (req, res) => {
    requireTransferRead(req);
    const scope = req.query.scope === undefined ? 'all' : req.query.scope;
    if (!['all', 'receipts', 'payouts'].includes(scope)) throw new AppError('Invalid transfer export scope.');
    if (scope === 'receipts' && req.user.role !== 'CUSTOMER') throw new AppError('Receipt-only exports are available to customer accounts.', 403);
    if (scope === 'payouts' && req.user.role === 'CUSTOMER') throw new AppError('Payout exports are unavailable to customer accounts.', 403);
    const { filter, sort, prioritySort } = buildTransferQuery(req, { receiptsOnly: scope === 'receipts', payoutsOnly: scope === 'payouts' });
    const cursor = Transfer.aggregate([
      ...transferListStages(filter, req.user._id, null, prioritySort),
      { $sort: sort },
      {
        $project: {
          reference: 1, status: 1, createdAt: 1, approvedAt: 1, assignedAt: 1, acceptedAt: 1, paidAt: 1,
          senderName: 1, senderPhone: 1, recipientName: 1, recipientPhone: 1, sourceAmountMinor: 1,
          sourceCurrency: 1, payoutAmountMinor: 1, payoutCurrency: 1, exchangeRate: 1, sourceAgent: 1,
          assignedAgent: 1, createdBy: 1, rejectedReason: 1, cancelledReason: 1, holdReason: 1
        }
      },
      ...[
        ['sourceAgent', { name: 1 }],
        ['assignedAgent', { name: 1 }],
        ['createdBy', { name: 1, email: 1, role: 1 }]
      ].flatMap(([field, projection]) => [
        {
          $lookup: {
            from: User.collection.name,
            localField: field,
            foreignField: '_id',
            pipeline: [{ $project: projection }],
            as: field
          }
        },
        { $unwind: { path: `$${field}`, preserveNullAndEmptyArrays: true } }
      ])
    ]).cursor({ batchSize: 100 });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    const exportName = scope === 'receipts' ? 'receipts' : scope === 'payouts' ? 'payouts' : 'transactions';
    res.setHeader('Content-Disposition', `attachment; filename=JT-Transfer-${exportName}.csv`);
    res.setHeader('Cache-Control', 'private, no-store');
    await pipeline(Readable.from(transferCsvRows(cursor)), res);
  }),
  exportTransferReportPdf: asyncHandler(async (req, res) => {
    requireTransferRead(req);
    const scope = req.query.scope === undefined ? 'all' : req.query.scope;
    if (!['all', 'receipts', 'payouts'].includes(scope)) throw new AppError('Invalid transfer export scope.');
    if (scope === 'receipts' && req.user.role !== 'CUSTOMER') throw new AppError('Receipt-only exports are available to customer accounts.', 403);
    if (scope === 'payouts' && req.user.role === 'CUSTOMER') throw new AppError('Payout exports are unavailable to customer accounts.', 403);
    const { filter, sort, prioritySort } = buildTransferQuery(req, { receiptsOnly: scope === 'receipts', payoutsOnly: scope === 'payouts' });
    const records = await Transfer.aggregate([
      ...transferListStages(filter, req.user._id, null, prioritySort),
      { $sort: sort },
      { $limit: PDF_EXPORT_MAX_RECORDS + 1 },
      {
        $project: {
          reference: 1, status: 1, createdAt: 1, senderName: 1, senderPhone: 1,
          recipientName: 1, recipientPhone: 1,
          sourceAmountMinor: 1, sourceCurrency: 1, payoutAmountMinor: 1, payoutCurrency: 1
        }
      }
    ]);
    if (records.length > PDF_EXPORT_MAX_RECORDS) {
      throw new AppError(`PDF reports are limited to ${PDF_EXPORT_MAX_RECORDS} records. Narrow your filters or download the CSV export.`, 413, 'PDF_EXPORT_LIMIT');
    }
    const branding = await getBusinessBranding(config);
    const pdf = buildTransferReportPdf(records, {
      businessName: branding.businessName,
      language: getReceiptLanguage(req)
    });
    const exportName = scope === 'receipts' ? 'receipts' : scope === 'payouts' ? 'payouts' : 'transactions';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=JT-Transfer-${exportName}.pdf`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Length', pdf.length);
    res.send(pdf);
  }),
  getTransferSummary: asyncHandler(async(req,res)=>{
    requireTransferRead(req);
    const filter = {};
    if (req.user.role === 'AGENT') filter.$or = [{ assignedAgent: req.user._id }, { sourceAgent: req.user._id }];
    if (req.user.role === 'CUSTOMER') filter.sender = req.user._id;
    const facets = {
      total: [{ $count: 'count' }],
      byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }]
    };
    if (req.user.role === 'AGENT') {
      facets.assignedByStatus = [
        { $match: { assignedAgent: req.user._id, status: { $in: ['ASSIGNED', 'PROCESSING'] } } },
        { $group: { _id: '$status', count: { $sum: 1 } } }
      ];
    }
    const [summary = { total: [], byStatus: [], assignedByStatus: [] }] = await Transfer.aggregate([
      ...transferListStages(filter, req.user._id),
      { $facet: facets }
    ]);
    const byStatus = Object.fromEntries(TRANSFER_STATUSES.map(status => [
      status,
      summary.byStatus.find(entry => entry._id === status)?.count || 0
    ]));
    const assignedByStatus = req.user.role === 'AGENT'
      ? Object.fromEntries(['ASSIGNED', 'PROCESSING'].map(status => [
        status,
        summary.assignedByStatus.find(entry => entry._id === status)?.count || 0
      ]))
      : {};
    res.json({
      success: true,
      data: {
        total: summary.total[0]?.count || 0,
        byStatus,
        assignedByStatus
      }
    });
  }),
  getTransfer: asyncHandler(async(req,res)=>{if(!isValidObjectId(req.params.id))throw new AppError('Invalid transfer ID.');if(req.user.role==='ADMIN'&&!(Array.isArray(req.user.permissions)&&req.user.permissions.includes('TRANSFERS_READ')))throw new AppError('Your account does not have transfer-reading permission.',403);const row=await Transfer.findById(req.params.id).populate('assignedAgent','name phone').populate('sourceAgent','name phone').populate('createdBy','name role');if(!row)throw new AppError('Transfer not found.',404);if(req.user.role==='AGENT'&&String(row.assignedAgent?._id)!==req.user.id&&String(row.sourceAgent?._id)!==req.user.id)throw new AppError('You cannot view this transfer.',403);if(req.user.role==='CUSTOMER'&&String(row.sender)!==req.user.id)throw new AppError('You cannot view this transfer.',403);res.json({success:true,data:row});}),
  listMyReceipts: asyncHandler(async (req, res) => {
    const paging = pagination(req.query, 25, 100);
    const { filter, sort } = buildTransferQuery(req, { receiptsOnly: true });
    const [rows, total] = await Promise.all([
      Transfer.find(filter)
        .select('reference status senderName recipientName recipientPhone sourceAmountMinor sourceCurrency payoutAmountMinor payoutCurrency createdAt approvedAt assignedAt acceptedAt paidAt assignedAgent createdBy')
        .populate('assignedAgent', 'name')
        .populate('createdBy', 'name role')
        .sort(sort)
        .skip(paging.skip)
        .limit(paging.limit),
      Transfer.countDocuments(filter)
    ]);
    res.json({ success: true, data: rows, pagination: { page: paging.page, limit: paging.limit, total } });
  }),
  downloadReceiptByReference: asyncHandler(async (req, res) => {
    if (typeof req.params.reference !== 'string' || req.params.reference.length > 40) throw new AppError('Invalid transfer reference.');
    if (req.user.role === 'ADMIN' && !(Array.isArray(req.user.permissions) && req.user.permissions.includes('TRANSFERS_READ'))) throw new AppError('Your account does not have transfer-reading permission.', 403);
    const row = await Transfer.findOne({ reference: req.params.reference.toUpperCase() }).populate('assignedAgent', 'name phone').populate('sourceAgent', 'name phone').populate('createdBy', 'name role');
    if (!row) throw new AppError('Transfer not found.', 404);
    if (!canIssueReceipt(row)) throw new AppError('A receipt is available after assignment or administrator approval.', 409);
    const allowed = ['SUPER_ADMIN', 'ADMIN'].includes(req.user.role) || String(row.sender || '') === req.user.id || String(row.sourceAgent?._id || '') === req.user.id || String(row.assignedAgent?._id || '') === req.user.id;
    if (!allowed) throw new AppError('You are not allowed to download this receipt.', 403);
    const pdf = buildReceiptPdf(row, await getBusinessBranding(config), { language: getReceiptLanguage(req) });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename=JT-Transfer-${row.reference}.pdf`);
    res.setHeader('Content-Length', pdf.length);
    res.send(pdf);
  }),
  downloadReceipt: asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) throw new AppError('Invalid transfer ID.');
    if (req.user.role === 'ADMIN' && !(Array.isArray(req.user.permissions) && req.user.permissions.includes('TRANSFERS_READ'))) throw new AppError('Your account does not have transfer-reading permission.', 403);
    const row = await Transfer.findById(req.params.id).populate('assignedAgent', 'name phone').populate('sourceAgent', 'name phone').populate('createdBy', 'name role');
    if (!row) throw new AppError('Transfer not found.', 404);
    if (!canIssueReceipt(row)) throw new AppError('A receipt is available after assignment or administrator approval.', 409);
    const allowed = ['SUPER_ADMIN', 'ADMIN'].includes(req.user.role) || String(row.sender || '') === req.user.id || String(row.sourceAgent?._id || '') === req.user.id || String(row.assignedAgent?._id || '') === req.user.id;
    if (!allowed) throw new AppError('You are not allowed to download this receipt.', 403);
    const pdf = buildReceiptPdf(row, await getBusinessBranding(config), { language: getReceiptLanguage(req) });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename=JT-Transfer-${row.reference}.pdf`);
    res.setHeader('Content-Length', pdf.length);
    res.send(pdf);
  }),
  approveTransfer: asyncHandler(async(req,res)=>{
    const row=await withTransaction(async session=>{
      const transfer=await Transfer.findOne({
        _id:req.params.id,
        status:'PENDING_APPROVAL',
        createdBy:{$ne:req.user._id}
      }).session(session);
      if(!transfer)throw new AppError('Transfer is not awaiting approval or was created by this administrator.',409,'TRANSFER_APPROVAL_NOT_ALLOWED');
      if(!transfer.assignedAgent)throw new AppError('Assign an active payout agent before approving this transfer.',409,'TRANSFER_AGENT_REQUIRED');

      const agentLock=await User.updateOne(
        {_id:transfer.assignedAgent,role:'AGENT',status:'ACTIVE'},
        {$inc:{financialActivityVersion:1}},
        {session}
      );
      if(agentLock.modifiedCount!==1)throw new AppError('The assigned payout agent is no longer active.',409,'TRANSFER_AGENT_UNAVAILABLE');
      const wallet=await Wallet.findOne({agent:transfer.assignedAgent,currency:transfer.payoutCurrency}).session(session);
      if(!wallet||wallet.reservedMinor<transfer.payoutAmountMinor)throw new AppError('The assigned agent does not have the full transfer amount reserved. Assign the transfer to an agent with sufficient balance.',409,'INSUFFICIENT_FUNDS');

      const previousStatus=transfer.status;
      transfer.status='ASSIGNED';
      transfer.approvedBy=req.user._id;
      transfer.approvedAt=new Date();
      await transfer.save({session});
      await audit(req,'TRANSFER_APPROVED','Transfer',transfer.id,{status:previousStatus},{status:transfer.status,assignedAgent:transfer.assignedAgent},null,session);
      const notifyIds=[transfer.assignedAgent,transfer.sender,transfer.sourceAgent]
        .filter(Boolean).map(String)
        .filter((id,index,all)=>id!==String(req.user._id)&&all.indexOf(id)===index);
      if(notifyIds.length)await Notification.create(notifyIds.map(user=>({user,title:'Transfer approved',message:`Transfer ${transfer.reference} is approved and ready for agent confirmation.`,type:'TRANSFER'})),{session,ordered:true});
      return transfer;
    });
    realtimeIntegration.emitActivity({
      event: 'transfer-approved',
      keys: transferStatusActivityKeys,
      userIds: [row.assignedAgent, row.sender, row.sourceAgent],
      roles: ['ADMIN', 'SUPER_ADMIN'],
      resourceType: 'Transfer',
      resourceId: row.id
    });
    res.json({success:true,data:row});
  }),
  rejectTransfer: asyncHandler(async(req,res)=>{
    const reason=String(req.body.reason||'').trim();
    if(reason.length<5||reason.length>500)throw new AppError('A rejection reason of 5–500 characters is required.');
    const row=await withTransaction(async session=>{
      const record=await Transfer.findOne({_id:req.params.id,status:'PENDING_APPROVAL',createdBy:{$ne:req.user._id}}).session(session);
      if(!record)throw new AppError('Transfer is not awaiting rejection or was created by this administrator.',409,'TRANSFER_REJECTION_NOT_ALLOWED');
      if(record.assignedAgent){
        const agentLock=await User.updateOne({_id:record.assignedAgent,role:'AGENT'},{$inc:{financialActivityVersion:1}},{session});
        if(agentLock.modifiedCount!==1)throw new AppError('Assigned agent account could not be locked to release its reservation.',409);
        const wallet=await Wallet.findOne({agent:record.assignedAgent,currency:record.payoutCurrency}).session(session);
        if(!wallet||wallet.reservedMinor<record.payoutAmountMinor||wallet.availableMinor>Number.MAX_SAFE_INTEGER-record.payoutAmountMinor||wallet.version>=Number.MAX_SAFE_INTEGER){
          throw new AppError('Reservation inconsistency or released balance limit detected; contact a super administrator.',409);
        }
        wallet.reservedMinor-=record.payoutAmountMinor;
        wallet.availableMinor+=record.payoutAmountMinor;
        wallet.version++;
        await wallet.save({session});
        const releaseId=`REJ-${record.reference}-${crypto.randomBytes(4).toString('hex')}`;
        await postLedgerTransaction({lines:[
          {transactionId:releaseId,account:'AGENT_WALLET_RESERVED',owner:record.assignedAgent,currency:record.payoutCurrency,debitMinor:record.payoutAmountMinor,entryType:'RESERVATION_RELEASE',reference:record.reference,createdBy:req.user._id},
          {transactionId:releaseId,account:'AGENT_WALLET_AVAILABLE',owner:record.assignedAgent,currency:record.payoutCurrency,creditMinor:record.payoutAmountMinor,entryType:'RESERVATION_RELEASE',reference:record.reference,createdBy:req.user._id}
        ],session});
      }
      record.status='REJECTED';
      record.rejectedReason=reason;
      await record.save({session});
      await audit(req,'TRANSFER_REJECTED','Transfer',record.id,{status:'PENDING_APPROVAL'},{status:'REJECTED'},reason,session);
      const notifyIds=[record.sender,record.sourceAgent,record.assignedAgent].filter(Boolean).map(String).filter((id,index,all)=>id!==String(req.user._id)&&all.indexOf(id)===index);
      if(notifyIds.length)await Notification.create(notifyIds.map(user=>({user,title:'Transfer rejected',message:`Transfer ${record.reference} was rejected. Reason: ${reason}`,type:'TRANSFER'})),{session,ordered:true});
      return record;
    });
    realtimeIntegration.emitActivity({
      event: 'transfer-rejected',
      keys: transferFinancialActivityKeys,
      userIds: [row.assignedAgent, row.sender, row.sourceAgent],
      roles: ['ADMIN', 'SUPER_ADMIN'],
      resourceType: 'Transfer',
      resourceId: row.id
    });
    res.json({success:true,data:row});
  }),
  assignTransfer: asyncHandler(async(req,res)=>{
    const {agentId}=req.body;
    if(!isValidObjectId(agentId))throw new AppError('A valid agentId is required.');
    let previousAgentIdForRealtime=null;
    const row=await withTransaction(async session=>{
      const transfer=await Transfer.findById(req.params.id).session(session);
      if(!transfer||!['PENDING_APPROVAL','APPROVED','ASSIGNED'].includes(transfer.status)) {
        throw new AppError('Only pending, approved or assigned transfers can be assigned or reassigned.',409);
      }
      const agent=await User.findOne({_id:agentId,role:'AGENT',status:'ACTIVE'}).session(session);
      if(!agent)throw new AppError('An active agent account is required.',404);
      if(String(transfer.assignedAgent||'')===String(agentId)){
        if(['PENDING_APPROVAL','APPROVED'].includes(transfer.status)){
          const agentLock=await User.updateOne({_id:agentId,role:'AGENT',status:'ACTIVE'},{$inc:{financialActivityVersion:1}},{session});
          if(agentLock.modifiedCount!==1)throw new AppError('The selected agent is no longer active.',409);
          const wallet=await Wallet.findOne({agent:agentId,currency:transfer.payoutCurrency}).session(session);
          if(!wallet||wallet.reservedMinor<transfer.payoutAmountMinor)throw new AppError('The existing agent assignment does not have a full wallet reservation. Reassign it to an agent with sufficient balance.',409,'INSUFFICIENT_FUNDS');
          const before={status:transfer.status,assignedAgent:transfer.assignedAgent};
          const wasPending=transfer.status==='PENDING_APPROVAL';
          if(transfer.status==='APPROVED')transfer.status='ASSIGNED';
          transfer.assignedAt=transfer.assignedAt||new Date();
          await transfer.save({session});
          const pendingMessage=wasPending
            ? `Transfer ${transfer.reference} is assigned to you and awaits administrator approval.`
            : `Transfer ${transfer.reference} is ready for your confirmation.`;
          await Notification.create([{user:agentId,title:wasPending?'Transfer assigned':'Transfer ready for confirmation',message:pendingMessage,type:'TRANSFER'}],{session});
          await audit(req,'TRANSFER_ASSIGNED','Transfer',transfer.id,before,{status:transfer.status,assignedAgent:agentId},null,session);
        }
        return transfer;
      }

      previousAgentIdForRealtime=transfer.assignedAgent||null;
      const agentLock=await User.updateOne({_id:agentId,role:'AGENT',status:'ACTIVE'},{$inc:{financialActivityVersion:1}},{session});
      if(agentLock.modifiedCount!==1)throw new AppError('The selected agent is no longer active.',409);
      if(transfer.assignedAgent){
        const oldAgentLock=await User.updateOne({_id:transfer.assignedAgent,role:'AGENT'},{$inc:{financialActivityVersion:1}},{session});
        if(oldAgentLock.modifiedCount!==1)throw new AppError('Previously assigned agent account could not be locked for reassignment.',409);
        const oldWallet=await Wallet.findOne({agent:transfer.assignedAgent,currency:transfer.payoutCurrency}).session(session);
        if(!oldWallet||oldWallet.reservedMinor<transfer.payoutAmountMinor||oldWallet.availableMinor>Number.MAX_SAFE_INTEGER-transfer.payoutAmountMinor||oldWallet.version>=Number.MAX_SAFE_INTEGER){
          throw new AppError('Existing reservation is inconsistent or the released balance would exceed the supported limit; contact a super administrator.',409);
        }
        oldWallet.reservedMinor-=transfer.payoutAmountMinor;
        oldWallet.availableMinor+=transfer.payoutAmountMinor;
        oldWallet.version++;
        await oldWallet.save({session});
        const releaseId=`REL-${transfer.reference}-${crypto.randomBytes(4).toString('hex')}`;
        await postLedgerTransaction({lines:[
          {transactionId:releaseId,account:'AGENT_WALLET_RESERVED',owner:transfer.assignedAgent,currency:transfer.payoutCurrency,debitMinor:transfer.payoutAmountMinor,entryType:'RESERVATION_RELEASE',reference:transfer.reference,createdBy:req.user._id},
          {transactionId:releaseId,account:'AGENT_WALLET_AVAILABLE',owner:transfer.assignedAgent,currency:transfer.payoutCurrency,creditMinor:transfer.payoutAmountMinor,entryType:'RESERVATION_RELEASE',reference:transfer.reference,createdBy:req.user._id}
        ],session});
      }
      const wallet=await Wallet.findOne({agent:agentId,currency:transfer.payoutCurrency}).session(session);
      if(!wallet||wallet.availableMinor<transfer.payoutAmountMinor)throw new AppError('Agent has insufficient available balance for this transfer.',409,'INSUFFICIENT_FUNDS');
      if(wallet.reservedMinor>Number.MAX_SAFE_INTEGER-transfer.payoutAmountMinor||wallet.version>=Number.MAX_SAFE_INTEGER)throw new AppError('The resulting wallet balance or version would exceed the supported limit.',409,'WALLET_LIMIT_EXCEEDED');
      wallet.availableMinor-=transfer.payoutAmountMinor;
      wallet.reservedMinor+=transfer.payoutAmountMinor;
      wallet.version++;
      await wallet.save({session});
      const reservationId=`RSV-${transfer.reference}-${crypto.randomBytes(4).toString('hex')}`;
      await postLedgerTransaction({lines:[
        {transactionId:reservationId,account:'AGENT_WALLET_AVAILABLE',owner:agentId,currency:transfer.payoutCurrency,debitMinor:transfer.payoutAmountMinor,entryType:'TRANSFER_RESERVATION',reference:transfer.reference,createdBy:req.user._id},
        {transactionId:reservationId,account:'AGENT_WALLET_RESERVED',owner:agentId,currency:transfer.payoutCurrency,creditMinor:transfer.payoutAmountMinor,entryType:'TRANSFER_RESERVATION',reference:transfer.reference,createdBy:req.user._id}
      ],session});
      const before={status:transfer.status,assignedAgent:transfer.assignedAgent};
      const previousAgentId=transfer.assignedAgent;
      const wasPending=transfer.status==='PENDING_APPROVAL';
      transfer.assignedAgent=agentId;
      transfer.assignedAt=new Date();
      if(transfer.status==='APPROVED'){
        transfer.status='ASSIGNED';
      }
      await transfer.save({session});
      const notifications=[{
        user:agentId,
        title:wasPending?'Transfer assigned':'New transfer assigned',
        message:wasPending
          ? `Transfer ${transfer.reference} is assigned to you and awaits administrator approval.`
          : `Transfer ${transfer.reference} has been assigned to you and is ready for your confirmation.`,
        type:'TRANSFER'
      }];
      if(previousAgentId)notifications.push({user:previousAgentId,title:'Transfer reassigned',message:`Transfer ${transfer.reference} has been reassigned to another agent. It is no longer assigned to you.`,type:'TRANSFER'});
      await Notification.create(notifications,{session,ordered:true});
      await audit(req,'TRANSFER_ASSIGNED','Transfer',transfer.id,before,{status:transfer.status,assignedAgent:agentId},null,session);
      return transfer;
    });
    realtimeIntegration.emitActivity({
      event: 'transfer-assigned',
      keys: transferFinancialActivityKeys,
      userIds: [row.assignedAgent, previousAgentIdForRealtime, row.sender, row.sourceAgent],
      roles: ['ADMIN', 'SUPER_ADMIN'],
      resourceType: 'Transfer',
      resourceId: row.id
    });
    res.json({success:true,data:row});
  }),
  acceptTransfer: asyncHandler(async(req,res)=>{const row=await withTransaction(async s=>{
    const t=await Transfer.findOne({
      _id:req.params.id,
      assignedAgent:req.user._id,
      status:{$in:['ASSIGNED','PROCESSING']}
    }).session(s);
    if(!t)throw new AppError('This transfer is not assigned to you or is no longer available.',409);
    if(t.status==='PROCESSING'&&t.fundsCommittedAt)return t;
    if(t.status!=='ASSIGNED'||t.fundsCommittedAt)throw new AppError('Transfer acceptance state is inconsistent. Contact an administrator.',409);
    const agentLock=await User.updateOne({_id:req.user._id,role:'AGENT',status:'ACTIVE'},{$inc:{financialActivityVersion:1}},{session:s});
    if(agentLock.modifiedCount!==1)throw new AppError('Agent account is no longer active.',409);
    const wallet=await Wallet.findOne({agent:req.user._id,currency:t.payoutCurrency}).session(s);
    if(!wallet||wallet.reservedMinor<t.payoutAmountMinor)throw new AppError('The full transfer amount is not reserved in your wallet. Contact an administrator before accepting this transfer.',409,'INSUFFICIENT_FUNDS');
    if(wallet.paidOutMinor>Number.MAX_SAFE_INTEGER-t.payoutAmountMinor||wallet.version>=Number.MAX_SAFE_INTEGER)throw new AppError('The wallet has reached its supported accounting limit. Contact a super administrator.',409,'WALLET_LIMIT_EXCEEDED');
    const previous=t.status;
    const acceptedAt=new Date();
    wallet.reservedMinor-=t.payoutAmountMinor;
    wallet.paidOutMinor+=t.payoutAmountMinor;
    wallet.version++;
    await wallet.save({session:s});
    t.status='PROCESSING';
    t.acceptedAt=acceptedAt;
    t.fundsCommittedAt=acceptedAt;
    await t.save({session:s});
    const transactionId=`ACC-${t.reference}`;
    await postLedgerTransaction({lines:[
      {transactionId,account:'AGENT_WALLET_RESERVED',owner:req.user._id,currency:t.payoutCurrency,debitMinor:t.payoutAmountMinor,entryType:'TRANSFER_ACCEPTANCE',reference:t.reference,createdBy:req.user._id},
      {transactionId,account:'AGENT_WALLET_PAID_OUT',owner:req.user._id,currency:t.payoutCurrency,creditMinor:t.payoutAmountMinor,entryType:'TRANSFER_ACCEPTANCE',reference:t.reference,createdBy:req.user._id}
    ],session:s});
    await audit(req,'TRANSFER_ACCEPTED','Transfer',t.id,{status:previous},{status:t.status,acceptedAt,fundsCommittedMinor:t.payoutAmountMinor},null,s);
    const notifyIds=[t.sender,t.sourceAgent,t.createdBy].filter(Boolean).map(String).filter((id,index,all)=>id!==String(req.user._id)&&all.indexOf(id)===index);
    if(notifyIds.length)await Notification.create(notifyIds.map(user=>({user,title:'Transfer accepted',message:`Transfer ${t.reference} was accepted by its assigned agent; its payout funds are now committed.`,type:'TRANSFER'})),{session:s,ordered:true});
    return t;
  });realtimeIntegration.emitActivity({event:'transfer-accepted',keys:transferFinancialActivityKeys,userIds:[row.assignedAgent,row.sender,row.sourceAgent,row.createdBy],roles:['ADMIN','SUPER_ADMIN'],resourceType:'Transfer',resourceId:row.id});res.json({success:true,data:row});}),
  holdTransfer: asyncHandler(async(req,res)=>{
    const reason=String(req.body.reason||'').trim();
    if(reason.length<5||reason.length>500)throw new AppError('A reason of 5–500 characters is required to place a transfer on hold.');
    const row=await withTransaction(async session=>{
      const record=await Transfer.findOne({_id:req.params.id,status:{$in:['APPROVED','ASSIGNED','PROCESSING']}}).session(session);
      if(!record)throw new AppError('Transfer cannot be put on hold.',409);
      const previousStatus=record.status;
      record.statusBeforeHold=previousStatus;
      record.status='ON_HOLD';
      record.holdReason=reason;
      await record.save({session});
      await audit(req,'TRANSFER_ON_HOLD','Transfer',record.id,{status:previousStatus},{status:'ON_HOLD'},reason,session);
      const notifyIds=[record.assignedAgent,record.sender,record.sourceAgent,record.createdBy]
        .filter(Boolean).map(String)
        .filter((id,index,all)=>id!==String(req.user._id)&&all.indexOf(id)===index);
      if(notifyIds.length)await Notification.create(notifyIds.map(user=>({
        user,title:'Transfer placed on hold',message:`Transfer ${record.reference} was placed on hold. Reason: ${reason}`,type:'TRANSFER'
      })),{session,ordered:true});
      return record;
    });
    realtimeIntegration.emitActivity({
      event: 'transfer-held',
      keys: transferStatusActivityKeys,
      userIds: [row.assignedAgent, row.sender, row.sourceAgent, row.createdBy],
      roles: ['ADMIN', 'SUPER_ADMIN'],
      resourceType: 'Transfer',
      resourceId: row.id
    });
    res.json({success:true,data:row});
  }),
  releaseTransferHold: asyncHandler(async(req,res)=>{
    const reason=String(req.body.reason||'').trim();
    if(reason.length<5||reason.length>500)throw new AppError('A reason of 5–500 characters is required to release a transfer hold.');
    const row=await withTransaction(async session=>{
      const record=await Transfer.findOne({_id:req.params.id,status:'ON_HOLD'}).session(session);
      if(!record)throw new AppError('Transfer is not on hold.',409);
      let previousStatus=record.statusBeforeHold||(record.fundsCommittedAt||record.acceptedAt?'PROCESSING':record.assignedAgent?'ASSIGNED':'APPROVED');
      if(previousStatus==='APPROVED'&&record.assignedAgent&&!record.fundsCommittedAt&&!record.acceptedAt)previousStatus='ASSIGNED';
      record.status=previousStatus;
      record.statusBeforeHold=undefined;
      record.holdReason=undefined;
      await record.save({session});
      await audit(req,'TRANSFER_HOLD_RELEASED','Transfer',record.id,{status:'ON_HOLD'},{status:record.status},reason,session);
      const notifyIds=[record.assignedAgent,record.sender,record.sourceAgent,record.createdBy]
        .filter(Boolean).map(String)
        .filter((id,index,all)=>id!==String(req.user._id)&&all.indexOf(id)===index);
      if(notifyIds.length)await Notification.create(notifyIds.map(user=>({
        user,title:'Transfer hold released',message:`Transfer ${record.reference} is active again (${record.status}). Reason: ${reason}`,type:'TRANSFER'
      })),{session,ordered:true});
      return record;
    });
    realtimeIntegration.emitActivity({
      event: 'transfer-hold-released',
      keys: transferStatusActivityKeys,
      userIds: [row.assignedAgent, row.sender, row.sourceAgent, row.createdBy],
      roles: ['ADMIN', 'SUPER_ADMIN'],
      resourceType: 'Transfer',
      resourceId: row.id
    });
    res.json({success:true,data:row});
  }),
  cancelTransfer: asyncHandler(async(req,res)=>{const reason=String(req.body.reason||'').trim();if(reason.length<5||reason.length>500)throw new AppError('A cancellation reason of 5–500 characters is required.');const cancelled=await withTransaction(async s=>{const t=await Transfer.findById(req.params.id).session(s);if(!t||!['PENDING_APPROVAL','APPROVED','ASSIGNED','ON_HOLD'].includes(t.status)||(t.status==='ON_HOLD'&&(t.statusBeforeHold==='PROCESSING'||(!t.statusBeforeHold&&t.assignedAgent))))throw new AppError('Transfer cannot be cancelled after processing or payout.',409);if(t.assignedAgent){const assignedAgentLock=await User.updateOne({_id:t.assignedAgent,role:'AGENT'},{$inc:{financialActivityVersion:1}},{session:s});if(assignedAgentLock.modifiedCount!==1)throw new AppError('Assigned agent account could not be locked for cancellation.',409);const w=await Wallet.findOne({agent:t.assignedAgent,currency:t.payoutCurrency}).session(s);if(!w||w.reservedMinor<t.payoutAmountMinor||w.availableMinor>Number.MAX_SAFE_INTEGER-t.payoutAmountMinor||w.version>=Number.MAX_SAFE_INTEGER)throw new AppError('Reservation inconsistency or wallet limit detected; contact a super administrator.',409);w.reservedMinor-=t.payoutAmountMinor;w.availableMinor+=t.payoutAmountMinor;w.version++;await w.save({session:s});const tx=`CAN-${t.reference}-${crypto.randomBytes(4).toString('hex')}`;await postLedgerTransaction({ lines: [{transactionId:tx,account:'AGENT_WALLET_RESERVED',owner:t.assignedAgent,currency:t.payoutCurrency,debitMinor:t.payoutAmountMinor,entryType:'RESERVATION_RELEASE',reference:t.reference,createdBy:req.user._id},{transactionId:tx,account:'AGENT_WALLET_AVAILABLE',owner:t.assignedAgent,currency:t.payoutCurrency,creditMinor:t.payoutAmountMinor,entryType:'RESERVATION_RELEASE',reference:t.reference,createdBy:req.user._id}], session: s });}const before={status:t.status};t.status='CANCELLED';t.statusBeforeHold=undefined;t.cancelledReason=reason;await t.save({session:s});await audit(req,'TRANSFER_CANCELLED','Transfer',t.id,before,{status:t.status},reason,s);const notifyIds=[t.assignedAgent,t.sender,t.sourceAgent,t.createdBy].filter(Boolean).map(String).filter((id,index,all)=>id!==String(req.user._id)&&all.indexOf(id)===index);if(notifyIds.length)await Notification.create(notifyIds.map(user=>({user,title:'Transfer cancelled',message:`Transfer ${t.reference} was cancelled. Reason: ${reason}`,type:'TRANSFER'})),{session:s,ordered:true});return t;});realtimeIntegration.emitActivity({event:'transfer-cancelled',keys:transferFinancialActivityKeys,userIds:[cancelled.assignedAgent,cancelled.sender,cancelled.sourceAgent,cancelled.createdBy],roles:['ADMIN','SUPER_ADMIN'],resourceType:'Transfer',resourceId:cancelled.id});res.json({success:true,message:'Transfer cancelled; any wallet reservation was released.'});})
});
