const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { body } = require('express-validator');
const User = require('../models/User');
const Organization = require('../models/Organization');
const Session = require('../models/Session');
const PasswordReset = require('../models/PasswordReset');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../utils/audit');
const tokens = require('../services/authTokens');
const { revokeUserSessions, revokeSession } = tokens;

const passwordRule = (value) => Buffer.byteLength(value || '', 'utf8') <= 72;
const codeHash = (value) => crypto.createHash('sha256').update(String(value || '').trim().toUpperCase()).digest('hex');
const dummyPasswordHash = bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 12);

exports.registerRules = [
  body('name').trim().isLength({ min: 2, max: 80 }),
  body('email').isEmail().normalizeEmail(),
  body('password').isString().isStrongPassword({ minLength: 10, maxLength: 72, minLowercase: 1, minUppercase: 1, minNumbers: 1, minSymbols: 0 }).custom(passwordRule).withMessage('Password must be 72 UTF-8 bytes or fewer'),
  body('organizationCode').isString().trim().isLength({ min: 6, max: 80 }),
];
exports.loginRules = [body('email').isEmail().normalizeEmail(), body('password').isString().isLength({ min: 1, max: 200 }).custom(passwordRule).withMessage('Password must be 72 UTF-8 bytes or fewer')];
exports.forgotRules = [body('email').isEmail().normalizeEmail()];
exports.resetRules = [body('token').isString().isLength({ min: 32, max: 200 }), body('password').isString().isStrongPassword({ minLength: 10, maxLength: 72, minLowercase: 1, minUppercase: 1, minNumbers: 1, minSymbols: 0 }).custom(passwordRule).withMessage('Password must be 72 UTF-8 bytes or fewer')];

exports.register = asyncHandler(async (req, res) => {
  const organization = await Organization.findOne({ codeHash: codeHash(req.body.organizationCode), isActive: true }).select('+codeHash');
  if (!organization) return res.status(422).json({ success: false, message: 'Invalid organization invite code' });
  if (await User.exists({ email: req.body.email })) return res.status(409).json({ success: false, message: 'An account with that email already exists' });
  const user = await User.create({ name: req.body.name, email: req.body.email, password: req.body.password, organization: organization._id, role: 'EMPLOYEE' });
  req.organization = organization._id;
  await audit(req, 'AUTH_REGISTER', 'User', user._id);
  res.status(201).json({ success: true, ...await tokens.createSession(user, req, res) });
});

exports.login = asyncHandler(async (req, res) => {
  const user = await User.findOne({ email: req.body.email }).select('+password +tokenVersion');
  const passwordMatches = await bcrypt.compare(req.body.password, user?.password || dummyPasswordHash);
  if (!user || !passwordMatches) {
    await audit(req, 'AUTH_LOGIN_FAILED', 'User', user?._id, { email: req.body.email });
    return res.status(401).json({ success: false, message: 'Invalid email or password' });
  }
  if (!user.organization || user.isActive === false) {
    await audit(req, 'AUTH_LOGIN_BLOCKED', 'User', user._id);
    return res.status(403).json({ success: false, message: 'This account is unavailable' });
  }
  req.organization = user.organization;
  await audit(req, 'AUTH_LOGIN', 'User', user._id);
  res.json({ success: true, ...await tokens.createSession(user, req, res) });
});

exports.refresh = asyncHandler(async (req, res) => {
  const result = await tokens.rotate(req, res);
  if (result.status !== 200) return res.status(result.status).json({ success: false, message: result.message });
  res.json({ success: true, ...result.data });
});

exports.logout = asyncHandler(async (req, res) => {
  await revokeSession(req.sessionId);
  tokens.clearRefreshCookie(res);
  await audit(req, 'AUTH_LOGOUT', 'Session', req.sessionId);
  res.status(204).send();
});

exports.me = (req, res) => res.json({ success: true, user: req.user });

exports.sessions = asyncHandler(async (req, res) => {
  const sessions = await Session.find({ user: req.user._id, organization: req.user.organization, revokedAt: null, expiresAt: { $gt: new Date() } }).select('userAgent ip lastUsedAt createdAt expiresAt').sort('-lastUsedAt').lean();
  res.json({ success: true, sessions: sessions.map((s) => ({ ...s, current: s._id.toString() === req.sessionId.toString() })) });
});

exports.revokeSession = asyncHandler(async (req, res) => {
  const sessionId = req.body?.sessionId;
  if (!sessionId) {
    req.user.tokenVersion += 1;
    await req.user.save();
    await revokeUserSessions(req.user._id);
    tokens.clearRefreshCookie(res);
    await audit(req, 'AUTH_LOGOUT_ALL', 'User', req.user._id);
    return res.status(204).send();
  }
  const session = await Session.findOne({ _id: sessionId, user: req.user._id, organization: req.user.organization, revokedAt: null });
  if (!session) return res.status(404).json({ success: false, message: 'Session not found' });
  await revokeSession(session._id);
  if (session._id.equals(req.sessionId)) tokens.clearRefreshCookie(res);
  await audit(req, 'AUTH_SESSION_REVOKE', 'Session', session._id);
  res.status(204).send();
});

exports.forgotPassword = asyncHandler(async (req, res) => {
  const user = await User.findOne({ email: req.body.email, isActive: true }).select('email name');
  if (user) {
    const raw = crypto.randomBytes(32).toString('base64url');
    await PasswordReset.create({ user: user._id, tokenHash: tokens.hash(raw), expiresAt: new Date(Date.now() + 30 * 60 * 1000) });
    if (process.env.NODE_ENV !== 'production') {
      const origin = process.env.FRONTEND_ORIGIN || 'http://localhost:5173';
      console.info(`TaskFlow local mail for ${user.email}: ${origin}/reset-password?token=${encodeURIComponent(raw)} (expires in 30 minutes)`);
    }
    req.organization = user.organization;
    await audit(req, 'AUTH_PASSWORD_RESET_REQUEST', 'User', user._id);
  }
  res.status(202).json({ success: true, message: 'If an active account exists, a reset link will be sent.' });
});

exports.resetPassword = asyncHandler(async (req, res) => {
  const record = await PasswordReset.findOneAndUpdate({ tokenHash: tokens.hash(req.body.token), usedAt: null, expiresAt: { $gt: new Date() } }, { usedAt: new Date() }, { new: true });
  if (!record) return res.status(400).json({ success: false, message: 'Reset link is invalid or expired' });
  const user = await User.findById(record.user).select('+tokenVersion');
  if (!user || user.isActive === false) return res.status(400).json({ success: false, message: 'Reset link is invalid or expired' });
  user.password = req.body.password;
  user.tokenVersion += 1;
  await user.save();
  await revokeUserSessions(user._id);
  req.organization = user.organization;
  await audit(req, 'AUTH_PASSWORD_RESET', 'User', user._id);
  res.status(200).json({ success: true, message: 'Password reset. Sign in with your new password.' });
});
