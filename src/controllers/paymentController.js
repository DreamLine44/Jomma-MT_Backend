const Transfer = require('../models/Transfer');
const User = require('../models/User');
const Wallet = require('../models/Wallet');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/auditService');
const { postLedgerTransaction } = require('../services/ledgerService');
const { recipientDetailsMatch } = require('../utils/recipient');
const {withTransaction} = require('../services/transactionService');
const crypto = require('crypto');
const Notification = require('../models/Notification');
const { pagination, isValidObjectId } = require('../validators/commonValidators');
const realtimeIntegration = require('../services/realtimeIntegration');

module.exports = (config) => ({
  listMyPayments: asyncHandler(async(req,res)=>{const paging=pagination(req.query,25,100);const filter={assignedAgent:req.user._id,status:'PAID'};const [rows,total]=await Promise.all([Transfer.find(filter).sort({paidAt:-1,_id:-1}).skip(paging.skip).limit(paging.limit),Transfer.countDocuments(filter)]);res.json({success:true,data:rows,pagination:{page:paging.page,limit:paging.limit,total}});}),
  recordPayout: asyncHandler(async(req,res)=>{
    if(!isValidObjectId(req.params.transferId))throw new AppError('Invalid transfer ID.');
    if(req.body.recipientConfirmed!==true)throw new AppError('Confirm that the recipient details have been checked against the transfer before payout.');
    if(typeof req.body.recipientName!=='string'||typeof req.body.recipientPhone!=='string')throw new AppError('Enter the recipient name and phone exactly as shown on the transfer.');
    const payoutNote=String(req.body.payoutNote||'').trim();
    if(payoutNote.length>500)throw new AppError('Payout note is too long.');
    const idempotencyKey=String(req.get('Idempotency-Key')||'').trim();
    if(!idempotencyKey||idempotencyKey.length>120)throw new AppError('A unique Idempotency-Key (maximum 120 characters) is required for every payout.');
    const result=await withTransaction(async session=>{
      const agentLock=await User.updateOne({_id:req.user._id,role:'AGENT',status:'ACTIVE'},{$inc:{financialActivityVersion:1}},{session});
      if(agentLock.modifiedCount!==1)throw new AppError('Agent account is no longer active.',409);
      const used=await Transfer.findOne({assignedAgent:req.user._id,payoutIdempotencyKey:idempotencyKey,_id:{$ne:req.params.transferId}}).session(session);
      if(used)throw new AppError('This payout Idempotency-Key was already used for another transfer.',409,'IDEMPOTENCY_CONFLICT');
      const transfer=await Transfer.findOne({_id:req.params.transferId,assignedAgent:req.user._id}).session(session);
      if(!transfer)throw new AppError('Transfer not found or not assigned to you.',404);
      if(!recipientDetailsMatch(req.body.recipientName,req.body.recipientPhone,transfer))throw new AppError('The entered recipient details do not match this transfer. Payout was not recorded.',409,'RECIPIENT_MISMATCH');
      if(transfer.status==='PAID'&&transfer.payoutIdempotencyKey===idempotencyKey)return transfer;
      if(transfer.status!=='PROCESSING')throw new AppError('Confirm the assigned transfer before recording its payout.',409);
      const previous=transfer.status;
      const wallet=await Wallet.findOne({agent:req.user._id,currency:transfer.payoutCurrency}).session(session);
      const alreadyMovedByLegacyAcceptance=Boolean(
        transfer.fundsCommittedAt &&
        wallet &&
        wallet.reservedMinor < transfer.payoutAmountMinor &&
        wallet.paidOutMinor >= transfer.payoutAmountMinor
      );
      if(!alreadyMovedByLegacyAcceptance){
        if(!wallet||wallet.reservedMinor<transfer.payoutAmountMinor||wallet.paidOutMinor>Number.MAX_SAFE_INTEGER-transfer.payoutAmountMinor||wallet.version>=Number.MAX_SAFE_INTEGER){
          throw new AppError('Reserved wallet balance is insufficient or the paid-out total or wallet version would exceed the supported limit.',409);
        }
        wallet.reservedMinor-=transfer.payoutAmountMinor;
        wallet.paidOutMinor+=transfer.payoutAmountMinor;
        wallet.version++;
        await wallet.save({session});
        const transactionId=`PAY-${transfer.reference}`;
        await postLedgerTransaction({ lines: [
          {transactionId,account:'AGENT_WALLET_RESERVED',owner:req.user._id,currency:transfer.payoutCurrency,debitMinor:transfer.payoutAmountMinor,entryType:'CUSTOMER_PAYOUT',reference:transfer.reference,createdBy:req.user._id,note:payoutNote},
          {transactionId,account:'AGENT_WALLET_PAID_OUT',owner:req.user._id,currency:transfer.payoutCurrency,creditMinor:transfer.payoutAmountMinor,entryType:'CUSTOMER_PAYOUT',reference:transfer.reference,createdBy:req.user._id,note:payoutNote}
        ], session });
      }
      transfer.status='PAID';
      transfer.paidAt=new Date();
      transfer.recipientConfirmed=true;
      transfer.payoutNote=payoutNote;
      transfer.payoutIdempotencyKey=idempotencyKey;
      await transfer.save({session});
      await audit(req,'TRANSFER_PAID','Transfer',transfer.id,{status:previous},{status:'PAID',paidAt:transfer.paidAt,recipientConfirmed:true},payoutNote,session);
      const notifyIds=[transfer.sender,transfer.sourceAgent,transfer.createdBy].filter(Boolean).map(String).filter((id,index,all)=>id!==String(req.user._id)&&all.indexOf(id)===index);
      if(notifyIds.length)await Notification.create(notifyIds.map(user=>({user,title:'Transfer paid',message:`Transfer ${transfer.reference} has been marked as paid.`,type:'TRANSFER',resourceType:'Transfer',resourceId:transfer._id})),{session,ordered:true});
      return transfer;
    });
    realtimeIntegration.emitActivity({
      event: 'payment-recorded',
      keys: ['payments', 'receipts', 'transfers', 'transferStats', 'notifications', 'wallets', 'summary', 'ledger', 'audit'],
      userIds: [result.sender, result.sourceAgent, result.assignedAgent, result.createdBy],
      roles: ['ADMIN', 'SUPER_ADMIN'],
      resourceType: 'Transfer',
      resourceId: result.id
    });
    res.json({success:true,data:result});
  }),
  listPayments: asyncHandler(async(req,res)=>{const paging=pagination(req.query,25,100);const [rows,total]=await Promise.all([Transfer.find({status:'PAID'}).populate('assignedAgent','name phone').sort({paidAt:-1,_id:-1}).skip(paging.skip).limit(paging.limit),Transfer.countDocuments({status:'PAID'})]);res.json({success:true,data:rows,pagination:{page:paging.page,limit:paging.limit,total}});})
});
