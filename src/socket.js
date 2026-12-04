const jwt = require('jsonwebtoken');
let io = null;

exports.init = (httpServer, corsOrigins) => {
  const { Server } = require('socket.io');
  io = new Server(httpServer, { cors: { origin: corsOrigins, methods: ['GET', 'POST'], credentials: true } });
  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error('Authentication required'));
      const payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'], issuer: 'taskflow-local', audience: 'taskflow-web' });
      if (!payload.sid || !payload.sub || !payload.exp) return next(new Error('Invalid session'));
      socket.userId = payload.sub;
      socket.sessionId = payload.sid;
      socket.tokenVersion = payload.tv;
      socket.tokenExpiresAt = payload.exp * 1000;
      next();
    } catch { next(new Error('Invalid or expired token')); }
  });
  io.on('connection', async (socket) => {
    const User = require('./models/User');
    const Session = require('./models/Session');
    const [user, session] = await Promise.all([
      User.findById(socket.userId).select('+tokenVersion'),
      Session.findOne({ _id: socket.sessionId, user: socket.userId, revokedAt: null, expiresAt: { $gt: new Date() } }).select('organization'),
    ]);
    if (!user || !session || user.isActive === false || user.tokenVersion !== socket.tokenVersion || !user.organization?.equals(session.organization)) return socket.disconnect(true);
    socket.organizationId = user.organization.toString();
    socket.role = user.role;
    socket.join('user:' + socket.userId);
    socket.on('project:join', async (projectId) => {
      try {
        if (!require('mongoose').isValidObjectId(projectId)) return;
        const project = await require('./models/Project').findOne({ _id: projectId, organization: socket.organizationId }).select('members');
        if (!project) return;
        if (['ADMIN', 'MANAGER'].includes(socket.role) || project.members.some((m) => m.user.toString() === socket.userId)) socket.join('project:' + projectId);
      } catch { /* ignore invalid room joins */ }
    });
    socket.on('project:leave', (projectId) => { if (require('mongoose').isValidObjectId(projectId)) socket.leave('project:' + projectId); });
  });
  return io;
};
exports.getIO = () => io;
exports.emitUser = async (userId, event, payload) => {
  if (!io) return;
  const User = require('./models/User');
  const Session = require('./models/Session');
  const sockets = await io.in('user:' + userId).fetchSockets();
  await Promise.all(sockets.map(async (socket) => {
    const [user, session] = await Promise.all([
      User.findById(userId).select('+tokenVersion'),
      Session.findOne({ _id: socket.sessionId, user: userId, revokedAt: null, expiresAt: { $gt: new Date() } }).select('_id'),
    ]);
    if (!user || !session || !user.isActive || user.tokenVersion !== socket.tokenVersion || Date.now() >= socket.tokenExpiresAt) socket.disconnect(true);
    else socket.emit(event, payload);
  }));
};
exports.emitProject = async (projectId, event, payload) => {
  if (!io) return;
  const room = 'project:' + projectId;
  const Project = require('./models/Project');
  const User = require('./models/User');
  const Session = require('./models/Session');
  const project = await Project.findById(projectId).select('organization members');
  if (!project) return;
  const sockets = await io.in(room).fetchSockets();
  await Promise.all(sockets.map(async (socket) => {
    const [user, session] = await Promise.all([
      User.findOne({ _id: socket.userId, organization: project.organization, isActive: true }).select('+tokenVersion'),
      Session.findOne({ _id: socket.sessionId, user: socket.userId, revokedAt: null, expiresAt: { $gt: new Date() } }).select('_id'),
    ]);
    const member = project.members.some((m) => m.user.toString() === socket.userId);
    const allowed = user && session && user.tokenVersion === socket.tokenVersion && Date.now() < socket.tokenExpiresAt && (['ADMIN', 'MANAGER'].includes(user.role) || member);
    if (allowed) socket.emit(event, payload);
    else socket.leave(room);
  }));
};
