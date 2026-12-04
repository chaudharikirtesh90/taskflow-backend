const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const schema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
  password: { type: String, required: true, select: false, validate: { validator: (value) => Buffer.byteLength(value || '', 'utf8') <= 72, message: 'Password must be 72 UTF-8 bytes or fewer' } },
  role: { type: String, enum: ['ADMIN', 'MANAGER', 'EMPLOYEE'], default: 'EMPLOYEE' },
  organization: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  avatar: { type: String, default: '', maxlength: 500 },
  isActive: { type: Boolean, default: true },
  tokenVersion: { type: Number, default: 0, select: false },
}, { timestamps: true, toJSON: { transform: (_, ret) => { delete ret.password; delete ret.tokenVersion; delete ret.__v; return ret; } } });

schema.pre('save', async function () {
  if (!this.isModified('password')) return;
  this.password = await bcrypt.hash(this.password, 12);
});
schema.methods.comparePassword = function (password) {
  if (typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 72) return Promise.resolve(false);
  return bcrypt.compare(password, this.password);
};

module.exports = mongoose.model('User', schema);
