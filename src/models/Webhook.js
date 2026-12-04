const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  organization: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  event: { type: String, enum: ['task.submitted', 'task.approved', 'task.rejected'], required: true },
  enabled: { type: Boolean, default: true },
  secret: { type: String, required: true, select: false },
}, { timestamps: true });
schema.index({ organization: 1, event: 1, enabled: 1 });
module.exports = mongoose.model('Webhook', schema);
