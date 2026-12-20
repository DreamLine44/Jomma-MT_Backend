const Notification = require('../models/Notification');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');

module.exports = (config) => ({
  listNotifications: asyncHandler(async (req, res) => { const rows = await Notification.find({ user: req.user.id }).sort({ createdAt: -1 }).limit(100); res.json({ success: true, data: rows }); }),
  markNotificationRead: asyncHandler(async (req, res) => { const row = await Notification.findOneAndUpdate({ _id: req.params.id, user: req.user.id }, { readAt: new Date() }, { new: true }); if (!row) throw new AppError('Notification not found.', 404); res.json({ success: true, data: row }); })
});
