const Notification = require('../models/Notification');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const { pagination } = require('../validators/commonValidators');
const realtimeIntegration = require('../services/realtimeIntegration');

module.exports = (config) => ({
  listNotifications: asyncHandler(async (req, res) => {
    const filter = { user: req.user.id };
    const paging = pagination(req.query, 25, 100);
    const [rows, total, unreadCount] = await Promise.all([
      Notification.find(filter).sort({ createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit),
      Notification.countDocuments(filter),
      Notification.countDocuments({ ...filter, readAt: { $exists: false } })
    ]);
    res.json({
      success: true,
      data: rows,
      pagination: { page: paging.page, limit: paging.limit, total },
      unreadCount
    });
  }),
  markNotificationRead: asyncHandler(async (req, res) => { const row = await Notification.findOneAndUpdate({ _id: req.params.id, user: req.user.id }, { readAt: new Date() }, { new: true }); if (!row) throw new AppError('Notification not found.', 404); realtimeIntegration.emitActivity({ event: 'notification-read', keys: ['notifications'], userIds: [req.user.id], resourceType: 'Notification', resourceId: row.id }); res.json({ success: true, data: row }); })
});
