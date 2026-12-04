const Comment = require('../models/Comment');
const Task = require('../models/Task');
const Notification = require('../models/Notification');
const Project = require('../models/Project');
const AuditLog = require('../models/AuditLog');
const User = require('../models/User');
const asyncHandler = require('../utils/asyncHandler');
const audit = require('../utils/audit');
const notify = require('../utils/notification');
const { emitProject } = require('../socket');

const emit = (req, ev, payload) => emitProject(req.project._id, ev, payload);
const findTask = (req) => Task.findOne({ _id: req.params.taskId, project: req.project._id }).select('title assignee createdBy');

exports.comments = asyncHandler(async (req, res) => {
  if (!(await Task.exists({ _id: req.params.taskId, project: req.project._id }))) return res.status(404).json({ success: false, message: 'Task not found' });
  res.json({ success: true, comments: await Comment.find({ task: req.params.taskId }).populate('author', 'name email avatar').sort('createdAt') });
});

exports.addComment = asyncHandler(async (req, res) => {
  const task = await findTask(req);
  if (!task) return res.status(404).json({ success: false, message: 'Task not found' });
  const comment = await Comment.create({ task: task._id, author: req.user._id, body: req.body.body });
  await comment.populate('author', 'name email avatar');
  await audit(req, 'COMMENT_CREATE', 'Comment', comment._id);
  const me = req.user._id.toString();
  for (const uid of new Set([task.assignee?.toString(), task.createdBy?.toString()].filter((u) => u && u !== me))) await notify(uid, 'New comment', `${req.user.name} commented on "${task.title}"`, `/projects/${req.project._id}`, 'COMMENT_ADDED');
  await emit(req, 'comment:created', { taskId: task._id, comment });
  res.status(201).json({ success: true, comment });
});

exports.updateComment = asyncHandler(async (req, res) => {
  if (!(await Task.exists({ _id: req.params.taskId, project: req.project._id }))) return res.status(404).json({ success: false, message: 'Task not found' });
  const comment = await Comment.findOne({ _id: req.params.commentId, task: req.params.taskId });
  if (!comment) return res.status(404).json({ success: false, message: 'Comment not found' });
  if (!comment.author.equals(req.user._id) && req.user.role !== 'ADMIN' && req.user.role !== 'MANAGER') return res.status(403).json({ success: false, message: 'Only the author or an organization manager can modify this comment' });
  comment.body = req.body.body;
  await comment.save();
  await audit(req, 'COMMENT_UPDATE', 'Comment', comment._id);
  await emit(req, 'comment:updated', { taskId: req.params.taskId, comment });
  res.json({ success: true, comment });
});

exports.deleteComment = asyncHandler(async (req, res) => {
  if (!(await Task.exists({ _id: req.params.taskId, project: req.project._id }))) return res.status(404).json({ success: false, message: 'Task not found' });
  const comment = await Comment.findOne({ _id: req.params.commentId, task: req.params.taskId });
  if (!comment) return res.status(404).json({ success: false, message: 'Comment not found' });
  if (!comment.author.equals(req.user._id) && !['OWNER', 'ADMIN'].includes(req.projectRole) && req.user.role !== 'ADMIN') return res.status(403).json({ success: false, message: 'Insufficient permissions' });
  await comment.deleteOne();
  await audit(req, 'COMMENT_DELETE', 'Comment', comment._id);
  await emit(req, 'comment:deleted', { taskId: req.params.taskId, commentId: comment._id });
  res.status(204).send();
});

exports.notifications = asyncHandler(async (req, res) => {
  const [notifications, unread] = await Promise.all([Notification.find({ user: req.user._id, organization: req.user.organization }).sort('-createdAt').limit(100), Notification.countDocuments({ user: req.user._id, organization: req.user.organization, readAt: null })]);
  res.json({ success: true, notifications, unread });
});
exports.markNotificationsRead = asyncHandler(async (req, res) => {
  if (req.body.notificationId) {
    const n = await Notification.findOneAndUpdate({ _id: req.body.notificationId, user: req.user._id, organization: req.user.organization }, { readAt: new Date() }, { new: true });
    if (!n) return res.status(404).json({ success: false, message: 'Notification not found' });
    return res.json({ success: true, notification: n });
  }
  await Notification.updateMany({ user: req.user._id, organization: req.user.organization, readAt: null }, { readAt: new Date() });
  res.status(204).send();
});

