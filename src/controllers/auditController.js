const AuditLog = require('../models/AuditLog');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const { pagination, isValidObjectId } = require('../validators/commonValidators');

module.exports = () => ({
  listAuditLogs: asyncHandler(async (req, res) => {
    const filter = {};
    if (req.query.actorId !== undefined) {
      if (!isValidObjectId(req.query.actorId)) throw new AppError('Invalid actor ID filter.');
      filter.actor = req.query.actorId;
    }
    if (req.query.action !== undefined) {
      if (typeof req.query.action !== 'string' || req.query.action.length > 100) throw new AppError('Invalid audit action filter.');
      filter.action = req.query.action;
    }
    if (req.query.resourceType !== undefined) {
      if (typeof req.query.resourceType !== 'string' || req.query.resourceType.length > 80) throw new AppError('Invalid resource type filter.');
      filter.resourceType = req.query.resourceType;
    }
    if (req.query.resourceId !== undefined) {
      if (typeof req.query.resourceId !== 'string' || req.query.resourceId.length > 120) throw new AppError('Invalid resource ID filter.');
      filter.resourceId = req.query.resourceId;
    }
    const paging = pagination(req.query, 50, 100);
    const [rows, total] = await Promise.all([
      AuditLog.find(filter).populate('actor', 'name email role').sort({ createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit),
      AuditLog.countDocuments(filter)
    ]);
    res.json({ success: true, data: rows, pagination: { page: paging.page, limit: paging.limit, total } });
  })
});
