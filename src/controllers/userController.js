const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const Wallet = require('../models/Wallet');
const Transfer = require('../models/Transfer');
const { ADMIN_PERMISSIONS, CURRENCIES, ROLES, USER_STATUSES } = require('../constants/domain');
const { isValidEmail, isValidObjectId, pagination } = require('../validators/commonValidators');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../services/auditService');
const {withTransaction} = require('../services/transactionService');

module.exports = (config) => ({
  createUser: asyncHandler(async (req, res) => {
    const { name, email, phone, role, permissions = [] } = req.body;
    const allowed = req.user.role === 'SUPER_ADMIN'
      ? ['ADMIN', 'AGENT', 'CUSTOMER']
      : ['AGENT', 'CUSTOMER'];
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanPhone = typeof phone === 'string' ? phone.trim() : '';

    if (!cleanName || cleanName.length > 100 || !isValidEmail(cleanEmail) ||
      cleanPhone.length > 30 || (phone !== undefined && typeof phone !== 'string') ||
      !allowed.includes(role)) {
      throw new AppError('Provide a valid name, email, optional phone, and permitted role.');
    }
    if (!Array.isArray(permissions)) throw new AppError('Permissions must be an array.');
    if (req.user.role !== 'SUPER_ADMIN' && permissions.length) {
      throw new AppError('Only the Super Admin can grant permissions.');
    }
    if (permissions.some(permission => !ADMIN_PERMISSIONS.includes(permission)) ||
      new Set(permissions).size !== permissions.length) {
      throw new AppError('One or more permissions are invalid or duplicated.');
    }
    if (role !== 'ADMIN' && permissions.length) {
      throw new AppError('Permissions can only be assigned to administrator accounts.');
    }

    const invitationToken = crypto.randomBytes(32).toString('base64url');
    const invitationExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), config.bcryptRounds);
    const created = await withTransaction(async session => {
      const user = (await User.create([{
        name: cleanName,
        email: cleanEmail,
        phone: cleanPhone || undefined,
        role,
        permissions,
        status: 'PENDING',
        passwordHash,
        invitationTokenHash: crypto.createHash('sha256').update(invitationToken).digest('hex'),
        invitationExpiresAt,
        invitationAccepted: false
      }], { session }))[0];
      if (role === 'AGENT') {
        await Wallet.create(CURRENCIES.map(currency => ({ agent: user._id, currency })), { session });
      }
      await audit(req, 'USER_INVITED', 'User', user.id, null, {
        name: user.name,
        email: user.email,
        role: user.role,
        permissions: user.permissions,
        status: user.status,
        invitationExpiresAt
      }, null, session);
      return user;
    });

    res.status(201).json({
      success: true,
      data: {
        id: created.id,
        name: created.name,
        email: created.email,
        role: created.role,
        permissions: created.permissions,
        status: created.status,
        createdAt: created.createdAt,
        invitationToken,
        invitationExpiresAt
      }
    });
  }),
  resendInvitation: asyncHandler(async (req, res) => {
    const invitationToken = crypto.randomBytes(32).toString('base64url');
    const invitationExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const invitationTokenHash = crypto.createHash('sha256').update(invitationToken).digest('hex');
    const invitedUser = await withTransaction(async session => {
      const user = await User.findOneAndUpdate(
        { _id: req.params.id, status: { $in: ['PENDING', 'DISABLED'] }, invitationAccepted: false },
        { $set: { status: 'PENDING', invitationTokenHash, invitationExpiresAt } },
        { new: true, session }
      );
      if (!user) throw new AppError('Pending invitation not found.', 404, 'INVITATION_NOT_FOUND');
      await audit(req, 'USER_INVITATION_REISSUED', 'User', user.id, null, {
        email: user.email,
        role: user.role,
        invitationExpiresAt
      }, null, session);
      return user;
    });
    res.json({
      success: true,
      data: {
        id: invitedUser.id,
        name: invitedUser.name,
        email: invitedUser.email,
        role: invitedUser.role,
        status: invitedUser.status,
        invitationToken,
        invitationExpiresAt
      }
    });
  }),
  listUsers: asyncHandler(async(req,res)=>{const filter={};if(req.query.role!==undefined){if(typeof req.query.role!=='string'||!ROLES.includes(req.query.role))throw new AppError('Invalid role filter.');filter.role=req.query.role;}if(req.query.status!==undefined){if(typeof req.query.status!=='string'||!USER_STATUSES.includes(req.query.status))throw new AppError('Invalid account status filter.');filter.status=req.query.status;}const paging=pagination(req.query,25,100);const [users,total]=await Promise.all([User.find(filter).select('name email phone role permissions status createdAt +invitationAccepted').sort({createdAt:-1,_id:-1}).skip(paging.skip).limit(paging.limit),User.countDocuments(filter)]);res.json({success:true,data:users,pagination:{page:paging.page,limit:paging.limit,total}});}),
  updateUserStatus: asyncHandler(async(req,res)=>{
  if(!isValidObjectId(req.params.id))throw new AppError('Invalid user ID.');
  const {status,reason}=req.body;const cleanReason=String(reason||'').trim();
  if(!['ACTIVE','SUSPENDED','DISABLED'].includes(status)||cleanReason.length<5||cleanReason.length>500)throw new AppError('Provide a valid status and a reason of 5–500 characters.');
  const result=await withTransaction(async session=>{
   const user=await User.findById(req.params.id).select('+invitationAccepted').session(session);if(!user)throw new AppError('User not found.',404);
   if(user.role==='SUPER_ADMIN'||String(user._id)===req.user.id||(req.user.role==='ADMIN'&&user.role==='ADMIN'))throw new AppError('You cannot change this account.',403);
   if(user.invitationAccepted===false&&status==='ACTIVE')throw new AppError('A pending member must accept their invitation before the account can be activated.',409,'INVITATION_ACCEPTANCE_REQUIRED');
   if(user.status==='PENDING'&&status!=='DISABLED')throw new AppError('Pending invitations can only be cancelled or accepted by the member.',409,'INVITATION_ACCEPTANCE_REQUIRED');
   if(user.role==='AGENT'&&status!=='ACTIVE'){
    const reserved=await Wallet.aggregate([{$match:{agent:user._id}},{$group:{_id:null,total:{$sum:'$reservedMinor'}}}]).session(session);
    const active=await Transfer.countDocuments({$or:[{assignedAgent:user._id,status:{$in:['ASSIGNED','PROCESSING','ON_HOLD']}},{sourceAgent:user._id,status:{$in:['PENDING_APPROVAL','APPROVED','ASSIGNED','PROCESSING','ON_HOLD']}}]}).session(session);
    const pendingFunding=await require('../models/WalletFunding').countDocuments({agent:user._id,status:{$in:['PENDING_CONFIRMATION','DISPUTED']}}).session(session);
    if((reserved[0]?.total||0)>0||active>0||pendingFunding>0)throw new AppError('Resolve this agent’s active sender/recipient transfers, reserved funds and pending/disputed funding before suspending the account.',409);
   }
   const before={status:user.status};user.status=status;
   if(status!=='ACTIVE'){user.refreshTokenVersion++;user.refreshTokenHash=undefined;user.refreshTokenExpiresAt=undefined;}
   if(status==='DISABLED'&&user.invitationAccepted===false){user.invitationTokenHash=undefined;user.invitationExpiresAt=undefined;}
   await user.save({session});
   await audit(req,'USER_STATUS_CHANGED','User',user.id,before,{status},cleanReason,session);
   return {id:user.id,status};
  });
  res.json({success:true,data:result});
 }),
  updateAdminPermissions: asyncHandler(async(req,res)=>{if(!isValidObjectId(req.params.id))throw new AppError('Invalid administrator ID.');const permissions=req.body.permissions;const reason=String(req.body.reason||'').trim();if(reason.length<5||reason.length>500)throw new AppError('A reason of 5–500 characters is required.');if(!Array.isArray(permissions))throw new AppError('Permissions must be an array.');if(permissions.some(p=>!ADMIN_PERMISSIONS.includes(p))||new Set(permissions).size!==permissions.length)throw new AppError('Invalid or duplicated permission.');const result=await withTransaction(async session=>{const target=await User.findOne({_id:req.params.id,role:'ADMIN'}).session(session);if(!target)throw new AppError('Admin account not found.',404);const before={permissions:target.permissions};target.permissions=permissions;await target.save({session});await audit(req,'ADMIN_PERMISSIONS_CHANGED','User',target.id,before,{permissions},reason,session);return {id:target.id,permissions:target.permissions};});res.json({success:true,data:result});})
});
