const mongoose = require('mongoose');
const schema = new mongoose.Schema({ organization: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true }, user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }, type: { type: String, trim: true, maxlength: 60, default: 'SYSTEM' }, title: { type: String, required: true, trim: true, maxlength: 200 }, message: { type: String, trim: true, maxlength: 1000, default: '' }, resource: { type: String, maxlength: 500, default: '' }, readAt: { type: Date, default: null } }, { timestamps: true });
schema.index({ user: 1, organization: 1, readAt: 1, createdAt: -1 });
module.exports = mongoose.model('Notification', schema);
