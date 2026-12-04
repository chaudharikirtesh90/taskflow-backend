const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  organization: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  kind: { type: String, enum: ['AVATAR', 'ATTACHMENT'], required: true },
  storageKey: { type: String, required: true, unique: true },
  originalName: { type: String, required: true, maxlength: 255 },
  mimeType: { type: String, enum: ['image/png', 'image/jpeg', 'application/pdf', 'text/plain'], required: true },
  size: { type: Number, required: true, min: 1, max: 5 * 1024 * 1024 },
  uploader: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  profileUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  task: { type: mongoose.Schema.Types.ObjectId, ref: 'Task', default: null, index: true },
}, { timestamps: true });
module.exports = mongoose.model('FileAsset', schema);
