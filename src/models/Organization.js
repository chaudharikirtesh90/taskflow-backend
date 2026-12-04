const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  codeHash: { type: String, required: true, unique: true, select: false },
  isActive: { type: Boolean, default: true },
}, { timestamps: true });
module.exports = mongoose.model('Organization', schema);
