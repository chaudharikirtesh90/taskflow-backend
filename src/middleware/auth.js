const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Session = require('../models/Session');
const asyncHandler = require('../utils/asyncHandler');

exports.protect = asyncHandler(async (req, res, next) => {
  const header = req.get('authorization');
  if (!header?.startsWith('Bearer ')) return res.status(401).json({ success: false, message: 'Authentication required' });
  let payload;
  try { payload = jwt.verify(header.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'], issuer: 'taskflow-local', audience: 'taskflow-web' }); }
  catch { return res.status(401).json({ success: false, message: 'Invalid or expired token' }); }
  if (!payload.sid || !payload.sub || !payload.exp) return res.status(401).json({ success: false, message: 'Invalid or expired token' });
  const [user, session] = await Promise.all([
    User.findById(payload.sub).select('+tokenVersion'),
    Session.findOne({ _id: payload.sid, user: payload.sub, revokedAt: null, expiresAt: { $gt: new Date() } }).select('_id organization'),
  ]);
  if (!user || !session || user.isActive === false || user.tokenVersion !== payload.tv || !user.organization?.equals(session.organization)) return res.status(401).json({ success: false, message: 'Session is no longer valid' });
  req.user = user;
  req.sessionId = session._id;
  next();
});

exports.requireRoles = (...roles) => (req, res, next) => roles.includes(req.user?.role) ? next() : res.status(403).json({ success: false, message: 'Insufficient organization permissions' });
exports.adminOnly = exports.requireRoles('ADMIN');
