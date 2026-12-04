const { body } = require('express-validator');
const User = require('../models/User');
const asyncHandler = require('../utils/asyncHandler');
const escapeRegex = require('../utils/escapeRegex');
const audit = require('../utils/audit');

// Directory search for the "add member" picker: only ever returns name/email/avatar.
exports.search = asyncHandler(async (req, res) => {
  if (req.query.scope === 'organization') {
    if (!['ADMIN', 'MANAGER'].includes(req.user.role)) return res.status(403).json({ success: false, message: 'Manager role required' });
    return res.json({ success: true, users: await User.find({ organization: req.user.organization }).sort('-createdAt').limit(200) });
  }
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ success: true, users: [] });
  const pattern = new RegExp(escapeRegex(q), 'i');
  res.json({ success: true, users: await User.find({ organization: req.user.organization, $or: [{ name: pattern }, { email: pattern }] }).select('name email avatar role').limit(10) });
});
exports.updateRules = [body('name').optional().trim().isLength({ min: 2, max: 80 })];
exports.updateMe = asyncHandler(async (req, res) => {
  ['name'].forEach((k) => { if (Object.hasOwn(req.body, k)) req.user[k] = req.body[k]; });
  await req.user.save();
  res.json({ success: true, user: req.user });
});
exports.passwordRules = [body('currentPassword').isString().isLength({ min: 1, max: 200 }).custom(v => Buffer.byteLength(v, 'utf8') <= 72), body('newPassword').isStrongPassword({ minLength: 10, maxLength: 72, minLowercase: 1, minUppercase: 1, minNumbers: 1, minSymbols: 0 }).custom(v => Buffer.byteLength(v, 'utf8') <= 72).withMessage('Password must be 72 UTF-8 bytes or fewer')];
exports.changePassword = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id).select('+password +tokenVersion');
  if (!(await user.comparePassword(req.body.currentPassword))) {
    await audit(req, 'AUTH_PASSWORD_CHANGE_FAILED', 'User', user._id);
    return res.status(401).json({ success: false, message: 'Current password is incorrect' });
  }
  user.password = req.body.newPassword;
  user.tokenVersion += 1; // invalidates all existing tokens
  await user.save();
  await require('../services/authTokens').revokeUserSessions(user._id);
  require('../services/authTokens').clearRefreshCookie(res);
  await audit(req, 'AUTH_PASSWORD_CHANGE', 'User', user._id);
  res.json({ success: true, message: 'Password updated. Please log in again.' });
});
