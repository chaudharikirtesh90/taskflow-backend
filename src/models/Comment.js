const mongoose = require('mongoose');
const schema = new mongoose.Schema({ task: { type: mongoose.Schema.Types.ObjectId, ref: 'Task', required: true }, author: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }, body: { type: String, required: true, trim: true, maxlength: 5000 } }, { timestamps: true });
schema.index({ task: 1, createdAt: 1 });
module.exports = mongoose.model('Comment', schema);
