const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const Session = require('../models/Session');
const RefreshToken = require('../models/RefreshToken');

const COOKIE = 'tf_refresh';
const REFRESH_DAYS = 14;
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const cookieOptions = () => ({ httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/api/v1/auth', maxAge: REFRESH_DAYS * 24 * 60 * 60 * 1000 });
const readCookie = (req, name) => (req.get('cookie') || '').split(';').map((v) => v.trim()).find((v) => v.startsWith(`${name}=`))?.slice(name.length + 1) || '';
const allowedOrigin = (origin) => (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',').map((v) => v.trim()).includes(origin);

exports.hash = hash;
exports.readRefreshCookie = (req) => { try { return decodeURIComponent(readCookie(req, COOKIE)); } catch { return ''; } };
exports.setRefreshCookie = (res, token) => res.cookie(COOKIE, token, cookieOptions());
exports.clearRefreshCookie = (res) => {
  const options = cookieOptions();
  delete options.maxAge;
  return res.clearCookie(COOKIE, options);
};
exports.accessToken = (user, sessionId) => jwt.sign({ sub: user._id.toString(), tv: user.tokenVersion, sid: sessionId.toString() }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: process.env.ACCESS_TOKEN_TTL || '15m', issuer: 'taskflow-local', audience: 'taskflow-web' });
exports.createSession = async (user, req, res) => {
  const now = Date.now();
  const expiresAt = new Date(now + REFRESH_DAYS * 24 * 60 * 60 * 1000);
  const familyId = crypto.randomUUID();
  const session = await Session.create({ user: user._id, organization: user.organization, familyId, userAgent: (req.get('user-agent') || '').slice(0, 300), ip: req.ip, expiresAt });
  const refresh = crypto.randomBytes(48).toString('base64url');
  await RefreshToken.create({ session: session._id, familyId, tokenHash: hash(refresh), expiresAt });
  exports.setRefreshCookie(res, refresh);
  return { accessToken: exports.accessToken(user, session._id), user };
};
exports.rotate = async (req, res) => {
  const origin = req.get('origin');
  if ((origin && !allowedOrigin(origin)) || req.get('sec-fetch-site') === 'cross-site') return { status: 403, message: 'Origin not allowed' };
  const current = exports.readRefreshCookie(req);
  if (!current || current.length > 256) return { status: 401, message: 'Refresh session required' };
  const currentHash = hash(current);
  const record = await RefreshToken.findOne({ tokenHash: currentHash }).select('+tokenHash');
  if (!record) return { status: 401, message: 'Refresh session is no longer valid' };
  if (record.usedAt || record.revokedAt || record.expiresAt <= new Date()) {
    await Session.updateMany({ familyId: record.familyId, revokedAt: null }, { revokedAt: new Date() });
    await RefreshToken.updateMany({ familyId: record.familyId, revokedAt: null }, { revokedAt: new Date() });
    exports.clearRefreshCookie(res);
    return { status: 401, message: 'Refresh session reuse detected' };
  }
  const consumed = await RefreshToken.findOneAndUpdate({ _id: record._id, usedAt: null, revokedAt: null, expiresAt: { $gt: new Date() } }, { usedAt: new Date() }, { new: true });
  if (!consumed) {
    await Session.updateMany({ familyId: record.familyId, revokedAt: null }, { revokedAt: new Date() });
    await RefreshToken.updateMany({ familyId: record.familyId, revokedAt: null }, { revokedAt: new Date() });
    exports.clearRefreshCookie(res);
    return { status: 401, message: 'Refresh session reuse detected' };
  }
  const session = await Session.findOne({ _id: record.session, familyId: record.familyId, revokedAt: null, expiresAt: { $gt: new Date() } });
  const User = require('../models/User');
  const user = session && await User.findById(session.user).select('+tokenVersion');
  if (!session || !user || user.isActive === false) {
    if (session) { session.revokedAt = new Date(); await session.save(); }
    exports.clearRefreshCookie(res);
    return { status: 401, message: 'Refresh session is no longer valid' };
  }
  const refresh = crypto.randomBytes(48).toString('base64url');
  const next = await RefreshToken.create({ session: session._id, familyId: session.familyId, tokenHash: hash(refresh), expiresAt: session.expiresAt });
  consumed.replacedBy = next._id;
  await consumed.save();
  session.lastUsedAt = new Date();
  await session.save();
  exports.setRefreshCookie(res, refresh);
  return { status: 200, data: { accessToken: exports.accessToken(user, session._id), user } };
};
exports.revokeSession = async (sessionId) => {
  const now = new Date();
  await Session.updateOne({ _id: sessionId, revokedAt: null }, { revokedAt: now });
  await RefreshToken.updateMany({ session: sessionId, revokedAt: null }, { revokedAt: now });
};
exports.revokeUserSessions = async (userId) => {
  const sessions = await Session.find({ user: userId, revokedAt: null }).select('_id');
  const ids = sessions.map((s) => s._id);
  await Session.updateMany({ _id: { $in: ids }, revokedAt: null }, { revokedAt: new Date() });
  await RefreshToken.updateMany({ session: { $in: ids }, revokedAt: null }, { revokedAt: new Date() });
};
