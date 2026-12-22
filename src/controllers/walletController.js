const { FUNDING_STATUSES, CURRENCIES } = require('../constants/domain');
const { isValidObjectId, pagination } = require('../validators/commonValidators');
const crypto = require('crypto');
const Wallet = require('../models/Wallet');
const WalletFunding = require('../models/WalletFunding');
const WalletAdjustment = require('../models/WalletAdjustment');
const User = require('../models/User');
const Notification = require('../models/Notification');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/auditService');
const { postLedgerTransaction } = require('../services/ledgerService');
const { withTransaction } = require('../services/transactionService');
const {toMinorUnits,fromMinorUnits} = require('../utils/money');

function formatWalletRows(wallets, pending, disputed, agentId) {
  return wallets.filter(wallet => !agentId || String(wallet.agent) === String(agentId)).map(wallet => {
    const pendingRow = pending.find(row =>
      String(row._id.agent || agentId) === String(wallet.agent) && row._id.currency === wallet.currency
    );
    const disputedRow = disputed.find(row =>
      String(row._id.agent || agentId) === String(wallet.agent) && row._id.currency === wallet.currency
    );
    const pendingMinor = pendingRow?.amount || 0;
    return {
      currency: wallet.currency,
      totalBalanceMinor: wallet.availableMinor + wallet.reservedMinor,
      availableMinor: wallet.availableMinor,
      reservedMinor: wallet.reservedMinor,
      paidOutMinor: wallet.paidOutMinor,
      pendingDepositMinor: pendingMinor,
      disputedFundingCount: disputedRow?.count || 0,
      totalBalance: fromMinorUnits(wallet.availableMinor + wallet.reservedMinor, wallet.currency),
      available: fromMinorUnits(wallet.availableMinor, wallet.currency),
      reserved: fromMinorUnits(wallet.reservedMinor, wallet.currency),
      paidOut: fromMinorUnits(wallet.paidOutMinor, wallet.currency),
      pendingDeposits: fromMinorUnits(pendingMinor, wallet.currency)
    };
  });
}

async function summarize(agentId) {
  return withTransaction(async session => {
    const wallets = await Wallet.find({ agent: agentId }).sort({ currency: 1 }).session(session);
    const existingCurrencies = new Set(wallets.map(wallet => wallet.currency));
    const missingCurrencies = CURRENCIES.filter(currency => !existingCurrencies.has(currency));
    if (missingCurrencies.length) {
      const created = await Wallet.create(
        missingCurrencies.map(currency => ({ agent: agentId, currency })),
        { session, ordered: true }
      );
      wallets.push(...created);
      wallets.sort((left, right) => CURRENCIES.indexOf(left.currency) - CURRENCIES.indexOf(right.currency));
    }
    const pending = await WalletFunding.aggregate([
      { $match: { agent: agentId, status: 'PENDING_CONFIRMATION' } },
      { $group: { _id: { agent: '$agent', currency: '$currency' }, amount: { $sum: '$amountMinor' } } }
    ]).session(session);
    const disputed = await WalletFunding.aggregate([
      { $match: { agent: agentId, status: 'DISPUTED' } },
      { $group: { _id: { agent: '$agent', currency: '$currency' }, count: { $sum: 1 }, amount: { $sum: '$amountMinor' } } }
    ]).session(session);
    return formatWalletRows(wallets, pending, disputed, agentId);
  });
}