exports.dashboard = asyncHandler(async (req, res) => {
  const projectFilter = { organization: req.user.organization };
  if (req.user.role === 'EMPLOYEE') projectFilter['members.user'] = req.user._id;
  const projects = await Project.find(projectFilter).select('_id name dueDate status updatedAt').lean();
  const tasks = await Task.find({ project: { $in: projects.map((p) => p._id) } }).populate('project', 'name').sort({ dueDate: 1 }).lean();
  const myTasks = await Task.find({ project: { $in: projects.map((p) => p._id) }, assignee: req.user._id }).populate('project', 'name').populate('assignee', 'name email avatar').sort({ dueDate: 1 }).limit(100);
  const byStatus = Object.fromEntries(['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'SUBMITTED', 'DONE'].map((s) => [s, tasks.filter((t) => t.status === s).length]));
  const now = new Date();
  const overdueTasks = tasks.filter((t) => t.dueDate && new Date(t.dueDate) < now && t.status !== 'DONE').length;
  const recentActivity = [...tasks].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)).slice(0, 8).map((t) => ({ id: t._id, title: t.title, status: t.status, priority: t.priority, project: t.project?.name, updatedAt: t.updatedAt }));
  res.json({ success: true, stats: { totalProjects: projects.length, activeProjects: projects.filter((p) => p.status === 'IN_PROGRESS').length, totalTasks: tasks.length, byStatus, overdueTasks, completionRate: tasks.length ? Math.round((byStatus.DONE / tasks.length) * 100) : 0 }, projects, recentActivity, tasks: myTasks.filter((t) => t.status !== 'DONE').slice(0, 10), myTasks });
});

exports.adminUsers = asyncHandler(async (req, res) => res.json({ success: true, users: await User.find({ organization: req.user.organization }).sort('-createdAt').limit(200) }));
exports.adminUpdateUser = asyncHandler(async (req, res) => {
  if (req.params.userId === req.user._id.toString()) return res.status(400).json({ success: false, message: 'Cannot change your own role' });
  const target = await User.findOne({ _id: req.params.userId, organization: req.user.organization });
  if (!target) return res.status(404).json({ success: false, message: 'User not found' });
  const changingAwayFromAdmin = target.role === 'ADMIN' && (req.body.role && req.body.role !== 'ADMIN' || req.body.isActive === false);
  if (changingAwayFromAdmin && await User.countDocuments({ organization: req.user.organization, role: 'ADMIN', isActive: true }) <= 1) return res.status(409).json({ success: false, message: 'The organization must retain an active administrator' });
  const $set = {};
  if (req.body.role) $set.role = req.body.role;
  if (typeof req.body.isActive === 'boolean') $set.isActive = req.body.isActive;
  const user = await User.findOneAndUpdate({ _id: req.params.userId, organization: req.user.organization }, { $set, $inc: { tokenVersion: 1 } }, { new: true, runValidators: true }).select('+tokenVersion');
  if (!user) return res.status(404).json({ success: false, message: 'User not found' });
  await require('../services/authTokens').revokeUserSessions(user._id);
  await audit(req, 'ADMIN_USER_UPDATE', 'User', user._id, { role: user.role, isActive: user.isActive });
  res.json({ success: true, user });
});
exports.auditLogs = asyncHandler(async (req, res) => {
  const filter = { organization: req.user.organization };
  if (typeof req.query.action === 'string' && /^[A-Z_]{1,60}$/.test(req.query.action)) filter.action = req.query.action;
  const page = Math.max(1, parseInt(req.query.page) || 1); const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 50));
  const [logs, total] = await Promise.all([AuditLog.find(filter).populate('actor', 'name email').sort('-createdAt').skip((page - 1) * limit).limit(limit), AuditLog.countDocuments(filter)]);
  res.json({ success: true, logs, pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
});

exports.activity = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
  const organizationScope = req.query.scope === 'organization';
  if (organizationScope && !['ADMIN', 'MANAGER'].includes(req.user.role)) return res.status(403).json({ success: false, message: 'Manager role required' });
  const filter = { organization: req.user.organization };
  if (!organizationScope) filter.actor = req.user._id;
  if (typeof req.query.action === 'string' && /^[A-Z_]{1,60}$/.test(req.query.action)) filter.action = req.query.action;
  let query = AuditLog.find(filter).sort('-createdAt').skip((page - 1) * limit).limit(limit);
  if (organizationScope) query = query.populate('actor', 'name email');
  const [logs, total] = await Promise.all([query, AuditLog.countDocuments(filter)]);
  res.json({ success: true, logs, pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
});
