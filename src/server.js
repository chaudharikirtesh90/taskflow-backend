require('dotenv').config();
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const mongoSanitize = require('express-mongo-sanitize');
const hpp = require('hpp');
const connectDB = require('./config/db');
const { notFound, errorHandler } = require('./middleware/error');
const socket = require('./socket');

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32 || process.env.JWT_SECRET.includes('replace-with')) throw new Error('Set JWT_SECRET to a random value with at least 32 characters');
if (process.env.NODE_ENV === 'production' && (!process.env.LOCAL_WEBHOOK_RECEIVER_KEY || process.env.LOCAL_WEBHOOK_RECEIVER_KEY.length < 32 || process.env.LOCAL_WEBHOOK_RECEIVER_KEY.includes('replace-with'))) throw new Error('Set LOCAL_WEBHOOK_RECEIVER_KEY to at least 32 random characters');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);
const origins = (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',').map((x) => x.trim());
app.use(helmet());
app.use(cors({ origin: (origin, cb) => !origin || origins.includes(origin) ? cb(null, true) : cb(new Error('CORS origin denied')), credentials: true, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization', 'X-TaskFlow-Receiver-Key', 'X-TaskFlow-Signature'] }));
// The API has no need for compressed request bodies; reject them to avoid parser edge cases.
app.use(express.json({ limit: '100kb', strict: true, inflate: false }));
app.use(mongoSanitize());
app.use(hpp());
app.use('/api/v1', rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false }));

app.get('/healthz', (req, res) => res.json({ success: true, status: 'ok', database: require('mongoose').connection.readyState === 1 ? 'connected' : 'disconnected' }));
app.get('/api/v1/openapi.json', (req, res) => res.json(require('./openapi.json')));
app.use('/api/v1/docs', (req, res, next) => {
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'");
  next();
}, require('swagger-ui-express').serve, require('swagger-ui-express').setup(require('./openapi.json'), { explorer: true }));
app.post('/_lab/webhook-receiver', rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false }), require('./controllers/webhookController').receiver);
app.use('/api/v1/auth', require('./routes/authRoutes'));
app.use('/api/v1/users', require('./routes/usersRoutes'));
app.use('/api/v1/projects', require('./routes/projectRoutes'));
app.use('/api/v1/files', require('./routes/fileRoutes'));
app.use('/api/v1/webhooks', require('./routes/webhookRoutes'));
app.use('/api/v1', require('./routes/miscRoutes'));
app.use(notFound);
app.use(errorHandler);

async function migrateLegacyRecords() {
  const User = require('./models/User');
  const Organization = require('./models/Organization');
  const Project = require('./models/Project');
  const Notification = require('./models/Notification');
  const AuditLog = require('./models/AuditLog');
  const legacyUsers = await User.find({ $or: [{ organization: { $exists: false } }, { organization: null }] }).select('_id role email');
  if (legacyUsers.length) {
    const code = process.env.LEGACY_ORG_INVITE_CODE || 'LEGACY-LOCAL-ORG';
    const codeHash = crypto.createHash('sha256').update(code.toUpperCase()).digest('hex');
    let org = await Organization.findOne({ codeHash }).select('+codeHash');
    if (!org) org = await Organization.create({ name: 'Imported local workspace', codeHash });
    await Promise.all(legacyUsers.map((u) => User.updateOne({ _id: u._id }, { $set: { organization: org._id, role: u.role === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE' } })));
    const legacyProjects = await Project.find({ $or: [{ organization: { $exists: false } }, { organization: null }] }).select('_id owner');
    const ownerIds = [...new Set(legacyProjects.map((p) => p.owner?.toString()).filter(Boolean))];
    const owners = await User.find({ _id: { $in: ownerIds } }).select('_id organization');
    const ownerOrg = new Map(owners.map((u) => [u._id.toString(), u.organization]));
    await Promise.all(legacyProjects.map((p) => Project.updateOne({ _id: p._id }, { $set: { organization: ownerOrg.get(p.owner?.toString()) || org._id } })));
    const users = await User.find({ _id: { $in: legacyUsers.map((u) => u._id) } }).select('_id organization');
    const orgByUser = new Map(users.map((u) => [u._id.toString(), u.organization]));
    const notifications = await Notification.find({ $or: [{ organization: { $exists: false } }, { organization: null }] }).select('_id user');
    await Promise.all(notifications.map((n) => orgByUser.has(n.user.toString()) && Notification.updateOne({ _id: n._id }, { $set: { organization: orgByUser.get(n.user.toString()) } })));
    const logs = await AuditLog.find({ $or: [{ organization: { $exists: false } }, { organization: null }] }).select('_id actor');
    await Promise.all(logs.map(async (log) => {
      const actor = log.actor && await User.findById(log.actor).select('organization');
      if (actor?.organization) await AuditLog.updateOne({ _id: log._id }, { $set: { organization: actor.organization } });
    }));
    console.log('Migrated legacy TaskFlow records into an isolated local organization.');
  }
}

const httpServer = http.createServer(app);
const start = async () => {
  await connectDB();
  await migrateLegacyRecords();
  socket.init(httpServer, origins);
  const port = process.env.PORT || 5000;
  const host = process.env.HOST || '127.0.0.1';
  httpServer.listen(port, host, () => console.log(`TaskFlow API listening at http://${host}:${port}/api/v1`));
};
if (require.main === module) start().catch((error) => { console.error('TaskFlow startup failed:', error.message); process.exitCode = 1; });
module.exports = app;
