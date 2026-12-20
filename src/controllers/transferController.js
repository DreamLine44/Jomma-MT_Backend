const { CURRENCIES, TRANSFER_STATUSES } = require('../constants/domain');
const { isValidObjectId, pagination } = require('../validators/commonValidators');
const crypto = require('crypto');
const Transfer = require('../models/Transfer');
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
const ExchangeRate = require('../models/ExchangeRate');

function getReceiptLanguage(req) {
  return /^es(?:-|,|;|$)/i.test(String(req.get('accept-language') || '')) ? 'es' : 'en';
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
  if(idempotencyKey.length>120) throw new AppError('Idempotency-Key must not exceed 120 characters.');
  let sourceAgentId=req.user.role==='AGENT'?req.user._id:undefined;
  if(b.sourceAgentId&&isAdmin){if(!isValidObjectId(b.sourceAgentId))throw new AppError('Invalid sender-side agent ID.');const sourceAgent=await User.findOne({_id:b.sourceAgentId,role:'AGENT',status:'ACTIVE'});if(!sourceAgent)throw new AppError('The selected sender-side agent is not active.',404);sourceAgentId=sourceAgent._id;}
  const manualRate=b.exchangeRate!==undefined&&b.exchangeRate!==''?Number(b.exchangeRate):null;
  const manualPayoutMinor=isAdmin&&b.payoutAmount!==undefined&&b.payoutAmount!==''?toMinorUnits(b.payoutAmount,b.payoutCurrency):null;
  const idempotencyPayloadHash=crypto.createHash('sha256').update(JSON.stringify({senderName,senderPhone,recipientName,recipientPhone,sourceCurrency:b.sourceCurrency,sourceAmountMinor,payoutCurrency:b.payoutCurrency,manualRate,manualPayoutMinor,pricingOverrideReason,sourceAgentId:String(sourceAgentId||'')})).digest('hex');
  if(idempotencyKey){const prior=await Transfer.findOne({createdBy:req.user._id,idempotencyKey});if(prior){if(prior.idempotencyPayloadHash!==idempotencyPayloadHash)throw new AppError('This Idempotency-Key was already used with a different transfer payload.',409,'IDEMPOTENCY_CONFLICT');return res.status(200).json({success:true,data:prior,replayed:true});}}
  let rate;
  if(b.sourceCurrency===b.payoutCurrency) rate=1;
  else if(isAdmin&&manualRate!==null) rate=manualRate;
  else { const activeRate=await ExchangeRate.findOne({baseCurrency:b.sourceCurrency,quoteCurrency:b.payoutCurrency,status:'ACTIVE',effectiveAt:{$lte:new Date()}}).sort({effectiveAt:-1,createdAt:-1}); if(!activeRate) throw new AppError('No active exchange rate is configured for this currency pair.',409); rate=activeRate.rate; }
  if(!Number.isFinite(rate)||rate<0.000001||rate>1000000||(b.sourceCurrency===b.payoutCurrency&&(rate!==1||(manualRate!==null&&manualRate!==1)))) throw new AppError('A valid exchange rate is required; same-currency transfers must use 1.');
  const calculatedPayoutMinor=multiplyMinorByRate(sourceAmountMinor,rate);
  const payoutAmountMinor=manualPayoutMinor!==null?manualPayoutMinor:calculatedPayoutMinor;
  if(!Number.isSafeInteger(payoutAmountMinor)||payoutAmountMinor<1||(b.sourceCurrency===b.payoutCurrency&&payoutAmountMinor!==sourceAmountMinor)) throw new AppError('The payout amount is invalid or outside the supported range.');
  const reference=`TRF-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
  try {
   const transfer=await withTransaction(async session=>{
    if(idempotencyKey){const prior=await Transfer.findOne({createdBy:req.user._id,idempotencyKey}).session(session);if(prior){if(prior.idempotencyPayloadHash!==idempotencyPayloadHash)throw new AppError('This Idempotency-Key was already used with a different transfer payload.',409,'IDEMPOTENCY_CONFLICT');return prior;}}
    if(sourceAgentId){const sourceLock=await User.updateOne({_id:sourceAgentId,role:'AGENT',status:'ACTIVE'},{$inc:{financialActivityVersion:1}},{session});if(sourceLock.modifiedCount!==1)throw new AppError('The selected sender-side agent is no longer active.',409);}
    const created=(await Transfer.create([{reference,sender:req.user.role==='CUSTOMER'?req.user._id:undefined,sourceAgent:sourceAgentId,senderName,senderPhone,recipientName,recipientPhone,sourceCurrency:b.sourceCurrency,sourceAmountMinor,payoutCurrency:b.payoutCurrency,payoutAmountMinor,exchangeRate:rate,rateSource:(isAdmin&&((b.exchangeRate!==undefined&&b.exchangeRate!=='')||(b.payoutAmount!==undefined&&b.payoutAmount!=='')))?'MANUAL':'SYSTEM',createdBy:req.user._id,idempotencyKey:idempotencyKey||undefined,idempotencyPayloadHash:idempotencyKey?idempotencyPayloadHash:undefined,pricingOverrideReason:pricingOverrideRequested?pricingOverrideReason:undefined}],{session}))[0];
    await audit(req,'TRANSFER_CREATED','Transfer',created.id,null,{reference:created.reference,status:created.status,rateSource:created.rateSource,pricingOverrideReason:created.pricingOverrideReason},pricingOverrideReason||null,session);
    return created;
   });
   res.status(transfer.reference===reference?201:200).json({success:true,data:transfer,replayed:transfer.reference!==reference});
  } catch(error) { if(error.code===11000&&idempotencyKey){const existing=await Transfer.findOne({createdBy:req.user._id,idempotencyKey});if(existing){if(existing.idempotencyPayloadHash!==idempotencyPayloadHash)throw new AppError('This Idempotency-Key was already used with a different transfer payload.',409,'IDEMPOTENCY_CONFLICT');return res.status(200).json({success:true,data:existing,replayed:true});}} throw error; }
 }),
  listTransfers: asyncHandler(async(req,res)=>{if(req.user.role==='ADMIN'&&!(Array.isArray(req.user.permissions)&&req.user.permissions.includes('TRANSFERS_READ')))throw new AppError('Your account does not have transfer-reading permission.',403);const filter={}; if(req.user.role==='AGENT') filter.$and=[{$or:[{assignedAgent:req.user._id},{sourceAgent:req.user._id}]}]; if(req.user.role==='CUSTOMER') filter.sender=req.user._id; if (req.query.status !== undefined) { if (typeof req.query.status !== 'string' || !TRANSFER_STATUSES.includes(req.query.status)) throw new AppError('Invalid transfer status filter.'); filter.status = req.query.status; }
 if (req.query.reference !== undefined) { if (typeof req.query.reference !== 'string' || req.query.reference.length > 40) throw new AppError('Invalid transfer reference filter.'); filter.reference = req.query.reference; } if(req.query.agentId!==undefined&&['SUPER_ADMIN','ADMIN'].includes(req.user.role)){if(!isValidObjectId(req.query.agentId))throw new AppError('Invalid agent ID filter.');(filter.$and ||= []).push({$or:[{assignedAgent:req.query.agentId},{sourceAgent:req.query.agentId}]});} if(req.query.q!==undefined){if(typeof req.query.q!=='string'||req.query.q.length>80)throw new AppError('Invalid transfer search query.');const q=req.query.q.trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&');if(q)(filter.$and ||= []).push({$or:['recipientName','recipientPhone','senderName','senderPhone','reference'].map(k=>({[k]:{$regex:q,$options:'i'}}))});} const paging=pagination(req.query,25,100); const [rows,total]=await Promise.all([Transfer.find(filter).populate('assignedAgent','name phone').populate('sourceAgent','name phone').sort({createdAt:-1,_id:-1}).skip(paging.skip).limit(paging.limit),Transfer.countDocuments(filter)]);res.json({success:true,data:rows,pagination:{page:paging.page,limit:paging.limit,total}});}),
  getTransferSummary: asyncHandler(async(req,res)=>{
    if(req.user.role==='ADMIN'&&!(Array.isArray(req.user.permissions)&&req.user.permissions.includes('TRANSFERS_READ')))throw new AppError('Your account does not have transfer-reading permission.',403);
    const filter={};
    if(req.user.role==='AGENT')filter.$or=[{assignedAgent:req.user._id},{sourceAgent:req.user._id}];
    if(req.user.role==='CUSTOMER')filter.sender=req.user._id;
    const summaryStatuses=TRANSFER_STATUSES;
    const countFilters=summaryStatuses.map(status=>({...filter,status}));
    if(req.user.role==='AGENT'){
      countFilters.push(
        {assignedAgent:req.user._id,status:'ASSIGNED'},
        {assignedAgent:req.user._id,status:'PROCESSING'}
      );
    }
    const counts=await Promise.all([Transfer.countDocuments(filter),...countFilters.map(query=>Transfer.countDocuments(query))]);
    const total=counts[0];
    const byStatus=Object.fromEntries(summaryStatuses.map((status,index)=>[status,counts[index+1]]));
    const assignedByStatus=req.user.role==='AGENT'
      ?{ASSIGNED:counts[summaryStatuses.length+1],PROCESSING:counts[summaryStatuses.length+2]}
      :{};
    res.json({success:true,data:{total,byStatus,assignedByStatus}});
  }),
  getTransfer: asyncHandler(async(req,res)=>{if(!isValidObjectId(req.params.id))throw new AppError('Invalid transfer ID.');if(req.user.role==='ADMIN'&&!(Array.isArray(req.user.permissions)&&req.user.permissions.includes('TRANSFERS_READ')))throw new AppError('Your account does not have transfer-reading permission.',403);const row=await Transfer.findById(req.params.id).populate('assignedAgent','name phone').populate('sourceAgent','name phone');if(!row)throw new AppError('Transfer not found.',404);if(req.user.role==='AGENT'&&String(row.assignedAgent?._id)!==req.user.id&&String(row.sourceAgent?._id)!==req.user.id)throw new AppError('You cannot view this transfer.',403);if(req.user.role==='CUSTOMER'&&String(row.sender)!==req.user.id)throw new AppError('You cannot view this transfer.',403);res.json({success:true,data:row});}),
  listMyReceipts: asyncHandler(async(req,res)=>{const paging=pagination(req.query,25,100);const filter={sender:req.user._id,status:{$nin:['PENDING_APPROVAL','REJECTED']}};if(req.query.q!==undefined){if(typeof req.query.q!=='string'||req.query.q.length>80)throw new AppError('Invalid receipt search query.');const q=req.query.q.trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&');if(q)(filter.$or=['reference','senderName','recipientName','recipientPhone'].map(field=>({[field]:{$regex:q,$options:'i'}})));}const [rows,total]=await Promise.all([Transfer.find(filter).select('reference status senderName recipientName recipientPhone sourceAmountMinor sourceCurrency payoutAmountMinor payoutCurrency createdAt approvedAt paidAt').sort({createdAt:-1,_id:-1}).skip(paging.skip).limit(paging.limit),Transfer.countDocuments(filter)]);res.json({success:true,data:rows,pagination:{page:paging.page,limit:paging.limit,total}});}),
  downloadReceiptByReference: asyncHandler(async (req, res) => {
    if (typeof req.params.reference !== 'string' || req.params.reference.length > 40) throw new AppError('Invalid transfer reference.');
    if (req.user.role === 'ADMIN' && !(Array.isArray(req.user.permissions) && req.user.permissions.includes('TRANSFERS_READ'))) throw new AppError('Your account does not have transfer-reading permission.', 403);
    const row = await Transfer.findOne({ reference: req.params.reference.toUpperCase() }).populate('assignedAgent', 'name phone').populate('sourceAgent', 'name phone');
    if (!row) throw new AppError('Transfer not found.', 404);
    if (['PENDING_APPROVAL', 'REJECTED'].includes(row.status)) throw new AppError('A receipt becomes available after approval.', 409);
    const allowed = ['SUPER_ADMIN', 'ADMIN'].includes(req.user.role) || String(row.sender || '') === req.user.id || String(row.sourceAgent?._id || '') === req.user.id || String(row.assignedAgent?._id || '') === req.user.id;
    if (!allowed) throw new AppError('You are not allowed to download this receipt.', 403);
    const pdf = buildReceiptPdf(row, config, { language: getReceiptLanguage(req) });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename=Jomma-MT-${row.reference}.pdf`);
    res.setHeader('Content-Length', pdf.length);
    res.send(pdf);
  }),
  downloadReceipt: asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.id)) throw new AppError('Invalid transfer ID.');
    if (req.user.role === 'ADMIN' && !(Array.isArray(req.user.permissions) && req.user.permissions.includes('TRANSFERS_READ'))) throw new AppError('Your account does not have transfer-reading permission.', 403);
    const row = await Transfer.findById(req.params.id).populate('assignedAgent', 'name phone').populate('sourceAgent', 'name phone');
    if (!row) throw new AppError('Transfer not found.', 404);
    if (['PENDING_APPROVAL', 'REJECTED'].includes(row.status)) throw new AppError('A receipt becomes available after the transfer is approved.', 409);
    const allowed = ['SUPER_ADMIN', 'ADMIN'].includes(req.user.role) || String(row.sender || '') === req.user.id || String(row.sourceAgent?._id || '') === req.user.id || String(row.assignedAgent?._id || '') === req.user.id;
    if (!allowed) throw new AppError('You are not allowed to download this receipt.', 403);
    const pdf = buildReceiptPdf(row, config, { language: getReceiptLanguage(req) });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename=Jomma-MT-${row.reference}.pdf`);
    res.setHeader('Content-Length', pdf.length);
    res.send(pdf);
  }),
  approveTransfer: asyncHandler(async(req,res)=>{const row=await withTransaction(async s=>{const x=await Transfer.findOneAndUpdate({_id:req.params.id,status:'PENDING_APPROVAL'},{$set:{status:'APPROVED',approvedBy:req.user._id,approvedAt:new Date()}},{new:true,session:s});if(!x)throw new AppError('Transfer is not awaiting approval.',409);await audit(req,'TRANSFER_APPROVED','Transfer',x.id,{status:'PENDING_APPROVAL'},{status:'APPROVED'},null,s);const notifyIds=[x.sender,x.sourceAgent].filter(Boolean).map(String).filter((id,index,all)=>id!==String(req.user._id)&&all.indexOf(id)===index);if(notifyIds.length)await Notification.create(notifyIds.map(user=>({user,title:'Transfer approved',message:`Transfer ${x.reference} has been approved.`,type:'TRANSFER'})),{session:s});return x;});res.json({success:true,data:row});}),
  rejectTransfer: asyncHandler(async(req,res)=>{const reason=String(req.body.reason||'').trim();if(reason.length<5||reason.length>500)throw new AppError('A rejection reason of 5–500 characters is required.');const row=await withTransaction(async session=>{const record=await Transfer.findOneAndUpdate({_id:req.params.id,status:'PENDING_APPROVAL'},{$set:{status:'REJECTED',rejectedReason:reason}},{new:true,session});if(!record)throw new AppError('Only pending transfers can be rejected.',409);await audit(req,'TRANSFER_REJECTED','Transfer',record.id,{status:'PENDING_APPROVAL'},{status:'REJECTED'},reason,session);const notifyIds=[record.sender,record.sourceAgent].filter(Boolean).map(String).filter((id,index,all)=>id!==String(req.user._id)&&all.indexOf(id)===index);if(notifyIds.length)await Notification.create(notifyIds.map(user=>({user,title:'Transfer rejected',message:`Transfer ${record.reference} was rejected. Reason: ${reason}`,type:'TRANSFER'})),{session});return record;});res.json({success:true,data:row});}),
  assignTransfer: asyncHandler(async(req,res)=>{const {agentId}=req.body;if(!isValidObjectId(agentId))throw new AppError('A valid agentId is required.');const row=await withTransaction(async s=>{const t=await Transfer.findById(req.params.id).session(s);if(!t||!['APPROVED','ASSIGNED'].includes(t.status))throw new AppError('Only approved or assigned transfers can be assigned or reassigned.',409);const agent=await User.findOne({_id:agentId,role:'AGENT',status:'ACTIVE'}).session(s);if(!agent)throw new AppError('An active agent account is required.',404);if(String(t.assignedAgent||'')===String(agentId))return t;const agentLock=await User.updateOne({_id:agentId,role:'AGENT',status:'ACTIVE'},{$inc:{financialActivityVersion:1}},{session:s});if(agentLock.modifiedCount!==1)throw new AppError('The selected agent is no longer active.',409);
  if(t.assignedAgent){const oldAgentLock=await User.updateOne({_id:t.assignedAgent,role:'AGENT'},{$inc:{financialActivityVersion:1}},{session:s});if(oldAgentLock.modifiedCount!==1)throw new AppError('Previously assigned agent account could not be locked for reassignment.',409);const old=await Wallet.findOne({agent:t.assignedAgent,currency:t.payoutCurrency}).session(s);if(!old||old.reservedMinor<t.payoutAmountMinor||old.availableMinor>Number.MAX_SAFE_INTEGER-t.payoutAmountMinor)throw new AppError('Existing reservation is inconsistent or the released balance would exceed the supported limit; contact a super administrator.',409);old.reservedMinor-=t.payoutAmountMinor;old.availableMinor+=t.payoutAmountMinor;old.version++;await old.save({session:s});const tx=`REL-${t.reference}-${crypto.randomBytes(4).toString('hex')}`;await postLedgerTransaction({ lines: [{transactionId:tx,account:'AGENT_WALLET_RESERVED',owner:t.assignedAgent,currency:t.payoutCurrency,debitMinor:t.payoutAmountMinor,entryType:'RESERVATION_RELEASE',reference:t.reference,createdBy:req.user._id},{transactionId:tx,account:'AGENT_WALLET_AVAILABLE',owner:t.assignedAgent,currency:t.payoutCurrency,creditMinor:t.payoutAmountMinor,entryType:'RESERVATION_RELEASE',reference:t.reference,createdBy:req.user._id}], session: s });}
  const wallet=await Wallet.findOne({agent:agentId,currency:t.payoutCurrency}).session(s);if(!wallet||wallet.availableMinor<t.payoutAmountMinor)throw new AppError('Agent has insufficient available balance.',409,'INSUFFICIENT_FUNDS');if(wallet.reservedMinor>Number.MAX_SAFE_INTEGER-t.payoutAmountMinor)throw new AppError('The resulting reserved balance would exceed the supported limit.',409);wallet.availableMinor-=t.payoutAmountMinor;wallet.reservedMinor+=t.payoutAmountMinor;wallet.version++;await wallet.save({session:s});const tx=`RSV-${t.reference}-${crypto.randomBytes(4).toString('hex')}`;await postLedgerTransaction({ lines: [{transactionId:tx,account:'AGENT_WALLET_AVAILABLE',owner:agentId,currency:t.payoutCurrency,debitMinor:t.payoutAmountMinor,entryType:'TRANSFER_RESERVATION',reference:t.reference,createdBy:req.user._id},{transactionId:tx,account:'AGENT_WALLET_RESERVED',owner:agentId,currency:t.payoutCurrency,creditMinor:t.payoutAmountMinor,entryType:'TRANSFER_RESERVATION',reference:t.reference,createdBy:req.user._id}], session: s });const before={status:t.status,assignedAgent:t.assignedAgent};t.assignedAgent=agentId;t.status='ASSIGNED';t.assignedAt=new Date();await t.save({session:s});await Notification.create([{user:agentId,title:'New transfer assigned',message:`Transfer ${t.reference} has been assigned to you.`,type:'TRANSFER'}], { session: s });await audit(req,'TRANSFER_ASSIGNED','Transfer',t.id,before,{status:t.status,assignedAgent:agentId},null,s);return t;});res.json({success:true,data:row});}),
  acceptTransfer: asyncHandler(async(req,res)=>{const row=await withTransaction(async s=>{const agentLock=await User.updateOne({_id:req.user._id,role:'AGENT',status:'ACTIVE'},{$inc:{financialActivityVersion:1}},{session:s});if(agentLock.modifiedCount!==1)throw new AppError('Agent account is no longer active.',409);const t=await Transfer.findOneAndUpdate({_id:req.params.id,assignedAgent:req.user._id,status:'ASSIGNED'},{$set:{status:'PROCESSING'}},{new:true,session:s});if(!t)throw new AppError('This transfer is not assigned to you or is no longer available.',409);await audit(req,'TRANSFER_ACCEPTED','Transfer',t.id,{status:'ASSIGNED'},{status:'PROCESSING'},null,s);return t;});res.json({success:true,data:row});}),
  holdTransfer: asyncHandler(async(req,res)=>{const reason=String(req.body.reason||'').trim();if(reason.length<5||reason.length>500)throw new AppError('A reason of 5–500 characters is required to place a transfer on hold.');const row=await withTransaction(async session=>{const record=await Transfer.findOneAndUpdate({_id:req.params.id,status:{$in:['APPROVED','ASSIGNED','PROCESSING']}},{$set:{status:'ON_HOLD',holdReason:reason}},{new:true,session});if(!record)throw new AppError('Transfer cannot be put on hold.',409);await audit(req,'TRANSFER_ON_HOLD','Transfer',record.id,null,{status:'ON_HOLD'},reason,session);return record;});res.json({success:true,data:row});}),
  releaseTransferHold: asyncHandler(async(req,res)=>{const reason=String(req.body.reason||'').trim();if(reason.length<5||reason.length>500)throw new AppError('A reason of 5–500 characters is required to release a transfer hold.');const row=await withTransaction(async s=>{const t=await Transfer.findOne({_id:req.params.id,status:'ON_HOLD'}).session(s);if(!t)throw new AppError('Transfer is not on hold.',409);t.status=t.assignedAgent?'ASSIGNED':'APPROVED';t.holdReason=undefined;await t.save({session:s});await audit(req,'TRANSFER_HOLD_RELEASED','Transfer',t.id,{status:'ON_HOLD'},{status:t.status},reason,s);return t;});res.json({success:true,data:row});}),
  cancelTransfer: asyncHandler(async(req,res)=>{const reason=String(req.body.reason||'').trim();if(reason.length<5||reason.length>500)throw new AppError('A cancellation reason of 5–500 characters is required.');await withTransaction(async s=>{const t=await Transfer.findById(req.params.id).session(s);if(!t||!['PENDING_APPROVAL','APPROVED','ASSIGNED','ON_HOLD'].includes(t.status))throw new AppError('Transfer cannot be cancelled after processing or payout.',409);if(t.assignedAgent){const assignedAgentLock=await User.updateOne({_id:t.assignedAgent,role:'AGENT'},{$inc:{financialActivityVersion:1}},{session:s});if(assignedAgentLock.modifiedCount!==1)throw new AppError('Assigned agent account could not be locked for cancellation.',409);const w=await Wallet.findOne({agent:t.assignedAgent,currency:t.payoutCurrency}).session(s);if(!w||w.reservedMinor<t.payoutAmountMinor||w.availableMinor>Number.MAX_SAFE_INTEGER-t.payoutAmountMinor)throw new AppError('Reservation inconsistency or released balance limit detected.',409);w.reservedMinor-=t.payoutAmountMinor;w.availableMinor+=t.payoutAmountMinor;w.version++;await w.save({session:s});const tx=`CAN-${t.reference}-${crypto.randomBytes(4).toString('hex')}`;await postLedgerTransaction({ lines: [{transactionId:tx,account:'AGENT_WALLET_RESERVED',owner:t.assignedAgent,currency:t.payoutCurrency,debitMinor:t.payoutAmountMinor,entryType:'RESERVATION_RELEASE',reference:t.reference,createdBy:req.user._id},{transactionId:tx,account:'AGENT_WALLET_AVAILABLE',owner:t.assignedAgent,currency:t.payoutCurrency,creditMinor:t.payoutAmountMinor,entryType:'RESERVATION_RELEASE',reference:t.reference,createdBy:req.user._id}], session: s });}const before={status:t.status};t.status='CANCELLED';t.cancelledReason=reason;await t.save({session:s});await audit(req,'TRANSFER_CANCELLED','Transfer',t.id,before,{status:t.status},reason,s);});res.json({success:true,message:'Transfer cancelled; any wallet reservation was released.'});})
});