module.exports = (config) => ({
  getMyWallets: asyncHandler(async(req,res)=>res.json({success:true,data:await summarize(req.user._id)})),
  getAgentWallets: asyncHandler(async(req,res)=>{const a=await User.findOne({_id:req.params.agentId,role:'AGENT'});if(!a)throw new AppError('Agent not found.',404);res.json({success:true,data:{agent:{id:a.id,name:a.name,email:a.email,status:a.status},wallets:await summarize(a._id)}});}),
  getWalletSummary: asyncHandler(async (req, res) => {
    const data = await withTransaction(async session => {
      const agents = await User.find({ role: 'AGENT' })
        .select('name email phone status').sort({ name: 1 }).session(session);
      if (['SUPER_ADMIN', 'ADMIN'].includes(req.user.role) &&
        !agents.some(agent => String(agent._id) === String(req.user._id))) {
        agents.push(req.user);
      }
      const agentIds = agents.map(agent => agent._id);
      const existingWallets = await Wallet.find({ agent: { $in: agentIds } }).session(session);
      const existingPairs = new Set(existingWallets.map(wallet => `${wallet.agent}:${wallet.currency}`));
      const missingWalletDocuments = [];
      for (const agent of agents) {
        for (const currency of CURRENCIES) {
          if (!existingPairs.has(`${agent._id}:${currency}`)) missingWalletDocuments.push({ agent: agent._id, currency });
        }
      }
      if (missingWalletDocuments.length) {
        await Wallet.create(missingWalletDocuments, { session, ordered: true });
      }
      const wallets = await Wallet.find({ agent: { $in: agentIds } }).sort({ currency: 1 }).session(session);
      const pending = await WalletFunding.aggregate([
        { $match: { agent: { $in: agentIds }, status: 'PENDING_CONFIRMATION' } },
        { $group: { _id: { agent: '$agent', currency: '$currency' }, amount: { $sum: '$amountMinor' } } }
      ]).session(session);
      const disputed = await WalletFunding.aggregate([
        { $match: { agent: { $in: agentIds }, status: 'DISPUTED' } },
        { $group: { _id: { agent: '$agent', currency: '$currency' }, count: { $sum: 1 }, amount: { $sum: '$amountMinor' } } }
      ]).session(session);

      return agents.map(agent => ({
        agent: { id: agent.id, name: agent.name, email: agent.email, phone: agent.phone, status: agent.status },
        wallets: formatWalletRows(wallets, pending, disputed, agent._id)
      }));
    });
    res.json({ success: true, data });
  }),
  createFunding: asyncHandler(async(req,res)=>{
  const {agentId,currency,amount,note}=req.body;if(!isValidObjectId(agentId))throw new AppError('A valid agentId is required.');const amountMinor=toMinorUnits(amount,currency);
  const key=String(req.get('Idempotency-Key')||'').trim();if(!key||key.length>120)throw new AppError('A unique Idempotency-Key (maximum 120 characters) is required.');
  const idempotencyPayloadHash=crypto.createHash('sha256').update(JSON.stringify({agentId:String(agentId),currency,amountMinor,note:String(note||'').slice(0,500)})).digest('hex');
  const prior=await WalletFunding.findOne({createdBy:req.user._id,idempotencyKey:key});
  if(prior){if(prior.idempotencyPayloadHash!==idempotencyPayloadHash)throw new AppError('This Idempotency-Key was already used with different funding details.',409,'IDEMPOTENCY_CONFLICT');return res.status(200).json({success:true,data:prior,replayed:true});}
  const agent=await User.findOne({_id:agentId,role:'AGENT',status:'ACTIVE'});if(!agent)throw new AppError('An active agent account is required.',404);
  try {
   let replayed=false;const funding=await withTransaction(async session=>{
    if(key){const prior=await WalletFunding.findOne({createdBy:req.user._id,idempotencyKey:key}).session(session);if(prior){if(prior.idempotencyPayloadHash!==idempotencyPayloadHash)throw new AppError('This Idempotency-Key was already used with different funding details.',409,'IDEMPOTENCY_CONFLICT');replayed=true;return prior;}}
    const agentLock=await User.updateOne({_id:agentId,role:'AGENT',status:'ACTIVE'},{$inc:{financialActivityVersion:1}},{session});if(agentLock.modifiedCount!==1)throw new AppError('The selected agent is no longer active.',409);
    let wallet=await Wallet.findOne({agent:agentId,currency}).session(session);
    if(!wallet) wallet=(await Wallet.create([{agent:agentId,currency}],{session,ordered:true}))[0];
    const record=(await WalletFunding.create([{reference:`FND-${crypto.randomBytes(7).toString('hex').toUpperCase()}`,agent:agentId,currency,amountMinor,createdBy:req.user._id,note:String(note||'').slice(0,500),idempotencyKey:key||undefined,idempotencyPayloadHash:key?idempotencyPayloadHash:undefined}],{session}))[0];
    await Notification.create([{user:agentId,title:'Wallet funding awaiting confirmation',message:`Funding ${record.reference} is awaiting your confirmation.`,type:'WALLET_FUNDING'}], { session });
    await audit(req,'WALLET_FUNDING_CREATED','WalletFunding',record.id,null,{reference:record.reference,agentId,currency,amountMinor},null,session);
    return record;
   });
   res.status(replayed?200:201).json({success:true,data:funding,replayed});
  } catch(error){if(error.code===11000&&key){const existing=await WalletFunding.findOne({createdBy:req.user._id,idempotencyKey:key});if(existing){if(existing.idempotencyPayloadHash!==idempotencyPayloadHash)throw new AppError('This Idempotency-Key was already used with different funding details.',409,'IDEMPOTENCY_CONFLICT');return res.status(200).json({success:true,data:existing,replayed:true});}}throw error;}
 }),
  listFundings: asyncHandler(async(req,res)=>{if(!['SUPER_ADMIN','ADMIN','AGENT'].includes(req.user.role))throw new AppError('You are not allowed to view wallet funding records.',403);if(req.user.role==='ADMIN'&&!(Array.isArray(req.user.permissions)&&req.user.permissions.includes('WALLETS_READ')))throw new AppError('Your account does not have wallet-reading permission.',403);const filter=req.user.role==='AGENT'?{agent:req.user._id}:{};if(req.query.status!==undefined){if(typeof req.query.status!=='string'||!FUNDING_STATUSES.includes(req.query.status))throw new AppError('Invalid funding status filter.');filter.status=req.query.status;}const paging=pagination(req.query,25,100);const [rows,total]=await Promise.all([WalletFunding.find(filter).populate('agent','name email').populate('createdBy','name').sort({createdAt:-1,_id:-1}).skip(paging.skip).limit(paging.limit),WalletFunding.countDocuments(filter)]);res.json({success:true,data:rows,pagination:{page:paging.page,limit:paging.limit,total}});}),
  confirmFunding: asyncHandler(async(req,res)=>{
    const record=await withTransaction(async s=>{
      const agentLock=await User.updateOne({_id:req.user._id,role:'AGENT',status:'ACTIVE'},{$inc:{financialActivityVersion:1}},{session:s});
      if(agentLock.modifiedCount!==1)throw new AppError('Agent account is no longer active.',409);
      const f=await WalletFunding.findOne({_id:req.params.id,agent:req.user._id,status:'PENDING_CONFIRMATION'}).session(s);
      if(!f)throw new AppError('Funding is not awaiting your confirmation.',409);
      let w=await Wallet.findOne({agent:req.user._id,currency:f.currency}).session(s);
      if(!w) w=(await Wallet.create([{agent:req.user._id,currency:f.currency}],{session:s,ordered:true}))[0];
      if(!Number.isSafeInteger(w.availableMinor+w.reservedMinor)||w.availableMinor+w.reservedMinor>Number.MAX_SAFE_INTEGER-f.amountMinor){
        throw new AppError('The resulting wallet balance would exceed the supported safe-integer limit.',409);
      }
      w.availableMinor+=f.amountMinor;
      w.version=(w.version||0)+1;
      await w.save({session:s});
      f.status='CONFIRMED';
      f.confirmedAt=new Date();
      f.confirmedBy=req.user._id;
      await f.save({session:s});
      const tx=`FUND-${f.reference}`;
      await postLedgerTransaction({lines:[
        {transactionId:tx,account:'FUNDING_CLEARING',currency:f.currency,debitMinor:f.amountMinor,entryType:'WALLET_FUNDING',reference:f.reference,createdBy:req.user._id},
        {transactionId:tx,account:'AGENT_WALLET_AVAILABLE',owner:req.user._id,currency:f.currency,creditMinor:f.amountMinor,entryType:'WALLET_FUNDING',reference:f.reference,createdBy:req.user._id}
      ],session:s});
      await audit(req,'WALLET_FUNDING_CONFIRMED','WalletFunding',f.id,{status:'PENDING_CONFIRMATION'},{status:'CONFIRMED',amountMinor:f.amountMinor},null,s);
      if(String(f.createdBy)!==String(req.user._id))await Notification.create([{user:f.createdBy,title:'Agent confirmed wallet funding',message:`Funding ${f.reference} was confirmed by the agent.`,type:'WALLET_FUNDING'}],{session:s});
      return f;
    });
    res.json({success:true,data:record});
  }),
  disputeFunding: asyncHandler(async(req,res)=>{const reason=String(req.body.reason||'').trim();if(reason.length<5||reason.length>500)throw new AppError('Provide a dispute reason between 5 and 500 characters.');const f=await withTransaction(async session=>{const agentLock=await User.updateOne({_id:req.user._id,role:'AGENT',status:'ACTIVE'},{$inc:{financialActivityVersion:1}},{session});if(agentLock.modifiedCount!==1)throw new AppError('Agent account is no longer active.',409);const record=await WalletFunding.findOneAndUpdate({_id:req.params.id,agent:req.user._id,status:'PENDING_CONFIRMATION'},{$set:{status:'DISPUTED',disputeReason:reason}},{new:true,session});if(!record)throw new AppError('Funding is not awaiting confirmation.',409);await audit(req,'WALLET_FUNDING_DISPUTED','WalletFunding',record.id,{status:'PENDING_CONFIRMATION'},{status:'DISPUTED'},reason,session);if(String(record.createdBy)!==String(req.user._id))await Notification.create([{user:record.createdBy,title:'Agent disputed wallet funding',message:`Funding ${record.reference} was disputed. Reason: ${reason}`,type:'WALLET_FUNDING'}], { session });return record;});res.json({success:true,data:f});}),
  reopenFunding: asyncHandler(async(req,res)=>{const reason=String(req.body.reason||'').trim();if(reason.length<5||reason.length>500)throw new AppError('A reason of 5–500 characters is required.');const f=await withTransaction(async session=>{const record=await WalletFunding.findOneAndUpdate({_id:req.params.id,status:'DISPUTED'},{$set:{status:'PENDING_CONFIRMATION'},$unset:{disputeReason:1}},{new:true,session});if(!record)throw new AppError('Only disputed funding can be reopened.',409);await Notification.create([{user:record.agent,title:'Wallet funding requires confirmation again',message:`Funding ${record.reference} has been reopened for your review.`,type:'WALLET_FUNDING'}], { session });await audit(req,'WALLET_FUNDING_REOPENED','WalletFunding',record.id,{status:'DISPUTED'},{status:'PENDING_CONFIRMATION'},reason,session);return record;});res.json({success:true,data:f});}),
  resolveFundingDispute: asyncHandler(async(req,res)=>{const decision=String(req.body.decision||'').toUpperCase(),reason=String(req.body.reason||'').trim();if(!['REOPEN','CANCEL'].includes(decision)||reason.length<5||reason.length>500)throw new AppError('Choose REOPEN or CANCEL and provide a reason of 5–500 characters.');const f=await withTransaction(async s=>{const record=await WalletFunding.findOne({_id:req.params.id,status:'DISPUTED'}).session(s);if(!record)throw new AppError('Only disputed funding can be resolved.',409);const before={status:record.status,disputeReason:record.disputeReason};if(decision==='REOPEN'){record.status='PENDING_CONFIRMATION';record.disputeReason=undefined;}else{record.status='CANCELLED';record.cancelReason=reason;}await record.save({session:s});if(decision==='REOPEN')await Notification.create([{user:record.agent,title:'Funding dispute reviewed',message:`Funding ${record.reference} is ready for your confirmation again.`,type:'WALLET_FUNDING'}], { session: s });else await Notification.create([{user:record.agent,title:'Wallet funding cancelled',message:`Funding ${record.reference} was cancelled after dispute review.`,type:'WALLET_FUNDING'}], { session: s });await audit(req,'WALLET_FUNDING_DISPUTE_RESOLVED','WalletFunding',record.id,before,{status:record.status,decision},reason,s);return record;});res.json({success:true,data:f});}),

  listWalletAdjustments: asyncHandler(async (req, res) => {
    const agentId = req.params.agentId;
    if (!isValidObjectId(agentId)) throw new AppError('A valid agent ID is required.');
    const paging = pagination(req.query, 25, 100);
    const filter = { agent: agentId };
    if (req.query.currency !== undefined) {
      if (typeof req.query.currency !== 'string' || !CURRENCIES.includes(req.query.currency)) throw new AppError('Unsupported wallet currency filter.');
      filter.currency = req.query.currency;
    }
    const [rows, total] = await Promise.all([
      WalletAdjustment.find(filter).populate('createdBy', 'name').sort({ createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit),
      WalletAdjustment.countDocuments(filter)
    ]);
    res.json({ success: true, data: rows, pagination: { page: paging.page, limit: paging.limit, total } });
  }),
  createWalletAdjustment: asyncHandler(async (req, res) => {
    const agentId = req.params.agentId;
    const { currency, amount, direction } = req.body;
    const normalizedDirection = String(direction || '').toUpperCase();
    const reason = String(req.body.reason || '').trim();
    if (!isValidObjectId(agentId)) throw new AppError('A valid agent ID is required.');
    if (!CURRENCIES.includes(currency)) throw new AppError('Unsupported wallet currency.');
    if (!['CREDIT', 'DEBIT'].includes(normalizedDirection)) throw new AppError('Direction must be CREDIT or DEBIT.');
    if (reason.length < 5 || reason.length > 500) throw new AppError('A reason of 5–500 characters is required.');
    const amountMinor = toMinorUnits(amount, currency);
    const idempotencyKey = String(req.get('Idempotency-Key') || '').trim();
    if (!idempotencyKey || idempotencyKey.length > 120) throw new AppError('A unique Idempotency-Key (maximum 120 characters) is required.');
    const payloadHash = crypto.createHash('sha256').update(JSON.stringify({ agentId, currency, amountMinor, direction: normalizedDirection, reason })).digest('hex');

    if (idempotencyKey) {
      const existing = await WalletAdjustment.findOne({ createdBy: req.user._id, idempotencyKey });
      if (existing) {
        if (existing.idempotencyPayloadHash !== payloadHash) throw new AppError('This Idempotency-Key was already used with different adjustment details.', 409, 'IDEMPOTENCY_CONFLICT');
        return res.json({ success: true, data: existing, replayed: true });
      }
    }

    try {
      let replayed = false;
      const adjustment = await withTransaction(async (session) => {
        if (idempotencyKey) {
          const existing = await WalletAdjustment.findOne({ createdBy: req.user._id, idempotencyKey }).session(session);
          if (existing) {
            if (existing.idempotencyPayloadHash !== payloadHash) throw new AppError('This Idempotency-Key was already used with different adjustment details.', 409, 'IDEMPOTENCY_CONFLICT');
            replayed = true;
            return existing;
          }
        }

        const isOwnAccount = String(agentId) === String(req.user._id);
        const targetFilter = isOwnAccount
          ? { _id: agentId, role: { $in: ['SUPER_ADMIN', 'ADMIN'] }, status: 'ACTIVE' }
          : { _id: agentId, role: 'AGENT', status: 'ACTIVE' };
        const agentLock = await User.updateOne(targetFilter, { $inc: { financialActivityVersion: 1 } }, { session });
        if (agentLock.modifiedCount !== 1) throw new AppError(isOwnAccount ? 'Your active administrator account could not be found.' : 'The selected agent is no longer active.', 409);
        let wallet = await Wallet.findOne({ agent: agentId, currency }).session(session);
        if (!wallet) wallet = (await Wallet.create([{ agent: agentId, currency }], { session, ordered: true }))[0];

        if (normalizedDirection === 'CREDIT') {
          const totalBalance = (wallet.availableMinor || 0) + (wallet.reservedMinor || 0);
          if (!Number.isSafeInteger(totalBalance) || totalBalance > Number.MAX_SAFE_INTEGER - amountMinor) throw new AppError('The adjusted wallet balance would exceed the supported limit.', 409);
          wallet.availableMinor += amountMinor;
        } else {
          if (wallet.availableMinor < amountMinor) throw new AppError('The wallet does not have enough available balance for this adjustment.', 409);
          wallet.availableMinor -= amountMinor;
        }
        wallet.version += 1;
        await wallet.save({ session });

        const reference = `ADJ-${crypto.randomBytes(7).toString('hex').toUpperCase()}`;
        const record = (await WalletAdjustment.create([{
          reference, agent: agentId, currency, amountMinor,
          direction: normalizedDirection, reason, createdBy: req.user._id,
          idempotencyKey: idempotencyKey || undefined,
          idempotencyPayloadHash: idempotencyKey ? payloadHash : undefined
        }], { session }))[0];

        const lines = normalizedDirection === 'CREDIT'
          ? [
              { account: 'WALLET_ADJUSTMENT_CLEARING', debitMinor: amountMinor },
              { account: 'AGENT_WALLET_AVAILABLE', owner: agentId, creditMinor: amountMinor }
            ]
          : [
              { account: 'AGENT_WALLET_AVAILABLE', owner: agentId, debitMinor: amountMinor },
              { account: 'WALLET_ADJUSTMENT_CLEARING', creditMinor: amountMinor }
            ];
        await postLedgerTransaction({ lines: lines.map((line) => ({
          transactionId: reference, ...line, currency, entryType: 'WALLET_ADJUSTMENT',
          reference, createdBy: req.user._id, note: reason
        })), session });
        await audit(req, 'WALLET_ADJUSTED', 'WalletAdjustment', record.id, null, {
          reference, agentId, currency, amountMinor, direction: normalizedDirection,
          availableBalanceMinor: wallet.availableMinor
        }, reason, session);
        return record;
      });
      res.status(replayed ? 200 : 201).json({ success: true, data: adjustment, replayed });
    } catch (error) {
      if (error.code === 11000 && idempotencyKey) {
        const existing = await WalletAdjustment.findOne({ createdBy: req.user._id, idempotencyKey });
        if (existing) {
          if (existing.idempotencyPayloadHash !== payloadHash) throw new AppError('This Idempotency-Key was already used with different adjustment details.', 409, 'IDEMPOTENCY_CONFLICT');
          return res.json({ success: true, data: existing, replayed: true });
        }
      }
      throw error;
    }
  }),
  cancelFunding: asyncHandler(async(req,res)=>{const reason=String(req.body.reason||'').trim();if(reason.length<5||reason.length>500)throw new AppError('A cancellation reason of 5–500 characters is required.');const f=await withTransaction(async session=>{const record=await WalletFunding.findOneAndUpdate({_id:req.params.id,status:{$in:['PENDING_CONFIRMATION','DISPUTED']}},{$set:{status:'CANCELLED',cancelReason:reason}},{new:true,session});if(!record)throw new AppError('Only pending or disputed funding can be cancelled.',409);await Notification.create([{user:record.agent,title:'Wallet funding cancelled',message:`Funding ${record.reference} was cancelled.`,type:'WALLET_FUNDING'}], { session });await audit(req,'WALLET_FUNDING_CANCELLED','WalletFunding',record.id,null,{status:'CANCELLED'},reason,session);return record;});return res.json({success:true,data:f});})
});
