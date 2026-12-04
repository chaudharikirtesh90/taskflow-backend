const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  organization: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  webhook: { type: mongoose.Schema.Types.ObjectId, ref: 'Webhook', required: true, index: true },
  event: { type: String, required: true },
  requestId: { type: String, required: true },
  status: { type: String, enum: ['PENDING', 'DELIVERED', 'FAILED', 'RECEIVED'], required: true },
  statusCode: { type: Number, default: null },
  responseSummary: { type: String, maxlength: 500, default: '' },
  payload: { type: mongoose.Schema.Types.Mixed, default: {} },
  payloadHash: { type: String, required: true },
  attemptedAt: { type: Date, default: Date.now },
}, { timestamps: true });
schema.index({ organization: 1, createdAt: -1 });
module.exports = mongoose.model('WebhookDelivery', schema);
