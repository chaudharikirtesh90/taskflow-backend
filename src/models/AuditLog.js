const mongoose = require('mongoose');
const schema = new mongoose.Schema({ organization: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', default: null, index: true }, actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }, action: { type: String, required: true, maxlength: 100 }, targetType: { type: String, maxlength: 60 }, targetId: { type: String, maxlength: 100 }, metadata: { type: mongoose.Schema.Types.Mixed, default: {} }, ip: { type: String, maxlength: 64 } }, { timestamps: true });
schema.index({ organization: 1, createdAt: -1 }); schema.index({ action: 1, createdAt: -1 }); schema.index({ actor: 1, createdAt: -1 });
module.exports = mongoose.model('AuditLog', schema);
