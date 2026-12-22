const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true, immutable: true },
  title: { type: String, required: true, trim: true, maxlength: 120, immutable: true },
  message: { type: String, required: true, trim: true, maxlength: 1000, immutable: true },
  type: { type: String, default: 'INFO', maxlength: 40, immutable: true },
  readAt: Date
}, { timestamps: true, strict: 'throw' });
schema.index({ user: 1, createdAt: -1 });
schema.index({ user: 1, readAt: 1 });
async function enqueueWebhook(doc) {
  if (!process.env.NOTIFICATION_WEBHOOK_URL || !process.env.JWT_REFRESH_SECRET) return;
  const { enqueueNotification } = require('../services/deliveryOutbox');
  await enqueueNotification({
    secret: process.env.JWT_REFRESH_SECRET,
    session: doc.$session(),
    payload: {
      notificationId: doc.id,
      userId: String(doc.user),
      title: doc.title,
      message: doc.message,
      type: doc.type,
      createdAt: doc.createdAt
    }
  });
}
schema.post('save', async function () {
  await enqueueWebhook(this);
});
schema.post('insertMany', async function (docs) {
  for (const doc of docs) await enqueueWebhook(doc);
});
module.exports = mongoose.model('Notification', schema);
