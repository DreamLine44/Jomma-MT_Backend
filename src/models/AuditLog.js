const mongoose = require('mongoose');
const schema = new mongoose.Schema({ actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, actorRole: String, action: { type: String, required: true }, resourceType: String, resourceId: String, before: mongoose.Schema.Types.Mixed, after: mongoose.Schema.Types.Mixed, reason: String, ip: String }, { timestamps: true, strict: 'throw' });
schema.index({ createdAt: -1, _id: -1 });
schema.index({ actor: 1, createdAt: -1, _id: -1 });
schema.pre('save', function() { if (!this.isNew) throw new Error('Audit records are immutable.'); });
for (const method of ['updateOne','updateMany','findOneAndUpdate','replaceOne','findOneAndReplace','deleteOne','deleteMany','findOneAndDelete']) {
  schema.pre(method, function() { throw new Error('Audit records are immutable.'); });
}
module.exports = mongoose.model('AuditLog', schema);
