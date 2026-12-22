const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  transfer: { type: mongoose.Schema.Types.ObjectId, ref: 'Transfer', required: true, immutable: true },
  archivedAt: { type: Date, default: null },
  importantAt: { type: Date, default: null }
}, { timestamps: true, strict: 'throw' });

schema.index({ user: 1, transfer: 1 }, { unique: true });
schema.index({ user: 1, archivedAt: -1, _id: -1 });
schema.index({ user: 1, importantAt: -1, _id: -1 });

module.exports = mongoose.model('TransferArchive', schema);
